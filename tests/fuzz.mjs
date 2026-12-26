// node tests/fuzz.mjs video_decoders.wasm [cases, 2000] [first, 1] [stream...] : streams with bytes
// changed, cut, repeated and swapped between frames. A decoder never traps, allocates no more than
// the size it was opened for needs, and decodes a stream right after as if nothing had happened.
// A case is the same whichever ran before it: "1 <its number>" runs one that failed alone.
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BROKEN,
  DECODED,
  EMPTY,
  load,
  NO_REFERENCE,
  REPEATED,
  readStream,
  SORENSON,
  start,
  TOO_LARGE,
  Video,
  VP6_ALPHA,
} from "./video.mjs";

const STATUSES = new Set([DECODED, REPEATED, BROKEN, TOO_LARGE, NO_REFERENCE]);
/** The largest picture the decoders are opened for, and the bytes that may take. */
const LARGEST = 512;
const MOST_MEMORY = 16 * 2 ** 20;
const FRAMES = 6;

const [file, cases = "2000", first = "1", ...given] = process.argv.slice(2);
const folder = fileURLToPath(new URL("streams/", import.meta.url));
const files = given.length
  ? given
  : readdirSync(folder)
      .filter((name) => name.endsWith(".vid"))
      .sort()
      .map((name) => folder + name);
const streams = files.map((name) => ({ name, ...readStream(name) }));
const module = load(file);

/** A number below `n`, by xorshift: the same cases for a seed everywhere. */
function generator(seed) {
  let state = Math.imul(seed, 0x9e3779b1) | 1;
  return (n) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % n;
  };
}

function change(frame, codec, random) {
  let bytes = Buffer.from(frame);
  switch (random(8)) {
    case 0:
      bytes = bytes.subarray(0, random(bytes.length + 1));
      break;
    case 1:
      bytes = bytes.subarray(0, Math.min(bytes.length, random(24)));
      break;
    case 2:
      return Buffer.from(Array.from({ length: random(200) }, () => random(256)));
    case 3:
      // Noise behind a header that holds: every frame of the codec there is, sooner or later.
      for (let i = codec === SORENSON ? 12 : 10; i < bytes.length; i++) {
        bytes[i] = random(256);
      }
      break;
  }

  const near = random(2) === 0 ? 24 : bytes.length;
  for (let i = random(5); i > 0 && bytes.length > 0; i--) {
    const at = random(Math.min(near, bytes.length));
    bytes[at] = random(2) === 0 ? random(256) : bytes[at] ^ (1 << random(8));
  }

  // Where alpha starts, moved to near the ends.
  if (codec === VP6_ALPHA && bytes.length > 8 && random(4) === 0) {
    const length = random(2) === 0 ? random(12) : bytes.length - 3 - random(12);
    bytes[0] = 0;
    bytes.writeUInt16BE(Math.max(0, length) & 0xffff, 1);
  }

  return bytes;
}

function digest(exports, { codec, frames }) {
  const video = new Video(exports, codec, LARGEST, LARGEST);
  const hash = createHash("sha256");
  for (const frame of frames.slice(0, 3)) {
    if (video.decode(frame) !== DECODED) {
      throw new Error("a sound stream does not decode");
    }

    hash.update(video.pixels());
  }

  video.close();
  return hash.digest("hex");
}

const sound = new Map(streams.map((stream) => [stream, digest(start(module), stream)]));
const counts = new Map();
let exports = start(module);
let traps = 0;
let slowest = 0;
let memory = 0;

for (let i = 0; i < Number(cases); i++) {
  const number = Number(first) + i;
  const random = generator(number);
  const stream = streams[random(streams.length)];
  const tried = [];
  try {
    const video = new Video(exports, stream.codec, LARGEST, LARGEST);
    for (let j = 0; j < FRAMES; j++) {
      const frame = stream.frames[random(3) === 0 ? 0 : random(stream.frames.length)];
      const bytes = random(4) === 0 ? frame : change(frame, stream.codec, random);
      tried.push(bytes);
      if (random(16) === 0) {
        video.reset();
      }

      const kind = video.kind(bytes);
      const begun = performance.now();
      const status = video.decode(bytes);
      const pixels = video.pixels(random(3));
      slowest = Math.max(slowest, performance.now() - begun);
      counts.set(status, (counts.get(status) ?? 0) + 1);
      const empty = bytes.length <= (stream.codec === VP6_ALPHA ? 3 : 0);
      if (!STATUSES.has(status) || (kind === EMPTY) !== empty) {
        throw new Error(`status ${status}, kind ${kind}`);
      }

      if ((pixels === null) !== (video.width === 0) || (status === DECODED && pixels === null)) {
        throw new Error("a picture without pixels, or pixels without a picture");
      }
    }

    video.close();
    if (digest(exports, stream) !== sound.get(stream)) {
      throw new Error("a sound stream decodes to other pixels after it");
    }

    memory = Math.max(memory, exports.memory.buffer.byteLength);
    if (memory > MOST_MEMORY) {
      throw new Error(`${memory} bytes of memory`);
    }
  } catch (error) {
    traps++;
    const last = tried.at(-1) ?? Buffer.alloc(0);
    console.error(`case ${number} (${stream.name}, frame ${tried.length}): ${error.message}`);
    console.error(`  ${last.length} bytes: ${last.subarray(0, 40).toString("hex")}`);
    if (traps >= 20) {
      break;
    }

    exports = start(module);
  }
}

const seen = [...counts].sort((a, b) => b[0] - a[0]).map(([status, n]) => `${status}: ${n}`);
console.log(
  `${cases} cases from ${first}: ${traps} failed; statuses ${seen.join(", ")}; ` +
    `slowest frame ${slowest.toFixed(1)} ms, most memory ${(memory / 2 ** 20).toFixed(1)} MiB`,
);
process.exitCode = traps > 0 ? 1 : 0;
