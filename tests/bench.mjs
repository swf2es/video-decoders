// node tests/bench.mjs video_decoders.wasm stream... : how long a frame of each stream takes to
// decode and its pixels to be made, once the engine has compiled the code that does it.
import { basename } from "node:path";
import { load, readStream, start, Video } from "./video.mjs";

const PASSES = 5;

const [file, ...streams] = process.argv.slice(2);
const module = load(file);

function quantile(times, at) {
  const sorted = times.toSorted((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * at)].toFixed(2);
}

for (const stream of streams) {
  const { codec, frames } = readStream(stream);
  const exports = start(module);
  const passes = Math.max(PASSES, Math.ceil(100 / frames.length));
  const decoding = [];
  const converting = [];
  let size = "";
  // The first pass, on code just compiled, is not counted.
  for (let pass = 0; pass <= passes; pass++) {
    const video = new Video(exports, codec);
    for (const frame of frames) {
      video.input(frame);
      const begun = performance.now();
      const status = exports.video_decode(video.handle);
      const decoded = performance.now();
      exports.video_pixels(video.handle, 0);
      const done = performance.now();
      if (status < 0) {
        throw new Error(`${stream}: a frame gives ${status}`);
      }

      if (pass > 0) {
        decoding.push(decoded - begun);
        converting.push(done - decoded);
      }
    }

    size = `${video.width}x${video.height}`;
    video.close();
  }

  const both = decoding.map((time, i) => time + converting[i]);
  const memory = (exports.memory.buffer.byteLength / 2 ** 20).toFixed(1);
  console.log(
    `${basename(stream)} ${size}, ${frames.length} frames: median ${quantile(both, 0.5)} ms ` +
      `(decoding ${quantile(decoding, 0.5)}, pixels ${quantile(converting, 0.5)}), ` +
      `p95 ${quantile(both, 0.95)}, memory ${memory} MiB`,
  );
}
