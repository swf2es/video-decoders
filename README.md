# swf2es/video-decoders

Decoders for the video that SWF files embed, Sorenson H.263 and VP6, as one
WebAssembly file with a small C API. [swf2es](https://github.com/swf2es/swf2es)
loads it for the SWFs that have such video, which browsers do not decode.

The decoders are other people's work, used as they are and pinned by revision:

- Sorenson H.263 is [h263-rs](https://github.com/ruffle-rs/h263-rs), by Michael
  R. Welsh and the h263-rs contributors for
  [Ruffle](https://ruffle.rs): the decoder, the deblocking filter and the
  conversion to RGB, which VP6 goes through as well.
- VP6 is the decoder of [NihAV](https://nihav.org), by Kostya Shishkov, who
  licensed it so for Ruffle:
  [nihav-vp6](https://github.com/ruffle-rs/nihav-vp6).

What is here is the API around them, the checks that keep broken files from
ending in a panic, what Flash does otherwise (below), and the tests.

## The API

The module imports nothing. It exports its `memory` and these functions, with
pointers and `size_t` of 32 bits:

```c
video *video_open(uint32_t codec, size_t max_width, size_t max_height);
uint8_t *video_input(video *, size_t length);
int32_t video_kind(const video *);
int32_t video_decode(video *);
size_t video_width(const video *);
size_t video_height(const video *);
const uint8_t *video_pixels(video *, uint32_t deblocking);
void video_reset(video *);
void video_close(video *);
```

- `video_open` makes a decoder, as many as wanted beside each other. `codec` is
  the number DefineVideoStream and FLV have for it: 2 for Sorenson H.263, 4 for
  VP6, 5 for VP6 with alpha; null for any other. A frame larger than
  `max_width` by `max_height` is refused before anything is allocated for it. A
  picture takes memory for whole macroblocks, up to 15 pixels more a side.
- `video_input` gives room for a frame of `length` bytes, or null where there is
  not that much memory. The bytes are a VideoFrame tag's, without what an FLV
  has before them (a byte for Sorenson, two for VP6).
- `video_kind` says what the frame in the input is, by its header alone:

  | | |
  | --- | --- |
  | 0 | a key frame, which builds on no other: where decoding can start |
  | 1 | a frame that builds on the one before it |
  | 2 | a droppable one, which nothing builds on (Sorenson only): it can be skipped where it is not shown |
  | 3 | an empty one, which repeats the last picture |
  | -1 | none of these |

- `video_decode` decodes that frame, once:

  | | |
  | --- | --- |
  | 0 | there is a new picture |
  | 1 | the frame is empty: the last picture stays |
  | -1 | the frame is broken: the last picture stays |
  | -2 | the frame is larger than `video_open` allowed: the last picture stays |
  | -3 | the frame builds on a picture and there is none: a key frame must come first |

  After -1 the frames that follow may still decode, on the last picture that
  did, and look wrong until the next key frame.
- `video_width` and `video_height` are the last picture's, or 0. A key frame can
  change them. VP6 comes in whole macroblocks of 16 pixels, and its picture is
  of that size: the size to display that its key frames have as well is not
  used, which Flash ignores too as Ruffle's tests have it. `max_width` and `max_height` are rounded up to
  whole macroblocks for VP6.
- `video_pixels` gives the last picture, `width * height * 4` bytes of RGBA from
  the top row down without gaps, or null where there is none. The colours are
  premultiplied, as VP6 with alpha has them encoded; without alpha every pixel
  is opaque. They stay until the next call that takes the decoder and is not
  `video_width` or `video_height`. The conversion happens here and is kept, so
  frames decoded only to reach another cost no conversion.
- `deblocking` is DefineVideoStream's field, or what a script gave the video's
  `deblocking`: 0 does as the frame says, 1 is off, and more is on. It works on
  what is shown, never on what the next frame builds on, which is why it is asked
  for with the pixels. It is Sorenson's alone. Flash does not ask it for the first
  picture that a video on the stage shows, whichever frame that is, nor for the
  first after going back: that one is always as its frame says, so give 0 for it.
- `video_reset` forgets every picture, as for a seek back: the next frame must be
  a key frame. `video_close` frees the decoder.

A view of the memory is detached when the memory grows, which any of these
calls can make it do. `tests/video.mjs` is a small wrapper that minds this.

Every function returns; none throws. A panic in a decoder is a trap, which ends
the instance: discard it with all of its decoders and make another. No input is
known to cause one, and the fuzzer looks for them, but the decoders were
written to panic on what they do not expect, and running out of memory traps as
well.

## Sorenson as Flash has it

Measured in Flash Player 32's projector, and the deblocking in 11's as well:

- A picture is coded in whole macroblocks and shown cut to its size. A vector that
  leaves it reads what was decoded behind the cut, as in FFmpeg, and not the last
  row and column repeated.
- The deblocking filter works on the whole macroblocks too, before the cut, so
  what is hidden changes what is shown beside it.
- In the last row of macroblocks, the filter misses the luma's horizontal edge in
  the middle but for the first macroblock's 16 columns, which it filters as many
  times as the row has macroblocks. That is a slip of Flash's, kept here.

h263-rs repeats the last row and column and filters every edge once, so it is
given each frame with its size in whole macroblocks, and the rest is done here.

## Size and speed

About 218 KB, 72 KB by gzip and 57 KB by Brotli. It uses WebAssembly's SIMD.

Milliseconds a frame, the median, in Node 24 on an i9-13900H, one thread:

| | 320x240 | 640x480 | 1280x720 |
| --- | --- | --- | --- |
| Sorenson | 0.5 | 1.7 | 4.6 |
| of that, pixels | 0.2 | 0.8 | 2.4 |
| VP6 | 1.1 | 4.0 | 12.5 |
| of that, pixels | 0.1 | 0.6 | 1.8 |
| VP6 with alpha | 1.7 | 6.6 | 19.5 |
| of that, pixels | 0.2 | 0.8 | 2.5 |
| Memory of the instance, at most | 2.3 MB | 5.6 MB | 14.4 MB |

These are by `tests/bench.mjs` on the streams that `tools/streams.mjs --bench`
writes. The VP6 ones have vectors and coefficients at random, which is more work
than a film of the size.

## What it does not do

- H.264, Screen Video and sound, and reading SWF and FLV files.
- VP6's own deblocking and other processing of what is shown, which Flash offers
  as DefineVideoStream's levels: `deblocking` changes nothing for VP6.
- Interlaced VP6 has not been tested, for want of a stream.
- Sorenson is cut where its data ends early at a macroblock, and refused where it
  ends within one. VP6 has no such end: past its data it reads zeros.

## Tests

`tests/streams` holds nine small streams, all made here by `tools/streams.mjs`
from pictures it draws (`tools/picture.mjs`), so that nobody else's video is in
this repository. FFmpeg's encoder made the Sorenson ones, three of them of sizes
that are not whole macroblocks, with vectors across the cut. For VP6 there is no
such encoder, so `tools/vp6.mjs` is one, enough for tests: it writes both
profiles, all three ways to code coefficients, every macroblock type, the golden
frame, changed probabilities, and alpha.

- `cargo test --locked` tests the API natively, each check with an input that
  needs it, and holds every picture to `tests/digests.txt`.
- `node tests/wasm.mjs file.wasm` holds the module to the same digests, so that
  it decodes bit for bit as the native build does, and checks that it imports
  nothing and that its memory does not grow over thousands of frames and decoders.
- `node tests/fuzz.mjs file.wasm [cases]` decodes broken streams.
- `node tools/streams.mjs file.wasm` makes the streams again and compares with
  FFmpeg's decoder, which must be installed for this and for nothing else. VP6 is
  the same to the bit. Sorenson, whose format leaves the inverse transform's
  rounding open, is within 6 of 255 in each channel (4 at most today, 0.02 on
  average); over longer runs without a key frame 8 has been seen.

## Building

The toolchain is pinned in `rust-toolchain.toml` (Rust 1.97.1 with the wasm32
target), and the dependencies in `Cargo.lock`.

```sh
./build.sh    # target/wasm32-unknown-unknown/release/video_decoders.wasm
```

The same toolchain makes the same bytes wherever the folder and Cargo's are,
which `tests/reproducible.sh` checks. Rust built by a Linux distribution makes
others than rustup's, as the names of its standard library's files are in the
file. The releases are built by CI (`.github/workflows/ci.yml`) from their tags,
with rustup's, and each has the file and its SHA-256.

## Licence

Apache-2.0 (`LICENSE`). The notices of the decoders, the crates they use and
Rust's libraries are in `LICENSE.third-party`. `tools/vp6-tables.mjs`, which only
the tests' encoder uses, is from NihAV under its MIT licence, in the file.
