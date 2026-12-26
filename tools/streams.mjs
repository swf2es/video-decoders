// node tools/streams.mjs video_decoders.wasm : makes tests/streams/, the tests' streams, and holds
// what the module makes of them to what FFmpeg does. FFmpeg, which must be on the PATH, encodes
// the Sorenson ones; it is needed for nothing else, and nothing of it ends up here but its output
// for the pictures of picture.mjs. The VP6 ones are by the encoder in vp6.mjs.
// node tools/streams.mjs video_decoders.wasm file.flv|file.swf... : holds these files' streams to
// FFmpeg as well, and writes nothing.
// node tools/streams.mjs --bench folder : writes larger streams, for tests/bench.mjs.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DECODED,
  DROPPABLE,
  KEY,
  load,
  OFF,
  SORENSON,
  start,
  Video,
  VP6,
  VP6_ALPHA,
  writeStream,
} from "../tests/video.mjs";
import { readVideo, writeFlv } from "./flv.mjs";
import { draw, premultiply, toRgba } from "./picture.mjs";
import {
  ADVANCED,
  APART,
  FOUR,
  GOLDEN_MOVED,
  HUFFMAN,
  INTRA,
  MOVED,
  NEAREST,
  SIMPLE,
  STILL,
  TOGETHER,
  Vp6Encoder,
  vector,
  withAlpha,
} from "./vp6.mjs";

/**
 * The most a channel may differ from FFmpeg's. VP6 is exact by its definition. Sorenson leaves the
 * inverse transform's rounding to the decoder, and what one rounds differently adds up until the
 * next key frame.
 */
const BOUNDS = { [SORENSON]: 6, [VP6]: 0, [VP6_ALPHA]: 0 };

function generator(seed) {
  let state = Math.imul(seed, 0x9e3779b1) | 1;
  return (n) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % n;
  };
}

function ffmpeg(input, ...options) {
  return execFileSync("ffmpeg", ["-v", "error", ...options, "-"], { input, maxBuffer: 2 ** 31 });
}

function sorenson(width, height, count, quantizer, ...options) {
  const pictures = Array.from({ length: count }, (_, t) => draw(width, height, t));
  const raw = Buffer.concat(pictures.flatMap(({ y, cb, cr }) => [y, cb, cr]));
  const input = ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", `${width}x${height}`, "-i", "-"];
  const coding = ["-c:v", "flv1", "-q:v", `${quantizer}`, "-bitexact", ...options, "-f", "flv"];
  return readVideo(ffmpeg(raw, ...input, ...coding))[0].frames;
}

/** `frames` with the ones at `at` made droppable: the picture type is two bits. */
function droppable(frames, at) {
  return frames.map((frame, i) => {
    if (!at.includes(i)) {
      return frame;
    }

    const bytes = Buffer.from(frame);
    // Behind 33 bits and a size of 8 bits a side.
    const type = 33 - 3 + 3 + 16;
    bytes[type >> 3] = (bytes[type >> 3] & ~(3 << (6 - (type & 7)))) | (2 << (6 - (type & 7)));
    return bytes;
  });
}

const grey = (width, height) => new Uint8Array((width * height) / 4).fill(128);

/** Levels as an encoder leaves after a good prediction: few, small and early in the scan. */
function residual(random, largest) {
  return Array.from({ length: 6 }, () => {
    const levels = new Array(64).fill(0);
    if (random(3) > 0) {
      levels[0] = random(7) - 3;
    }

    for (let i = random(4); i > 0; i--) {
      levels[random(2) === 0 ? 1 + random(9) : 1 + random(63)] = random(largest * 2 + 1) - largest;
    }

    return levels;
  });
}

/** Macroblocks of every type, with vectors of up to `reach` quarters of a pixel. */
function anything(encoder, random, reach, largest, planes, quantizer) {
  const motion = () => vector(random(reach * 2 + 1) - reach, random(reach * 2 + 1) - reach);
  return (x, y) => {
    const type = random(10);
    const parts = Array.from({ length: 4 }, () => ({
      type: [STILL, MOVED, NEAREST, NEAREST + 1][random(4)],
      motion: motion(),
    }));
    let blocks = random(2) === 0 ? residual(random, largest) : null;
    if (type === INTRA) {
      blocks = encoder.pictureBlocks(planes, x, y, quantizer);
    }

    return { type, motion: motion(), parts: type === FOUR ? parts : null, blocks };
  };
}

const planesOf = ({ y, cb, cr }) => [y, cb, cr];

/** A key frame, the picture moved by whole pixels, and then `count` frames of everything. */
function vp6(width, height, count, options, seed, quantizer) {
  const encoder = new Vp6Encoder(width, height, options);
  const random = generator(seed);
  const picture = (t) => planesOf(draw(width, height, t));
  const frames = [encoder.key(picture(0), quantizer)];
  // Four pixels right and eight down, by the first macroblock; the rest take its vector.
  frames.push(
    encoder.inter(quantizer, (x, y) =>
      x === 0 && y === 0 ? { type: MOVED, motion: vector(-16, -32) } : { type: NEAREST },
    ),
  );
  for (let i = 0; i < count; i++) {
    const golden = random(4) === 0;
    const filtered = options.profile === ADVANCED && random(2) === 0;
    const macroblock = anything(encoder, random, 40, 3 + random(60), picture(i), quantizer);
    frames.push(encoder.inter(quantizer, macroblock, { golden, filtered, random }));
  }

  frames.push(
    encoder.key(picture(count), quantizer + 6, { random, displayed: [1, 1], choosing: true }),
  );
  frames.push(encoder.inter(quantizer, () => ({ type: GOLDEN_MOVED, motion: vector(6, -3) })));
  frames.push(
    encoder.inter(quantizer, anything(encoder, random, 20, 4, picture(0), quantizer), { random }),
  );
  return frames;
}

function vp6Alpha(width, height, count, options, seed, quantizer) {
  const colours = new Vp6Encoder(width, height, options);
  const alpha = new Vp6Encoder(width, height, options);
  const random = generator(seed);
  const frames = [];
  for (let i = 0; i < count; i++) {
    const picture = premultiply(draw(width, height, i), width);
    const planes = planesOf(picture);
    const cover = [picture.alpha, grey(width, height), grey(width, height)];
    if (i % 5 === 0) {
      frames.push(withAlpha(colours.key(planes, quantizer), alpha.key(cover, quantizer)));
      continue;
    }

    // The two choose their golden frames apart.
    const inter = (encoder, own) =>
      encoder.inter(quantizer, anything(encoder, random, 12, 2, own, quantizer), {
        golden: random(2) === 0,
        random,
      });
    frames.push(withAlpha(inter(colours, planes), inter(alpha, cover)));
  }

  return frames;
}

/** What FFmpeg makes of the frames, as RGBA by the same formula. */
function reference(codec, frames, isKey, width, height) {
  const alpha = codec === VP6_ALPHA;
  const raw = ffmpeg(
    writeFlv(codec, frames, isKey),
    ...["-flags", "+bitexact", "-idct", "auto", "-f", "flv", "-i", "-", "-fps_mode", "passthrough"],
    ...["-f", "rawvideo", "-pix_fmt", alpha ? "yuva420p" : "yuv420p"],
  );
  const luma = width * height;
  const chroma = ((width + 1) >> 1) * ((height + 1) >> 1);
  const size = luma + 2 * chroma + (alpha ? luma : 0);
  const pictures = [];
  for (let at = 0; at < raw.length; at += size) {
    const plane = (from, length) => raw.subarray(at + from, at + from + length);
    pictures.push(
      toRgba(
        {
          y: plane(0, luma),
          cb: plane(luma, chroma),
          cr: plane(luma + chroma, chroma),
          alpha: alpha ? plane(luma + 2 * chroma, luma) : null,
        },
        width,
      ),
    );
  }

  return pictures;
}

/**
 * How much the module's pictures differ from FFmpeg's, and whether that is within the bound.
 *
 * A Sorenson size that is not whole macroblocks has none: where a vector leaves the picture,
 * h263-rs repeats the picture's last row and column, and FFmpeg what the macroblocks hold behind
 * them. Which of the two Flash does is not known here.
 */
function check(exports, name, codec, frames) {
  const video = new Video(exports, codec);
  const kinds = frames.map((frame) => video.kind(frame));
  const pictures = frames.map((frame, i) => {
    const status = video.decode(frame);
    if (status !== DECODED) {
      throw new Error(`${name}: frame ${i} gives ${status}`);
    }

    return video.pixels(OFF);
  });
  const theirs = reference(codec, frames, (_, i) => kinds[i] === KEY, video.width, video.height);
  if (theirs.length !== pictures.length) {
    throw new Error(`${name}: ${pictures.length} pictures, and FFmpeg's ${theirs.length}`);
  }

  let most = 0;
  let sum = 0;
  let where = 0;
  let samples = 0;
  pictures.forEach((picture, frame) => {
    for (let i = 0; i < picture.length; i++) {
      const difference = Math.abs(picture[i] - theirs[frame][i]);
      sum += difference;
      samples++;
      if (difference > most) {
        most = difference;
        where = frame;
      }
    }
  });
  const dropped = kinds.filter((kind) => kind === DROPPABLE).length;
  const bytes = frames.reduce((total, frame) => total + frame.length, 0);
  console.log(
    `${name}: ${video.width}x${video.height}, ${frames.length} frames, ` +
      `${kinds.filter((kind) => kind === KEY).length} of them key and ${dropped} droppable, ` +
      `${bytes} bytes; from FFmpeg's at most ${most} (frame ${where}), ` +
      `${(sum / samples).toFixed(4)} on average`,
  );
  const whole = video.width % 16 === 0 && video.height % 16 === 0;
  video.close();
  return most <= BOUNDS[codec] || (codec === SORENSON && !whole);
}

const [first, ...rest] = process.argv.slice(2);
if (first === "--bench") {
  const folder = rest[0];
  mkdirSync(folder, { recursive: true });
  const write = (name, codec, frames) =>
    writeFileSync(`${folder}/${name}.vid`, writeStream(codec, frames));
  for (const [width, height] of [
    [320, 240],
    [640, 480],
    [1280, 720],
  ]) {
    const size = `${width}x${height}`;
    write(`sorenson-${size}`, SORENSON, sorenson(width, height, 50, 4, "-g", "25"));
    const options = { profile: ADVANCED, coefficients: APART };
    write(`vp6-${size}`, VP6, vp6(width, height, 20, options, 1, 40));
    write(`vp6-alpha-${size}`, VP6_ALPHA, vp6Alpha(width, height, 20, options, 1, 40));
  }
} else if (rest.length > 0) {
  const exports = start(load(first));
  for (const file of rest) {
    for (const { id, codec, frames } of readVideo(readFileSync(file))) {
      if (!check(exports, `${basename(file)} ${id}`, codec, frames)) {
        process.exitCode = 1;
      }
    }
  }
} else {
  const streams = {
    sorenson: [SORENSON, sorenson(80, 64, 12, 5, "-g", "8")],
    "sorenson-odd": [
      SORENSON,
      sorenson(97, 51, 6, 24, "-g", "100", "-mbd", "rd", "-flags", "+mv4"),
    ],
    "sorenson-droppable": [SORENSON, droppable(sorenson(64, 48, 8, 8, "-g", "100"), [7])],
    "vp6-simple": [VP6, vp6(64, 48, 6, { version: 6, profile: SIMPLE }, 1, 40)],
    "vp6-advanced": [VP6, vp6(80, 48, 8, { profile: ADVANCED, coefficients: TOGETHER }, 2, 40)],
    "vp6-huffman": [VP6, vp6(64, 64, 8, { profile: ADVANCED, coefficients: HUFFMAN }, 3, 40)],
    "vp6-alpha": [VP6_ALPHA, vp6Alpha(80, 64, 8, { profile: ADVANCED }, 4, 40)],
  };
  const folder = fileURLToPath(new URL("../tests/streams/", import.meta.url));
  mkdirSync(folder, { recursive: true });
  const exports = start(load(first));
  for (const [name, [codec, frames]] of Object.entries(streams)) {
    writeFileSync(`${folder}${name}.vid`, writeStream(codec, frames));
    if (!check(exports, name, codec, frames)) {
      console.error(`${name}: further from FFmpeg's than ${BOUNDS[codec]}`);
      process.exitCode = 1;
    }
  }
}
