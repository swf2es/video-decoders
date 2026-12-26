// The API of README.md over an instance of the module, and the tests' streams.
import { readFileSync } from "node:fs";

export const SORENSON = 2;
export const VP6 = 4;
export const VP6_ALPHA = 5;

export const DECODED = 0;
export const REPEATED = 1;
export const BROKEN = -1;
export const TOO_LARGE = -2;
export const NO_REFERENCE = -3;

export const KEY = 0;
export const INTER = 1;
export const DROPPABLE = 2;
export const EMPTY = 3;

/** Deblocking, as DefineVideoStream has it. */
export const AS_THE_FRAME_SAYS = 0;
export const OFF = 1;
export const ON = 2;

/** One decoder of an instance's. */
export class Video {
  constructor(exports, codec, maxWidth = 4096, maxHeight = 4096) {
    this.exports = exports;
    this.handle = exports.video_open(codec, maxWidth, maxHeight);
    if (this.handle === 0) {
      throw new Error(`no codec ${codec}`);
    }
  }

  input(frame) {
    const at = this.exports.video_input(this.handle, frame.length);
    if (at === 0) {
      throw new Error(`no memory for ${frame.length} bytes`);
    }

    // Seen anew each time: the memory's buffer is another one after it grew.
    new Uint8Array(this.exports.memory.buffer).set(frame, at);
  }

  kind(frame) {
    this.input(frame);
    return this.exports.video_kind(this.handle);
  }

  decode(frame) {
    this.input(frame);
    return this.exports.video_decode(this.handle);
  }

  get width() {
    return this.exports.video_width(this.handle);
  }

  get height() {
    return this.exports.video_height(this.handle);
  }

  /** A copy of the last picture, or null. */
  pixels(deblocking = AS_THE_FRAME_SAYS) {
    const at = this.exports.video_pixels(this.handle, deblocking);
    if (at === 0) {
      return null;
    }

    return new Uint8Array(this.exports.memory.buffer, at, this.width * this.height * 4).slice();
  }

  reset() {
    this.exports.video_reset(this.handle);
  }

  close() {
    this.exports.video_close(this.handle);
  }
}

export function load(file) {
  return new WebAssembly.Module(readFileSync(file));
}

export function start(module) {
  return new WebAssembly.Instance(module).exports;
}

/** A stream as the tests keep it: the codec in a byte, then each frame behind its length, a u32. */
export function readStream(file) {
  const bytes = readFileSync(file);
  const frames = [];
  for (let at = 1; at < bytes.length; ) {
    const length = bytes.readUInt32LE(at);
    frames.push(bytes.subarray(at + 4, at + 4 + length));
    at += 4 + length;
  }

  return { codec: bytes[0], frames };
}

export function writeStream(codec, frames) {
  const parts = [Buffer.from([codec])];
  for (const frame of frames) {
    const length = Buffer.alloc(4);
    length.writeUInt32LE(frame.length);
    parts.push(length, frame);
  }

  return Buffer.concat(parts);
}
