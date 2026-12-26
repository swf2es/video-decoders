//! The API natively, on the streams of tests/streams. tests/wasm.mjs asks the same of the module,
//! and both hold every picture to tests/digests.txt: the module decodes as the native build does.
use std::fmt::Write;
use std::path::Path;

use super::*;

const LARGEST: usize = 512;
const OFF: u32 = 1;
const ON: u32 = 2;

const STREAMS: [&str; 9] = [
    "sorenson",
    "sorenson-droppable",
    "sorenson-fixed",
    "sorenson-odd",
    "sorenson-wide",
    "vp6-advanced",
    "vp6-alpha",
    "vp6-huffman",
    "vp6-simple",
];

struct Stream {
    codec: u32,
    frames: Vec<Vec<u8>>,
}

/// A codec in a byte, then each frame behind its length, a little-endian u32.
fn stream(name: &str) -> Stream {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(format!("tests/streams/{name}.vid"));
    let bytes = std::fs::read(path).unwrap();
    let mut frames = Vec::new();
    let mut rest = &bytes[1..];
    while let Some((length, after)) = rest.split_first_chunk::<4>() {
        let (frame, after) = after.split_at(u32::from_le_bytes(*length) as usize);
        frames.push(frame.to_vec());
        rest = after;
    }

    Stream {
        codec: bytes[0].into(),
        frames,
    }
}

/// The API's calls, without its pointers.
struct Decoder(*mut Video);

impl Decoder {
    fn new(codec: u32) -> Self {
        Self::within(codec, LARGEST, LARGEST)
    }

    fn within(codec: u32, width: usize, height: usize) -> Self {
        let video = video_open(codec, width, height);
        assert!(!video.is_null());
        Self(video)
    }

    fn input(&self, frame: &[u8]) {
        unsafe {
            let input = video_input(self.0, frame.len());
            assert!(!input.is_null());
            input.copy_from_nonoverlapping(frame.as_ptr(), frame.len());
        }
    }

    fn kind(&self, frame: &[u8]) -> i32 {
        self.input(frame);
        unsafe { video_kind(self.0) }
    }

    fn decode(&self, frame: &[u8]) -> i32 {
        self.input(frame);
        unsafe { video_decode(self.0) }
    }

    fn size(&self) -> (usize, usize) {
        unsafe { (video_width(self.0), video_height(self.0)) }
    }

    fn pixels(&self, deblocking: u32) -> Option<Vec<u8>> {
        let (width, height) = self.size();
        unsafe {
            let pixels = video_pixels(self.0, deblocking);
            (!pixels.is_null())
                .then(|| core::slice::from_raw_parts(pixels, width * height * 4).to_vec())
        }
    }

    fn reset(&self) {
        unsafe { video_reset(self.0) }
    }
}

impl Drop for Decoder {
    fn drop(&mut self) {
        unsafe { video_close(self.0) }
    }
}

/// FNV-1a, 64 bits.
fn digest(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, &byte| {
        (hash ^ u64::from(byte)).wrapping_mul(0x100_0000_01b3)
    })
}

#[test]
fn every_picture_has_its_digest() {
    let mut text = String::new();
    for name in STREAMS {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::new(codec);
        for (i, frame) in frames.iter().enumerate() {
            let kind = decoder.kind(frame);
            assert_eq!(decoder.decode(frame), DECODED, "{name}, frame {i}");
            let (width, height) = decoder.size();
            let off = digest(&decoder.pixels(OFF).unwrap());
            let on = digest(&decoder.pixels(ON).unwrap());
            writeln!(
                text,
                "{name} {i} {kind} {width}x{height} {off:016x} {on:016x}"
            )
            .unwrap();
        }
    }

    assert!(
        text == include_str!("../tests/digests.txt"),
        "tests/digests.txt differs from what is decoded:\n{text}"
    );
}

#[test]
fn an_unknown_codec_is_refused() {
    for codec in [0, 1, 3, 6, 7, u32::MAX] {
        assert!(video_open(codec, LARGEST, LARGEST).is_null());
    }
}

#[test]
fn a_new_decoder_has_no_picture() {
    for codec in [SORENSON, VP6, VP6_ALPHA] {
        let decoder = Decoder::new(codec);
        assert_eq!(decoder.size(), (0, 0));
        assert!(decoder.pixels(0).is_none());
        assert_eq!(decoder.kind(&[]), EMPTY);
        assert_eq!(decoder.decode(&[]), NO_REFERENCE);
    }
}

#[test]
fn a_frame_needs_the_picture_it_builds_on() {
    for name in STREAMS {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::new(codec);
        assert_eq!(decoder.decode(&frames[1]), NO_REFERENCE, "{name}");
        assert_eq!(decoder.decode(&frames[0]), DECODED, "{name}");
        assert_eq!(decoder.decode(&frames[1]), DECODED, "{name}");
        decoder.reset();
        assert_eq!(decoder.size(), (0, 0), "{name}");
        assert!(decoder.pixels(0).is_none(), "{name}");
        assert_eq!(decoder.decode(&frames[1]), NO_REFERENCE, "{name}");
    }
}

#[test]
fn decoding_again_from_a_key_frame_gives_the_same() {
    for name in STREAMS {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::new(codec);
        let play = || {
            frames
                .iter()
                .map(|frame| {
                    decoder.decode(frame);
                    digest(&decoder.pixels(0).unwrap())
                })
                .collect::<Vec<_>>()
        };
        let first = play();
        // From the last frame straight to the first, without a reset as well.
        assert!(play() == first, "{name}");
        decoder.reset();
        assert!(play() == first, "{name}");
    }
}

#[test]
fn an_empty_or_broken_frame_leaves_the_picture() {
    for name in STREAMS {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::new(codec);
        decoder.decode(&frames[0]);
        let picture = decoder.pixels(0);
        assert_eq!(decoder.decode(&[]), REPEATED, "{name}");
        assert!(decoder.pixels(0) == picture, "{name}");
        assert_eq!(decoder.decode(&[0; 4]), BROKEN, "{name}");
        assert!(decoder.pixels(0) == picture, "{name}");
    }
}

#[test]
fn a_frame_larger_than_the_limit_is_refused() {
    for name in STREAMS {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::new(codec);
        decoder.decode(&frames[0]);
        let (width, height) = decoder.size();
        // VP6 comes in whole macroblocks, so that its limit is the next one's. Sorenson's is the
        // picture's as it is shown, not as it is coded.
        let less = if codec == SORENSON { 1 } else { 16 };
        for (limit, status) in [
            ((width, height), DECODED),
            ((width - less, height), TOO_LARGE),
            ((width, height - less), TOO_LARGE),
            ((0, 0), TOO_LARGE),
        ] {
            let decoder = Decoder::within(codec, limit.0, limit.1);
            assert_eq!(decoder.decode(&frames[0]), status, "{name} in {limit:?}");
        }
    }
}

#[test]
fn a_vp6_limit_takes_in_the_macroblock_it_ends_in() {
    let Stream { codec, frames } = stream("vp6-simple");
    assert_eq!(Decoder::within(codec, 49, 33).decode(&frames[0]), DECODED);
    assert_eq!(Decoder::within(codec, 48, 33).decode(&frames[0]), TOO_LARGE);
}

/// A Sorenson frame of these bits behind its header: a start code, the version, the time, the size
/// by 16 bits a side, the type, no deblocking, a quantizer and nothing extra.
fn sorenson_frame(width: u16, height: u16, kind: u8, macroblocks: &str) -> Vec<u8> {
    let mut bits = format!("00000000000000001{:013b}001{width:016b}{height:016b}", 0);
    write!(bits, "{kind:02b}0010100{macroblocks}").unwrap();
    pack(&bits)
}

fn pack(bits: &str) -> Vec<u8> {
    bits.as_bytes()
        .chunks(8)
        .map(|byte| {
            let byte = format!("{:0<8}", str::from_utf8(byte).unwrap());
            u8::from_str_radix(&byte, 2).unwrap()
        })
        .collect()
}

/// The frame behind these bits, with its size written so: a code of 3 bits, and the numbers it asks
/// for.
fn with_size(before: &str, frame: &[u8], size: &str) -> Vec<u8> {
    let bits: String = frame.iter().map(|byte| format!("{byte:08b}")).collect();
    let numbers = match &bits[30..33] {
        "000" => 16,
        "001" => 32,
        _ => 0,
    };
    pack(&format!(
        "{before}{}{size}{}",
        &bits[..30],
        &bits[33 + numbers..]
    ))
}

/// A macroblock of a colour, each block a DC of 8 bits.
fn flat_macroblock() -> String {
    format!("10011{}", "01000000".repeat(6))
}

/// A macroblock cut inside its header, where h263-rs takes the rest from the reference.
const END: &str = "100001";

#[test]
fn a_header_of_a_huge_picture_is_refused() {
    let decoder = Decoder::new(SORENSON);
    for (width, height) in [(65535, 65535), (513, 1), (1, 513)] {
        let header = sorenson_frame(width, height, 0, &flat_macroblock());
        assert_eq!(decoder.kind(&header), KEY);
        assert_eq!(decoder.decode(&header), TOO_LARGE);
    }

    for (width, height) in [(0, 0), (0, 16), (16, 0)] {
        assert_eq!(
            decoder.decode(&sorenson_frame(width, height, 0, "")),
            BROKEN
        );
    }

    // The type the format reserves.
    assert_eq!(decoder.kind(&sorenson_frame(16, 16, 3, "")), BROKEN);
    assert_eq!(decoder.decode(&sorenson_frame(16, 16, 3, "")), BROKEN);
}

/// A size in whole macroblocks no longer fits the header's 16 bits.
#[test]
fn the_last_macroblock_of_a_header_is_refused() {
    let decoder = Decoder::within(SORENSON, usize::MAX, usize::MAX);
    let macroblocks = flat_macroblock().repeat(65520 / 16);
    for (size, status) in [(65519, DECODED), (65520, DECODED), (65521, TOO_LARGE)] {
        for (width, height) in [(size, 1), (1, size)] {
            let frame = sorenson_frame(width, height, 0, &macroblocks);
            assert_eq!(decoder.decode(&frame), status, "{width}x{height}");
        }
    }
}

/// However its size is written, and whatever is cut from it, a picture decodes to the same, and is
/// deblocked with what is behind the cut.
#[test]
fn a_picture_is_its_macroblocks_cut() {
    let bytes = |(width, height)| format!("000{width:08b}{height:08b}");
    let words = |(width, height)| format!("001{width:016b}{height:016b}");
    let sizes = [
        ((160, 120), "110".to_string()),
        ((160, 120), bytes((160, 120))),
        ((153, 113), bytes((153, 113))),
        ((160, 121), words((160, 121))),
        ((145, 128), words((145, 128))),
    ];
    let frames = stream("sorenson-fixed").frames;
    for ((width, height), size) in sizes {
        // With a bit too many before the start code as well, which h263-rs accepts.
        for late in ["", "0"] {
            let whole = Decoder::new(SORENSON);
            let cut = Decoder::new(SORENSON);
            for frame in &frames {
                assert_eq!(
                    whole.decode(&with_size("", frame, &bytes((160, 128)))),
                    DECODED
                );
                assert_eq!(cut.decode(&with_size(late, frame, &size)), DECODED);
                assert_eq!(cut.size(), (width, height));
                for deblocking in [OFF, ON] {
                    let pixels = whole.pixels(deblocking).unwrap();
                    let rows = pixels.chunks(160 * 4).take(height);
                    let shown: Vec<u8> = rows.flat_map(|row| &row[..width * 4]).copied().collect();
                    assert!(
                        cut.pixels(deblocking).unwrap() == shown,
                        "{width}x{height} by {size}"
                    );
                }
            }
        }
    }
}

/// The horizontal edge in the last row of macroblocks, which Flash Player 11 and 32 filter in the
/// first macroblock's columns alone, as many times as there are macroblocks.
#[test]
fn the_last_edge_is_deblocked_as_flash_does() {
    let blocks = format!("{:08b}{:08b}{:08b}{:08b}", 100, 100, 124, 124);
    let macroblock = format!("10011{blocks}{}", "11111111".repeat(2));
    for (count, first) in [
        (1, [100, 101, 123, 124]),
        (2, [101, 103, 121, 123]),
        (3, [103, 107, 117, 121]),
    ] {
        let decoder = Decoder::new(SORENSON);
        let frame = sorenson_frame(count * 16, 32, 0, &macroblock.repeat(count as usize * 2));
        assert_eq!(decoder.decode(&frame), DECODED);
        let pixels = decoder.pixels(ON).unwrap();
        // The green of a column's four rows about an edge, back as luma.
        let around = |x: usize, edge: usize| {
            [edge - 2, edge - 1, edge, edge + 1].map(|y| {
                let grey = f32::from(pixels[(y * usize::from(count) * 16 + x) * 4 + 1]);
                (grey * 219.0 / 255.0 + 16.0).round() as u8
            })
        };
        // The columns that no vertical edge reaches.
        for x in (0..usize::from(count) * 16).filter(|x| (2..6).contains(&(x % 8))) {
            assert_eq!(around(x, 8), [100, 101, 123, 124], "column {x} of {count}");
            let last = if x < 16 { first } else { [100, 100, 124, 124] };
            assert_eq!(around(x, 24), last, "column {x} of {count}");
        }
    }
}

#[test]
fn the_smallest_pictures_can_be_deblocked() {
    for (width, height) in [(1, 1), (1, 16), (16, 1), (2, 2), (3, 3), (9, 2)] {
        let decoder = Decoder::new(SORENSON);
        let frame = sorenson_frame(width, height, 0, &flat_macroblock());
        assert_eq!(decoder.decode(&frame), DECODED);
        assert_eq!(decoder.size(), (width.into(), height.into()));
        for deblocking in 0..3 {
            assert!(decoder.pixels(deblocking).is_some());
        }
    }
}

/// h263-rs reads a reference of another size as if it had the frame's.
#[test]
fn sorenson_changes_size_at_a_key_frame_alone() {
    let small = stream("sorenson-droppable").frames;
    let large = stream("sorenson").frames;
    let decoder = Decoder::new(SORENSON);
    decoder.decode(&small[0]);
    let picture = decoder.pixels(OFF);
    assert_eq!(decoder.decode(&large[1]), BROKEN);
    assert!(decoder.pixels(OFF) == picture);
    assert_eq!(decoder.decode(&small[1]), DECODED);

    // A key frame that ends early takes the rest from a reference of its size alone.
    assert_eq!(decoder.decode(&sorenson_frame(64, 48, 0, END)), DECODED);
    assert_eq!(decoder.decode(&small[0]), DECODED);
    assert_eq!(decoder.decode(&sorenson_frame(80, 64, 0, END)), BROKEN);
    assert!(decoder.pixels(OFF) == picture);
    assert_eq!(decoder.decode(&large[0]), DECODED);
    assert_eq!(decoder.decode(&large[1]), DECODED);
    assert_eq!(decoder.decode(&small[0]), DECODED);
    assert!(decoder.pixels(OFF) == picture);
}

#[test]
fn nothing_builds_on_a_droppable_frame() {
    let Stream { codec, frames } = stream("sorenson-droppable");
    let decoder = Decoder::new(codec);
    let (dropped, kept) = frames.split_last().unwrap();
    for frame in kept {
        decoder.decode(frame);
    }

    let without = decoder.pixels(OFF);
    assert_eq!(decoder.kind(dropped), DROPPABLE);
    assert_eq!(decoder.decode(dropped), DECODED);
    let with = decoder.pixels(OFF);
    assert!(with != without);
    // Decoded again it builds on the same picture, and so gives the same one.
    assert_eq!(decoder.decode(dropped), DECODED);
    assert!(decoder.pixels(OFF) == with);
}

#[test]
fn deblocking_is_the_frames_or_the_callers() {
    let Stream { codec, frames } = stream("sorenson");
    let decoder = Decoder::new(codec);
    let mut frame = frames[0].clone();
    // The flag is behind 33 bits, two sides of 8 bits and the type.
    let (byte, bit) = ((33 + 16 + 2) / 8, 7 - (33 + 16 + 2) % 8);
    let mut pictures = Vec::new();
    for flag in [0, 1] {
        frame[byte] = frame[byte] & !(1 << bit) | flag << bit;
        assert_eq!(decoder.decode(&frame), DECODED);
        pictures.push([0, OFF, ON, 5].map(|deblocking| decoder.pixels(deblocking)));
    }

    let [plain, flagged] = &pictures[..] else {
        unreachable!()
    };
    assert!(plain[1] != plain[2]);
    assert!(plain[0] == plain[1]);
    assert!(plain[3] == plain[2]);
    assert!(flagged[0] == flagged[2]);
    assert!(flagged[1..] == plain[1..]);
}

/// NihAV's decoder panics on a key frame of another size than it was opened with.
#[test]
fn vp6_changes_size_at_a_key_frame() {
    let names = ["vp6-simple", "vp6-advanced", "vp6-huffman"];
    let decoder = Decoder::new(VP6);
    for name in names.iter().chain(&names) {
        let fresh = Decoder::new(VP6);
        for frame in stream(name).frames {
            assert_eq!(decoder.decode(&frame), DECODED, "{name}");
            assert_eq!(fresh.decode(&frame), DECODED, "{name}");
            assert!(decoder.pixels(0) == fresh.pixels(0), "{name}");
        }
    }
}

/// The size to display that a key frame has beside its own is not used, as Flash does not.
#[test]
fn a_vp6_picture_has_its_coded_size() {
    // Its last key frame asks for one macroblock.
    let Stream { codec, frames } = stream("vp6-simple");
    let decoder = Decoder::new(codec);
    let key = frames
        .iter()
        .rfind(|frame| decoder.kind(frame) == KEY)
        .unwrap();
    assert_eq!(decoder.decode(key), DECODED);
    assert_eq!(decoder.size(), (64, 48));
}

/// NihAV's decoder finds out that the two do not go together after it has decoded the colours.
#[test]
fn colours_and_alpha_that_do_not_match_are_refused_before_decoding() {
    let frames = stream("vp6-alpha").frames;
    let split = |frame: &[u8]| {
        let length = usize::from(frame[1]) << 8 | usize::from(frame[2]);
        (frame[3..3 + length].to_vec(), frame[3 + length..].to_vec())
    };
    let ((key, key_alpha), (inter, inter_alpha)) = (split(&frames[0]), split(&frames[1]));
    let small = stream("vp6-huffman").frames.swap_remove(0);
    let mut simple = key_alpha.clone();
    simple[1] &= !(3 << 1);

    for (colours, alpha) in [
        (&key, &inter_alpha),
        (&inter, &key_alpha),
        (&inter, &simple),
        (&key, &small),
        (&key, &simple),
    ] {
        let head = (colours.len() as u32).to_be_bytes();
        let decoder = Decoder::new(VP6_ALPHA);
        let fresh = Decoder::new(VP6_ALPHA);
        for (i, frame) in frames.iter().enumerate() {
            assert_eq!(decoder.decode(frame), DECODED);
            assert_eq!(fresh.decode(frame), DECODED);
            assert!(decoder.pixels(0) == fresh.pixels(0), "frame {i}");
            let refused = [&head[1..], colours, alpha].concat();
            assert_eq!(decoder.decode(&refused), BROKEN);
            assert!(decoder.pixels(0) == fresh.pixels(0), "frame {i}");
        }
    }
}

/// A key frame refused for where its second partition starts, at first, left a decoder that read
/// the next frame by no profile.
#[test]
fn a_refused_vp6_key_frame_leaves_the_decoder() {
    for name in ["vp6-simple", "vp6-advanced", "vp6-huffman"] {
        let frames = stream(name).frames;
        let mut refused = frames[0].clone();
        refused[0] |= 1;
        refused[2..4].fill(0xff);
        let decoder = Decoder::new(VP6);
        let fresh = Decoder::new(VP6);
        for frame in &frames {
            assert_eq!(decoder.decode(frame), DECODED, "{name}");
            fresh.decode(frame);
            assert!(decoder.pixels(0) == fresh.pixels(0), "{name}");
            assert_eq!(decoder.decode(&refused), BROKEN, "{name}");
        }
    }
}

/// The largest limit there can be is one, not a sum that overflows.
#[test]
fn there_can_be_no_limit() {
    for name in STREAMS {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::within(codec, usize::MAX, usize::MAX);
        assert_eq!(decoder.decode(&frames[0]), DECODED, "{name}");
    }
}

/// NihAV's parser keeps some of what a key frame leaves out from the frames before it.
#[test]
fn nothing_before_a_vp6_key_frame_reaches_past_it() {
    for name in ["vp6-simple", "vp6-advanced", "vp6-huffman", "vp6-alpha"] {
        let Stream { codec, frames } = stream(name);
        let decoder = Decoder::new(codec);
        let last = (1..frames.len())
            .rfind(|&i| decoder.kind(&frames[i]) == KEY)
            .unwrap();
        let fresh = Decoder::new(codec);
        for (i, frame) in frames.iter().enumerate() {
            decoder.decode(frame);
            if i >= last {
                fresh.decode(frame);
                assert!(decoder.pixels(0) == fresh.pixels(0), "{name}, frame {i}");
            }
        }
    }
}

/// NihAV's decoder reads four bytes of any partition, and slices alpha's from past its end.
#[test]
fn short_vp6_partitions_do_not_panic() {
    for name in ["vp6-simple", "vp6-advanced", "vp6-huffman"] {
        let frames = stream(name).frames;
        for frame in &frames[..2] {
            for length in 0..frame.len() {
                let decoder = Decoder::new(VP6);
                decoder.decode(&frames[0]);
                decoder.decode(&frame[..length]);
            }
        }
    }

    let frames = stream("vp6-alpha").frames;
    for frame in &frames[..2] {
        let colours = usize::from(frame[1]) << 8 | usize::from(frame[2]);
        for length in 0..frame.len() {
            let decoder = Decoder::new(VP6_ALPHA);
            decoder.decode(&frames[0]);
            decoder.decode(&frame[..length]);
            // And the colours' frame cut, before all of alpha's.
            if length < colours {
                let head = [0, (length >> 8) as u8, length as u8];
                let cut = [&head, &frame[3..3 + length], &frame[3 + colours..]].concat();
                decoder.decode(&frames[0]);
                decoder.decode(&cut);
            }
        }
    }
}

#[test]
fn colours_are_no_brighter_than_their_alpha() {
    let Stream { codec, frames } = stream("vp6-alpha");
    let decoder = Decoder::new(codec);
    let mut alphas = [false; 256];
    for frame in &frames {
        decoder.decode(frame);
        for pixel in decoder.pixels(0).unwrap().as_chunks::<4>().0 {
            let [red, green, blue, alpha] = *pixel;
            assert!(red.max(green).max(blue) <= alpha);
            alphas[usize::from(alpha)] = true;
        }
    }

    // Alpha is the luma as it is, not stretched from the 16 to 235 of colours.
    assert!(alphas[0] && alphas[255]);
}
