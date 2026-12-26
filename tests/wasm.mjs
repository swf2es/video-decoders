// node tests/wasm.mjs video_decoders.wasm [--update] : the module as it is released. It imports
// nothing, decodes the streams to the pictures of tests/digests.txt, which the native build is held
// to as well (src/tests.rs), and its memory stops growing.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  BROKEN,
  DECODED,
  load,
  NO_REFERENCE,
  OFF,
  ON,
  REPEATED,
  readStream,
  SORENSON,
  start,
  TOO_LARGE,
  Video,
  VP6,
  VP6_ALPHA,
} from "./video.mjs";

const EXPORTS = [
  "memory",
  "video_close",
  "video_decode",
  "video_height",
  "video_input",
  "video_kind",
  "video_open",
  "video_pixels",
  "video_reset",
  "video_width",
];
const PAGE = 65536;

const [file, option] = process.argv.slice(2);
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const module = load(file);
const streams = readdirSync(at("streams"))
  .filter((name) => name.endsWith(".vid"))
  .map((name) => name.slice(0, -4))
  .sort()
  .map((name) => ({ name, ...readStream(at(`streams/${name}.vid`)) }));

/** FNV-1a, 64 bits. */
function digest(bytes) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of bytes) {
    hash = ((hash ^ BigInt(byte)) * 0x100000001b3n) & 0xffffffffffffffffn;
  }

  return hash.toString(16).padStart(16, "0");
}

function digests() {
  const exports = start(module);
  let text = "";
  for (const { name, codec, frames } of streams) {
    const video = new Video(exports, codec);
    frames.forEach((frame, i) => {
      const kind = video.kind(frame);
      assert.equal(video.decode(frame), DECODED, `${name}, frame ${i}`);
      const pictures = `${digest(video.pixels(OFF))} ${digest(video.pixels(ON))}`;
      text += `${name} ${i} ${kind} ${video.width}x${video.height} ${pictures}\n`;
    });
    video.close();
  }

  return text;
}

assert.deepEqual(WebAssembly.Module.imports(module), []);
assert.deepEqual(
  WebAssembly.Module.exports(module)
    .map(({ name }) => name)
    .filter((name) => !name.startsWith("__"))
    .sort(),
  EXPORTS,
);

const text = digests();
if (option === "--update") {
  writeFileSync(at("digests.txt"), text);
}

assert.ok(
  text === readFileSync(at("digests.txt"), "utf8"),
  `tests/digests.txt differs from what is decoded:\n${text}`,
);

// The pointers and statuses across the boundary; what they mean is tested natively.
{
  const exports = start(module);
  assert.equal(exports.video_open(1, 512, 512), 0);
  for (const { name, codec, frames } of streams) {
    const video = new Video(exports, codec);
    assert.equal(video.pixels(), null, name);
    assert.equal(video.decode(Buffer.alloc(0)), NO_REFERENCE, name);
    assert.equal(video.decode(frames[1]), NO_REFERENCE, name);
    assert.equal(video.decode(frames[0]), DECODED, name);
    assert.equal(video.decode(Buffer.alloc(0)), REPEATED, name);
    assert.equal(video.decode(Buffer.alloc(4)), BROKEN, name);
    video.reset();
    assert.equal(video.width, 0, name);
    video.close();
    const small = new Video(exports, codec, 16, 16);
    assert.equal(small.decode(frames[0]), TOO_LARGE, name);
    small.close();
  }

  // More than there can be is refused, and what there was stays.
  const video = new Video(exports, SORENSON);
  assert.equal(exports.video_input(video.handle, 0xf0000000), 0);
  assert.equal(video.decode(streams[0].frames[0]), DECODED);
  video.close();
}

// A header that asks for 65535 by 65535 costs no memory.
{
  const exports = start(module);
  const before = exports.memory.buffer.byteLength;
  const video = new Video(exports, SORENSON);
  assert.equal(video.decode(Buffer.from("00008000ffffffff8520", "hex")), TOO_LARGE);
  assert.ok(exports.memory.buffer.byteLength - before <= PAGE);
}

// Thousands of frames, and of decoders opened and closed, take what the first few did.
for (const codec of [SORENSON, VP6, VP6_ALPHA]) {
  const exports = start(module);
  const own = streams.filter((stream) => stream.codec === codec);
  const play = (video, { frames }) => {
    for (const frame of frames) {
      video.decode(frame);
      video.pixels(ON);
    }

    video.decode(frames[0].subarray(0, frames[0].length >> 1));
  };
  const round = (open) => {
    for (const stream of own) {
      const video = open ?? new Video(exports, codec);
      play(video, stream);
      if (open) {
        video.reset();
      } else {
        video.close();
      }
    }
  };

  const kept = new Video(exports, codec);
  for (let i = 0; i < 10; i++) {
    round(kept);
    round(null);
  }

  const settled = exports.memory.buffer.byteLength;
  let frames = 0;
  let opened = 0;
  while (frames < 6000) {
    round(kept);
    round(null);
    frames += 2 * own.reduce((sum, stream) => sum + stream.frames.length + 1, 0);
    opened += own.length;
  }

  assert.equal(exports.memory.buffer.byteLength, settled, `memory grew, codec ${codec}`);
  console.log(
    `codec ${codec}: ${frames} frames, ${opened} decoders, ${settled / 1024} KiB of memory`,
  );
}

console.log(`${streams.length} streams decode to tests/digests.txt; no imports`);
