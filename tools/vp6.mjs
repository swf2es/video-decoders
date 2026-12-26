// A VP6 encoder for the tests' streams, as there is no free one at hand: key frames of a picture,
// and frames after it whose macroblocks move, by what the caller asks for or at random. It writes
// everything the format has but interlacing: both profiles, versions 6 and 8, coefficients in the
// first partition, in the second, and Huffman coded there, changed probabilities and scans, every
// macroblock type, the golden frame. It does not look at what a decoder makes of them: a frame's
// residual is what it is told, not what is left after prediction. It is held to FFmpeg's decoder
// by streams.mjs.
//
// Between two key frames it keeps to two things NihAV's decoder and FFmpeg's take differently: a
// scan once changed is written in every frame, as FFmpeg keeps it and NihAV goes back to the
// first one where a frame has none, and the filter is chosen for each block in every frame or in
// none, as NihAV takes the sharper one for all blocks where an earlier frame asked for that.
//
// Its model of the format, and the order of what it writes, follow NihAV's decoder (see
// vp6-tables.mjs), whose names are in the comments.
import {
  AC_BANDS,
  AC_CHANGES,
  AC_QUANTS,
  DC_CHANGES,
  DC_QUANTS,
  DC_WEIGHTS,
  LEVEL_BASE,
  LEVEL_BIT_PROBS,
  LEVEL_BITS,
  LONG_VECTOR_ORDER,
  MODE_COUNTS,
  SCAN_CHANGES,
  SCAN_ORDER,
  VECTOR_BIT_CHANGES,
  VECTOR_BIT_PROBS,
  VECTOR_LONG_CHANGES,
  VECTOR_LONG_PROBS,
  VECTOR_SIGN_CHANGES,
  VECTOR_TREE_CHANGES,
  VECTOR_TREE_PROBS,
  ZERO_RUN_CHANGES,
  ZERO_RUN_PROBS,
  ZIGZAG,
} from "./vp6-tables.mjs";

export const SIMPLE = 0;
export const ADVANCED = 3;

/** How a frame's coefficients are written. */
export const TOGETHER = "together";
export const APART = "apart";
export const HUFFMAN = "huffman";

// Macroblock types, numbered as in the tables of how often they follow each other.
export const STILL = 0;
export const INTRA = 1;
export const MOVED = 2;
export const NEAREST = 3;
export const NEAR = 4;
export const GOLDEN_STILL = 5;
export const GOLDEN_MOVED = 6;
export const FOUR = 7;
export const GOLDEN_NEAREST = 8;
export const GOLDEN_NEAR = 9;

/** The picture a type builds on: none, the last one or the golden one. */
const REFERENCE = [1, 0, 1, 1, 1, 2, 2, 1, 2, 2];
const NO_REFERENCE = 42;

const END = 11;

/** The range coder BoolCoder reads. */
class BoolWriter {
  bytes = [];
  low = 0;
  range = 255;
  count = -24;

  put(bit, probability) {
    const split = 1 + (((this.range - 1) * probability) >> 8);
    if (bit) {
      this.low += split;
      this.range -= split;
    } else {
      this.range = split;
    }

    let shift = Math.clz32(this.range) - 24;
    this.range <<= shift;
    this.count += shift;
    if (this.count >= 0) {
      const offset = shift - this.count;
      if (this.low * 2 ** offset >= 2 ** 32) {
        for (let i = this.bytes.length - 1; ++this.bytes[i] === 256; i--) {
          this.bytes[i] = 0;
        }
      }

      this.bytes.push((this.low >>> (24 - offset)) & 0xff);
      this.low = (this.low * 2 ** offset) % 2 ** 24;
      shift = this.count;
      this.count -= 8;
    }

    this.low *= 2 ** shift;
  }

  bits(value, count) {
    for (let i = count - 1; i >= 0; i--) {
      this.put((value >> i) & 1, 128);
    }
  }

  /** A probability, even or 1, as `read_probability` reads it. */
  probability(value) {
    this.bits(value >> 1, 7);
  }

  end() {
    this.bits(0, 32);
    return this.bytes;
  }
}

class BitWriter {
  bytes = [];
  count = 0;

  bits(value, count) {
    for (let i = count - 1; i >= 0; i--) {
      if (this.count % 8 === 0) {
        this.bytes.push(0);
      }

      this.bytes[this.bytes.length - 1] |= ((value >> i) & 1) << (7 - (this.count++ % 8));
    }
  }

  end() {
    return this.bytes;
  }
}

export const vector = (x, y) => ({ x, y });
const same = (a, b) => a.x === b.x && a.y === b.y;
const minus = (a, b) => vector(a.x - b.x, a.y - b.y);
export const NO_MOTION = vector(0, 0);

/** A level's token: itself up to 4, and then the category, from 5, that its base puts it in. */
function token(level) {
  const size = Math.abs(level);
  return size < 5 ? size : 5 + LEVEL_BASE.findLastIndex((base) => size >= base);
}

/** The least of a product of probabilities, as `prob2weight` has it. */
const weigh = (a, b) => Math.max(1, (a * b) >> 8);
const not = (probability) => 255 - probability;

/** `VP6Huff::build`: the codes of a tree of these weights. */
function huffmanCodes(weights) {
  const nodes = [];
  for (let i = weights.length - 1; i >= 0; i--) {
    const at = nodes.findIndex((node) => node.weight > weights[i]);
    nodes.splice(at < 0 ? nodes.length : at, 0, { weight: weights[i], symbol: i });
  }

  while (nodes.length > 1) {
    const [zero, one] = nodes.splice(0, 2);
    const weight = zero.weight + one.weight;
    const at = nodes.findIndex((node) => node.weight >= weight);
    nodes.splice(at < 0 ? nodes.length : at, 0, { weight, zero, one });
  }

  const codes = [];
  const walk = (node, code, length) => {
    if (node.symbol === undefined) {
      walk(node.zero, code << 1, length + 1);
      walk(node.one, (code << 1) | 1, length + 1);
    } else {
      codes[node.symbol] = [code, length];
    }
  };
  walk(nodes[0], 0, 0);
  return codes;
}

/** `build_codes`. */
function tokenCodes(p) {
  const w = [];
  w[11] = weigh(p[0], p[1]);
  w[0] = weigh(p[0], not(p[1]));
  w[1] = weigh(not(p[0]), p[2]);
  const more = weigh(not(p[0]), not(p[2]));
  const small = weigh(more, p[3]);
  const large = weigh(more, not(p[3]));
  w[2] = weigh(small, p[4]);
  const threeOrFour = weigh(small, not(p[4]));
  w[3] = weigh(threeOrFour, p[5]);
  w[4] = weigh(threeOrFour, not(p[5]));
  const low = weigh(large, p[6]);
  const high = weigh(large, not(p[6]));
  w[5] = weigh(low, p[7]);
  w[6] = weigh(low, not(p[7]));
  const middle = weigh(high, p[8]);
  const top = weigh(high, not(p[8]));
  w[7] = weigh(middle, p[9]);
  w[8] = weigh(middle, not(p[9]));
  w[9] = weigh(top, p[10]);
  w[10] = weigh(top, not(p[10]));
  return huffmanCodes(w);
}

/** `build_codes_zero_run`. */
function runCodes(p) {
  const w = [];
  const few = weigh(p[0], p[1]);
  w[0] = weigh(few, p[2]);
  w[1] = weigh(few, not(p[2]));
  const some = weigh(p[0], not(p[1]));
  w[2] = weigh(some, p[3]);
  w[3] = weigh(some, not(p[3]));
  const more = weigh(not(p[0]), p[4]);
  w[8] = weigh(not(p[0]), not(p[4]));
  const less = weigh(more, p[5]);
  const most = weigh(more, not(p[5]));
  w[4] = weigh(less, p[6]);
  w[5] = weigh(less, not(p[6]));
  w[6] = weigh(most, p[7]);
  w[7] = weigh(most, not(p[7]));
  return huffmanCodes(w);
}

/** The DC's prediction, `VP56DCPred` and `predict_dc`. */
class DcPrediction {
  constructor(across) {
    const row = () => ({ dc: new Array(across * 2 + 2).fill(0) });
    this.planes = [row(), row(), row()];
    this.above = [
      new Array(across * 2 + 2).fill(NO_REFERENCE),
      new Array(across * 2 + 2).fill(NO_REFERENCE),
    ];
    this.last = [0, 1, 2].map(() => [0, 0, 0]);
    this.last[0][1] = 128;
    this.last[0][2] = 128;
    this.startRow();
  }

  startRow() {
    this.left = [0, 0, 0, 0];
    this.leftReference = NO_REFERENCE;
  }

  /** What is left of `dc`, of block `block` of the macroblock at `x`, after its prediction. */
  residual(dc, block, x, reference) {
    const plane = block < 4 ? 0 : block - 3;
    const { dc: row } = this.planes[plane];
    const above = this.above[plane === 0 ? 0 : 1];
    const at = plane === 0 ? 1 + x * 2 + (block & 1) : 1 + x;
    const left = plane === 0 ? block >> 1 : plane + 1;
    let predicted = 0;
    let count = 0;
    if ((plane === 0 && (block & 1) === 1) || this.leftReference === reference) {
      predicted += this.left[left];
      count++;
    }

    if (above[at] === reference) {
      predicted += row[at];
      count++;
    }

    if (count === 0) {
      predicted = this.last[reference][plane];
    } else if (count === 2) {
      predicted = Math.trunc(predicted / 2);
    }

    if (block !== 4) {
      above[at] = reference;
    }

    if (block === 5) {
      this.leftReference = reference;
    }

    this.left[left] = dc;
    row[at] = dc;
    this.last[reference][plane] = dc;
    return dc - predicted;
  }
}

/** Where the vectors that predict a macroblock's come from, `CAND_POS`: rows down, columns right. */
const NEIGHBOURS = [
  [-1, 0],
  [0, -1],
  [-1, -1],
  [-1, 1],
  [-2, 0],
  [0, -2],
  [-1, -2],
  [-2, -1],
  [-2, 1],
  [-1, 2],
  [-2, -2],
  [-2, 2],
];

/** An encoder of the colours, or of the alpha, which is a luma plane with grey chroma. */
export class Vp6Encoder {
  /** `width` and `height` are whole macroblocks'. */
  constructor(width, height, { version = 8, profile = ADVANCED, coefficients = APART } = {}) {
    this.across = width / 16;
    this.down = height / 16;
    this.version = version;
    this.profile = profile;
    this.coefficients = coefficients;
  }

  /**
   * A key frame of `planes`, each of 8-bit samples without gaps. `random` changes probabilities
   * and the scan, `displayed`, in macroblocks, is written as the size to show, and with `choosing`
   * the frames up to the next one choose the filter of their vectors for each block.
   */
  key(
    planes,
    quantizer,
    { random = null, displayed = [this.across, this.down], choosing = false } = {},
  ) {
    this.reset();
    this.choosing = choosing;
    const blocks = [];
    for (let y = 0; y < this.down; y++) {
      for (let x = 0; x < this.across; x++) {
        blocks.push({ type: INTRA, blocks: this.pictureBlocks(planes, x, y, quantizer) });
      }
    }

    return this.frame(true, quantizer, blocks, { random, displayed });
  }

  /**
   * A frame after a key frame. `macroblock(x, y)` gives each one's `type`, `motion` where that
   * type writes one, in quarters of a pixel, `parts` of a FOUR, a type and a motion each, and
   * `blocks`, six lists of 64 levels in the scan's order, the DC as it is after its prediction,
   * or null for none.
   */
  inter(quantizer, macroblock, { golden = false, filtered = false, random = null } = {}) {
    const macroblocks = [];
    for (let y = 0; y < this.down; y++) {
      for (let x = 0; x < this.across; x++) {
        macroblocks.push(macroblock(x, y));
      }
    }

    return this.frame(false, quantizer, macroblocks, { golden, filtered, random });
  }

  /** `reset_models`, and what a key frame's coefficients start from. */
  reset() {
    this.vectors = [0, 1].map((i) => ({
      long: VECTOR_LONG_PROBS[i],
      sign: 128,
      bits: [...VECTOR_BIT_PROBS[i]],
      tree: [...VECTOR_TREE_PROBS[i]],
    }));
    this.runs = ZERO_RUN_PROBS.map((run) => [...run]);
    this.dc = [new Array(11).fill(128), new Array(11).fill(128)];
    this.ac = [0, 1].map(() =>
      [0, 1, 2].map(() => [0, 1, 2, 3, 4, 5].map(() => new Array(11).fill(128))),
    );
    this.scan = [...SCAN_ORDER];
    this.scanned = false;
  }

  /** The levels of the picture's six blocks at a macroblock, their DCs not yet predicted. */
  pictureBlocks(planes, x, y, quantizer) {
    const width = this.across * 16;
    const blocks = [];
    for (let block = 0; block < 6; block++) {
      const luma = block < 4;
      const plane = planes[luma ? 0 : block - 3];
      const stride = luma ? width : width / 2;
      const left = luma ? x * 16 + (block & 1) * 8 : x * 8;
      const top = luma ? y * 16 + (block >> 1) * 8 : y * 8;
      const samples = [];
      for (let i = 0; i < 64; i++) {
        samples.push(plane[(top + (i >> 3)) * stride + left + (i & 7)] - 128);
      }

      const levels = transform(samples);
      blocks.push(
        levels.map((level, i) =>
          Math.round(level / (i === 0 ? DC_QUANTS[quantizer] : AC_QUANTS[quantizer])),
        ),
      );
    }

    return blocks;
  }

  frame(key, quantizer, macroblocks, { random, displayed, golden, filtered }) {
    const offset = this.profile === SIMPLE || this.coefficients !== TOGETHER;
    const head = [(key ? 0 : 0x80) | (quantizer << 1) | (this.coefficients === TOGETHER ? 0 : 1)];
    if (key) {
      head.push((this.version << 3) | (this.profile << 1));
    }

    const first = new BoolWriter();
    if (key) {
      first.bits(this.down, 8);
      first.bits(this.across, 8);
      first.bits(displayed[1], 8);
      first.bits(displayed[0], 8);
      first.bits(0, 2);
    } else {
      first.put(golden, 128);
    }

    if (this.profile === ADVANCED) {
      if (!key) {
        first.put(filtered, 128);
        if (filtered) {
          first.put(0, 128);
        }
      }

      let filters = key;
      if (!key && this.version === 8) {
        filters = random !== null;
        first.put(filters, 128);
      }

      if (filters) {
        first.put(this.choosing, 128);
        if (this.choosing) {
          first.bits(random?.(32) ?? 1, 5);
          first.bits(random?.(8) ?? 2, 3);
        } else {
          first.put(1, 128);
        }

        if (this.version === 8) {
          first.bits(random === null ? 15 : random(16), 4);
        }
      }
    }

    first.put(this.coefficients === HUFFMAN, 128);
    if (!key) {
      this.writeModes(first);
      this.writeVectorChanges(first, random);
    }

    this.writeCoefficientChanges(first, random, key);
    const second =
      this.coefficients === HUFFMAN
        ? new BitWriter()
        : this.coefficients === APART
          ? new BoolWriter()
          : first;
    const zigzag = this.zigzag();
    const residuals = this.writeMacroblocks(first, second, key, macroblocks, zigzag);
    if (residuals) {
      this.writeHuffman(second, residuals);
    }

    const partition = first.end();
    if (offset) {
      const at = head.length + 2 + partition.length;
      head.push(at >> 8, at & 0xff);
    }

    return Buffer.from([...head, ...partition, ...(second === first ? [] : second.end())]);
  }

  /** `decode_mode_prob_models`: the types keep the counts of the key frame. */
  writeModes(writer) {
    for (let i = 0; i < 3; i++) {
      writer.put(0, 174);
      writer.put(0, 254);
    }

    const rate = (count, total) => Math.floor((255 * count) / (1 + total));
    this.modes = MODE_COUNTS.map((counts) =>
      Array.from({ length: 10 }, (_, last) => {
        const n = counts.filter((_, i) => i % 2 === 0).map((count) => count * 100);
        n[last] = 0;
        const total = n.reduce((a, b) => a + b);
        const still = n[0] + n[2];
        const near = n[3] + n[4];
        const golden = n[5] + n[6];
        const goldenNear = n[8] + n[9];
        const mixed = n[1] + n[7];
        const [other, again] = [counts[last * 2], counts[last * 2 + 1]];
        return [
          1 + rate(still + near, total),
          1 + rate(still, still + near),
          1 + rate(mixed, mixed + golden + goldenNear),
          1 + rate(n[0], still),
          1 + rate(n[3], near),
          1 + rate(n[1], mixed),
          1 + rate(golden, golden + goldenNear),
          1 + rate(n[5], golden),
          1 + rate(n[8], goldenNear),
          255 - rate(again, other + again),
        ];
      }),
    );
  }

  /** A probability that changes one time in `often`, written behind whether it does. */
  change(writer, changes, random, often, model, at) {
    const changed = random !== null && changes < 255 && random(often) === 0;
    writer.put(changed, changes);
    if (changed) {
      model[at] = random(127) * 2 + 2;
      writer.probability(model[at]);
    }

    return changed;
  }

  writeVectorChanges(writer, random) {
    this.vectors.forEach((model, i) => {
      this.change(writer, VECTOR_LONG_CHANGES[i], random, 3, model, "long");
      this.change(writer, VECTOR_SIGN_CHANGES[i], random, 3, model, "sign");
    });
    this.vectors.forEach((model, i) => {
      VECTOR_TREE_CHANGES[i].forEach((changes, at) => {
        this.change(writer, changes, random, 5, model.tree, at);
      });
    });
    this.vectors.forEach((model, i) => {
      VECTOR_BIT_CHANGES[i].forEach((changes, at) => {
        this.change(writer, changes, random, 5, model.bits, at);
      });
    });
  }

  /** `decode_coeff_models`: a key frame's unchanged ones are the last changed of their kind. */
  writeCoefficientChanges(writer, random, key) {
    const last = new Array(11).fill(128);
    const tokens = (model, changes, often) => {
      for (let i = 0; i < 11; i++) {
        if (this.change(writer, changes[i], random, often, model, i)) {
          last[i] = model[i];
        } else if (key) {
          model[i] = last[i];
        }
      }
    };
    tokens(this.dc[0], DC_CHANGES[0], 4);
    tokens(this.dc[1], DC_CHANGES[1], 4);
    this.scanned ||= random !== null && random(2) === 1;
    writer.put(this.scanned, 128);
    if (this.scanned) {
      for (let i = 1; i < 64; i++) {
        const changed = random !== null && random(6) === 0;
        writer.put(changed, SCAN_CHANGES[i]);
        if (changed) {
          this.scan[i] = random(16);
          writer.bits(this.scan[i], 4);
        }
      }
    }

    this.runs.forEach((run, i) => {
      ZERO_RUN_CHANGES[i].forEach((changes, at) => {
        this.change(writer, changes, random, 6, run, at);
      });
    });
    for (let before = 0; before < 3; before++) {
      for (let plane = 0; plane < 2; plane++) {
        for (let band = 0; band < 6; band++) {
          tokens(this.ac[plane][before][band], AC_CHANGES[before][plane][band], 12);
        }
      }
    }
  }

  /** `update_scan`: where the scan's coefficients lie. */
  zigzag() {
    const order = Array.from({ length: 63 }, (_, i) => i + 1);
    const plain = this.scan.every((band, i) => band === SCAN_ORDER[i]);
    if (!plain) {
      order.sort((a, b) => this.scan[a] - this.scan[b] || a - b);
    }

    return [0, ...order.map((i) => ZIGZAG[i])];
  }

  /** The macroblocks, or for Huffman coding their types alone, and then the blocks to code. */
  writeMacroblocks(first, second, key, macroblocks, zigzag) {
    const prediction = new DcPrediction(this.across);
    const above = [0, 1, 2].map(() => new Array(this.across * 2).fill(0));
    const residuals = this.coefficients === HUFFMAN ? [] : null;
    const field = [];
    let last = STILL;
    for (let y = 0; y < this.down; y++) {
      const left = [0, 0, 0, 0];
      prediction.startRow();
      for (let x = 0; x < this.across; x++) {
        const macroblock = macroblocks[y * this.across + x];
        const { type } = macroblock;
        if (!key) {
          this.writeType(first, field, x, y, macroblock, last);
          last = type;
        }

        for (let block = 0; block < 6; block++) {
          // A picture's block is laid out as it is; a residual's is in the scan's order already.
          let levels = macroblock.blocks?.[block] ?? new Array(64).fill(0);
          levels = type === INTRA ? zigzag.map((at) => levels[at]) : [...levels];
          levels[0] = prediction.residual(levels[0], block, x, REFERENCE[type]);
          const plane = block < 4 ? 0 : 1;
          if (residuals) {
            residuals.push({ plane, levels });
            continue;
          }

          const beside = block < 4 ? block >> 1 : block - 2;
          const row = above[block < 4 ? 0 : block - 3];
          const at = block < 4 ? x * 2 + (block & 1) : x;
          this.writeBlock(second, plane, levels, row[at] + left[beside]);
          row[at] = levels[0] === 0 ? 0 : 1;
          left[beside] = row[at];
        }
      }
    }

    return residuals;
  }

  /** `find_mv_pred`: the vectors around that build on the same picture. */
  around(field, x, y, reference) {
    let nearest = NO_MOTION;
    let near = NO_MOTION;
    let predicted = NO_MOTION;
    let count = 0;
    for (const [i, [down, right]] of NEIGHBOURS.entries()) {
      const across = x + right;
      const other =
        across >= 0 && across < this.across ? field[(y + down) * this.across + across] : null;
      if (!other || other.reference !== reference || same(other.motion, NO_MOTION)) {
        continue;
      }

      if (count === 0) {
        nearest = other.motion;
        count++;
        if (i < 2) {
          predicted = nearest;
        }
      } else if (!same(other.motion, nearest)) {
        near = other.motion;
        count++;
        break;
      }
    }

    return { nearest, near, predicted, count };
  }

  writeType(writer, field, x, y, { type, motion, parts }, last) {
    const { nearest, near, predicted, count } = this.around(field, x, y, 1);
    const p = this.modes[(count + 1) % 3][last];
    if (type === last) {
      writer.put(1, p[9]);
    } else {
      writer.put(0, p[9]);
      switch (type) {
        case STILL:
        case MOVED:
          writer.put(0, p[0]);
          writer.put(0, p[1]);
          writer.put(type === MOVED, p[3]);
          break;
        case NEAREST:
        case NEAR:
          writer.put(0, p[0]);
          writer.put(1, p[1]);
          writer.put(type === NEAR, p[4]);
          break;
        case INTRA:
        case FOUR:
          writer.put(1, p[0]);
          writer.put(0, p[2]);
          writer.put(type === FOUR, p[5]);
          break;
        default: {
          const beside = type === GOLDEN_NEAREST || type === GOLDEN_NEAR;
          writer.put(1, p[0]);
          writer.put(1, p[2]);
          writer.put(beside, p[6]);
          writer.put(type === GOLDEN_MOVED || type === GOLDEN_NEAR, p[beside ? 8 : 7]);
        }
      }
    }

    const reference = REFERENCE[type];
    let moved = NO_MOTION;
    switch (type) {
      case MOVED:
        this.writeVector(writer, minus(motion, predicted));
        moved = motion;
        break;
      case NEAREST:
        moved = nearest;
        break;
      case NEAR:
        moved = near;
        break;
      case FOUR:
        for (const part of parts) {
          writer.bits([STILL, MOVED, NEAREST, NEAR].indexOf(part.type), 2);
        }

        for (const part of parts) {
          moved = [NO_MOTION, null, part.motion, nearest, near][part.type];
          if (part.type === MOVED) {
            this.writeVector(writer, minus(part.motion, predicted));
          }
        }
        break;
      case GOLDEN_MOVED:
      case GOLDEN_NEAREST:
      case GOLDEN_NEAR: {
        const golden = this.around(field, x, y, 2);
        moved = [golden.nearest, golden.near][type - GOLDEN_NEAREST] ?? motion;
        if (type === GOLDEN_MOVED) {
          this.writeVector(writer, minus(motion, golden.predicted));
        }
        break;
      }
    }

    field.push({ reference, motion: moved });
  }

  writeVector(writer, { x, y }) {
    [x, y].forEach((value, i) => {
      const { long, sign, bits, tree } = this.vectors[i];
      const size = Math.abs(value);
      writer.put(size > 7, long);
      if (size > 7) {
        for (const bit of LONG_VECTOR_ORDER) {
          writer.put((size >> bit) & 1, bits[bit]);
        }

        // From 8 to 15 it can only be set, and is not written.
        if (size > 15) {
          writer.put((size >> 3) & 1, bits[3]);
        }
      } else {
        const [high, middle, low] = [size >> 2, (size >> 1) & 1, size & 1];
        writer.put(high, tree[0]);
        writer.put(middle, tree[high ? 4 : 1]);
        writer.put(low, tree[(high ? 5 : 2) + middle]);
      }

      if (size > 0) {
        writer.put(value < 0, sign);
      }
    });
  }

  /** `decode_block`; `beside` is how many of the blocks above and to the left have a DC. */
  writeBlock(writer, plane, levels, beside) {
    const dc = this.dc[plane];
    const weighed = dc
      .slice(0, 5)
      .map((p, i) => ((p * DC_WEIGHTS[i][beside][0] + 128) >> 8) + DC_WEIGHTS[i][beside][1])
      .map((p) => Math.max(1, Math.min(255, p)));
    const level = (value, tree, model) => {
      const kind = token(value);
      writer.put(kind > 1, tree[2]);
      if (kind > 1) {
        writer.put(kind > 4, tree[3]);
        if (kind < 5) {
          writer.put(kind > 2, tree[4]);
          if (kind > 2) {
            writer.put(kind === 4, model[5]);
          }
        } else {
          writer.put(kind > 6, model[6]);
          if (kind < 7) {
            writer.put(kind === 6, model[7]);
          } else {
            writer.put(kind > 8, model[8]);
            writer.put(kind === 8 || kind === 10, model[kind > 8 ? 10 : 9]);
          }

          const probabilities = LEVEL_BIT_PROBS[kind - 5];
          const count = LEVEL_BITS[kind - 5];
          const added = Math.abs(value) - LEVEL_BASE[kind - 5];
          for (let i = 0; i < count; i++) {
            writer.put((added >> (count - 1 - i)) & 1, probabilities[i]);
          }
        }
      }

      writer.put(value < 0, 128);
    };

    writer.put(levels[0] !== 0, weighed[0]);
    if (levels[0] !== 0) {
      level(levels[0], weighed, dc);
    }

    const end = levels.findLastIndex((value) => value !== 0);
    let last = levels[0];
    for (let i = 1; i < 64; ) {
      const model = this.ac[plane][Math.min(2, Math.abs(last))][AC_BANDS[i]];
      if (i === 1 || last !== 0) {
        const none = i > end || levels[i] === 0;
        writer.put(!none, model[0]);
        if (none) {
          writer.put(i <= end, model[1]);
          if (i > end) {
            return;
          }
        }
      }

      last = levels[i++];
      if (last !== 0) {
        level(last, model, model);
        continue;
      }

      let run = 0;
      while (levels[i] === 0) {
        run++;
        i++;
      }

      this.writeRun(writer, this.runs[i - run >= 7 ? 1 : 0], run);
    }
  }

  /** `decode_zero_run_bc`: how many more zeros follow one. */
  writeRun(writer, p, run) {
    writer.put(run > 3, p[0]);
    if (run < 4) {
      writer.put(run > 1, p[1]);
      writer.put(run & 1, p[run > 1 ? 3 : 2]);
      return;
    }

    writer.put(run > 7, p[4]);
    if (run < 8) {
      writer.put(run > 5, p[5]);
      writer.put(run & 1, p[run > 5 ? 7 : 6]);
      return;
    }

    for (let i = 0; i < 6; i++) {
      writer.put(((run - 8) >> i) & 1, p[8 + i]);
    }
  }

  /** `decode_block_huff`: blocks without a DC, or without the rest, are counted ahead. */
  writeHuffman(writer, blocks) {
    const dcCodes = this.dc.map(tokenCodes);
    const acCodes = this.ac.map((plane) => plane.map((before) => before.map(tokenCodes)));
    const zeroCodes = this.runs.map(runCodes);
    const put = ([code, length]) => writer.bits(code, length);
    const level = (codes, value) => {
      const kind = token(value);
      put(codes[kind]);
      if (kind > 4) {
        writer.bits(Math.abs(value) - LEVEL_BASE[kind - 5], LEVEL_BITS[kind - 5]);
      }

      if (kind > 0) {
        writer.bits(value < 0 ? 1 : 0, 1);
      }
    };
    const blockRun = (run) => {
      if (run < 2) {
        writer.bits(run, 2);
      } else if (run < 6) {
        writer.bits(2, 2);
        writer.bits(run - 2, 2);
      } else if (run < 10) {
        writer.bits(0b110, 3);
        writer.bits(run - 6, 2);
      } else {
        writer.bits(0b111, 3);
        writer.bits(run - 10, 6);
      }
    };

    for (const plane of [0, 1]) {
      const own = blocks.filter((block) => block.plane === plane);
      own.forEach((block, i) => {
        block.end = block.levels.findLastIndex((value) => value !== 0);
        block.following = own.slice(i + 1, i + 74);
      });
    }

    const ahead = (following, without) => {
      const stop = following.findIndex((block) => !without(block));
      return stop < 0 ? following.length : stop;
    };
    const dcRun = [0, 0];
    const acRun = [0, 0];
    for (const { plane, levels, end, following } of blocks) {
      if (dcRun[plane] > 0) {
        dcRun[plane]--;
      } else {
        level(dcCodes[plane], levels[0]);
        if (levels[0] === 0) {
          dcRun[plane] = ahead(following, (block) => block.levels[0] === 0);
          blockRun(dcRun[plane]);
        }
      }

      if (acRun[plane] > 0) {
        acRun[plane]--;
        continue;
      }

      let last = levels[0];
      for (let i = 1; i < 64; ) {
        const codes = acCodes[plane][Math.min(2, Math.abs(last))][Math.min(3, AC_BANDS[i])];
        if (i > end) {
          put(codes[END]);
          if (i === 1) {
            acRun[plane] = ahead(following, (block) => block.end < 1);
            blockRun(acRun[plane]);
          }
          break;
        }

        last = levels[i++];
        level(codes, last);
        if (last === 0) {
          let run = 0;
          while (levels[i] === 0) {
            run++;
            i++;
          }

          put(zeroCodes[i - run >= 7 ? 1 : 0][Math.min(8, run)]);
          if (run > 7) {
            writer.bits(run - 8, 6);
          }
        }
      }
    }
  }
}

/** The frame of the colours and that of the alpha as one with alpha. */
export function withAlpha(colours, alpha) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(colours.length);
  return Buffer.concat([length.subarray(1), colours, alpha]);
}

/** The DCT of 64 samples, orthonormal. */
function transform(samples) {
  const pass = (input) => {
    const output = new Array(64);
    for (let row = 0; row < 8; row++) {
      for (let k = 0; k < 8; k++) {
        let sum = 0;
        for (let i = 0; i < 8; i++) {
          sum += input[row * 8 + i] * Math.cos((Math.PI * (2 * i + 1) * k) / 16);
        }

        // Turned, so that the second pass works on the columns and turns it back.
        output[k * 8 + row] = sum * (k === 0 ? Math.SQRT1_2 : 1) * 0.5;
      }
    }

    return output;
  };

  return pass(pass(samples));
}
