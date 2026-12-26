// Frames in and out of the files they come in, for the tools: FLV, and SWF's DefineVideoStream and
// VideoFrame tags.
import { inflateSync } from "node:zlib";

const VP6 = 4;
const VP6_ALPHA = 5;

/** An FLV of the frames, for FFmpeg to read. */
export function writeFlv(codec, frames, isKey) {
  const parts = [Buffer.from("FLV\x01\x01\0\0\0\x09\0\0\0\0", "latin1")];
  frames.forEach((frame, i) => {
    // VP6 has a byte of its own, how much to crop: nothing.
    const crop = codec === VP6 || codec === VP6_ALPHA ? 1 : 0;
    const size = 1 + crop + frame.length;
    const tag = Buffer.alloc(11 + size + 4);
    tag[0] = 9;
    tag.writeUIntBE(size, 1, 3);
    tag.writeUIntBE(i * 40, 4, 3);
    tag[11] = ((isKey(frame, i) ? 1 : 2) << 4) | codec;
    frame.copy(tag, 12 + crop);
    tag.writeUInt32BE(11 + size, 11 + size);
    parts.push(tag);
  });

  return Buffer.concat(parts);
}

/** The video streams of an FLV or a SWF, each its codec, the size a SWF shows it at, and frames. */
export function readVideo(bytes) {
  return bytes.toString("latin1", 0, 3) === "FLV" ? [readFlv(bytes)] : readSwf(bytes);
}

function readFlv(bytes) {
  const stream = { id: 0, codec: 0, frames: [] };
  for (let at = bytes.readUInt32BE(5) + 4; at + 11 <= bytes.length; ) {
    const size = bytes.readUIntBE(at + 1, 3);
    if (bytes[at] === 9) {
      const data = bytes.subarray(at + 11, at + 11 + size);
      stream.codec = data[0] & 15;
      const head = stream.codec === VP6 || stream.codec === VP6_ALPHA ? 2 : 1;
      stream.frames.push(data.subarray(head));
    }

    at += 11 + size + 4;
  }

  return stream;
}

function readSwf(file) {
  const bytes =
    file[0] === 0x43 ? Buffer.concat([file.subarray(0, 8), inflateSync(file.subarray(8))]) : file;
  if (bytes.toString("latin1", 1, 3) !== "WS" || bytes[0] === 0x5a) {
    throw new Error("neither an FLV nor a SWF that is plain or deflated");
  }

  const streams = new Map();
  let at = 8 + Math.ceil((5 + 4 * (bytes[8] >> 3)) / 8) + 4;
  while (at < bytes.length) {
    const head = bytes.readUInt16LE(at);
    at += 2;
    let size = head & 63;
    if (size === 63) {
      size = bytes.readUInt32LE(at);
      at += 4;
    }

    const code = head >> 6;
    if (code === 0) {
      break;
    }

    if (code === 60) {
      const id = bytes.readUInt16LE(at);
      const width = bytes.readUInt16LE(at + 4);
      const height = bytes.readUInt16LE(at + 6);
      const deblocking = (bytes[at + 8] >> 1) & 7;
      streams.set(id, { id, codec: bytes[at + 9], width, height, deblocking, frames: [] });
    } else if (code === 61) {
      streams.get(bytes.readUInt16LE(at))?.frames.push(bytes.subarray(at + 4, at + size));
    }

    at += size;
  }

  return [...streams.values()];
}
