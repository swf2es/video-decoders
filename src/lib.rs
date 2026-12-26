//! Flash's embedded video decoded to RGBA, behind a small C API: Sorenson H.263 by h263-rs, and
//! VP6, with or without alpha, by NihAV's decoder. README.md documents the API for its callers.
//!
//! The decoders are used as they are. What is ours is here to hold them to an API that a page can
//! give any file to: a header asking for more than the caller accepts is refused before anything
//! is allocated, frames without the picture they build on are refused, and the inputs that make a
//! decoder panic are caught first (`sorenson.rs`, `vp6.rs`). A panic all the same executes
//! `unreachable`, which traps, and the caller then discards the instance.

mod sorenson;
#[cfg(test)]
mod tests;
mod vp6;

use sorenson::Sorenson;
use vp6::Vp6;

/// Sorenson H.263. The codecs are numbered as in DefineVideoStream and in FLV.
pub const SORENSON: u32 = 2;
/// VP6.
pub const VP6: u32 = 4;
/// VP6 with alpha: two VP6 frames, of the colours and of the alpha, behind the length of the first.
pub const VP6_ALPHA: u32 = 5;

/// Decoded: there is a new picture.
pub const DECODED: i32 = 0;
/// The frame is empty, as an encoder leaves one it skips: the last picture stays.
pub const REPEATED: i32 = 1;
/// The frame does not decode: the last picture stays.
pub const BROKEN: i32 = -1;
/// The frame is wider or higher than the caller accepts.
pub const TOO_LARGE: i32 = -2;
/// The frame builds on a picture, and there is none: no key frame has been decoded.
pub const NO_REFERENCE: i32 = -3;

/// A frame that builds on no other: where decoding can start.
pub const KEY: i32 = 0;
/// A frame that builds on the picture before it, and that the ones after it build on.
pub const INTER: i32 = 1;
/// A frame that builds on the picture before it, and that nothing builds on (Sorenson alone).
pub const DROPPABLE: i32 = 2;
/// A frame without data, which repeats the last picture.
pub const EMPTY: i32 = 3;

#[derive(Debug, PartialEq)]
enum Failure {
    Broken,
    TooLarge,
    NoReference,
}

/// The largest picture the caller accepts.
#[derive(Clone, Copy)]
struct Limit {
    width: usize,
    height: usize,
}

impl Limit {
    /// Called with what a header asks for before the decoder sees the frame, as the decoders
    /// allocate for whatever it says: 3.7 GB for a Sorenson header of 65535 by 65535.
    fn check(self, width: usize, height: usize) -> Result<(), Failure> {
        if width == 0 || height == 0 {
            Err(Failure::Broken)
        } else if width > self.width || height > self.height {
            Err(Failure::TooLarge)
        } else {
            Ok(())
        }
    }
}

enum Codec {
    Sorenson(Sorenson),
    Vp6(Vp6),
}

impl Codec {
    fn kind(&self, data: &[u8]) -> Option<i32> {
        match self {
            Codec::Sorenson(_) => sorenson::kind(data),
            Codec::Vp6(decoder) => decoder.kind(data),
        }
    }

    fn decode(&mut self, data: &mut Vec<u8>, limit: Limit) -> Result<(), Failure> {
        match self {
            Codec::Sorenson(decoder) => decoder.decode(data, limit),
            Codec::Vp6(decoder) => decoder.decode(data, limit),
        }
    }

    fn size(&self) -> Option<(usize, usize)> {
        match self {
            Codec::Sorenson(decoder) => decoder.size(),
            Codec::Vp6(decoder) => decoder.size(),
        }
    }

    fn deblocks(&self, deblocking: u32) -> bool {
        match self {
            Codec::Sorenson(decoder) => decoder.deblocks(deblocking),
            Codec::Vp6(_) => false,
        }
    }

    fn rgba(&self, deblock: bool) -> Vec<u8> {
        match self {
            Codec::Sorenson(decoder) => decoder.rgba(deblock),
            Codec::Vp6(decoder) => decoder.rgba(),
        }
    }

    fn reset(&mut self) {
        match self {
            Codec::Sorenson(decoder) => *decoder = Sorenson::new(),
            Codec::Vp6(decoder) => decoder.reset(),
        }
    }
}

/// One video being decoded.
pub struct Video {
    codec: Codec,
    limit: Limit,
    input: Vec<u8>,
    /// The last picture as RGBA, made when it is first asked for.
    pixels: Vec<u8>,
    /// Whether `pixels` is deblocked, or None where it is not the last picture's.
    shown: Option<bool>,
}

/// A decoder for `codec` that refuses pictures larger than `max_width` by `max_height`, or null
/// for a codec it does not know.
#[unsafe(no_mangle)]
pub extern "C" fn video_open(codec: u32, max_width: usize, max_height: usize) -> *mut Video {
    let limit = Limit {
        width: max_width,
        height: max_height,
    };
    let codec = match codec {
        SORENSON => Codec::Sorenson(Sorenson::new()),
        VP6 => Codec::Vp6(Vp6::new(false)),
        VP6_ALPHA => Codec::Vp6(Vp6::new(true)),
        _ => return core::ptr::null_mut(),
    };

    Box::into_raw(Box::new(Video {
        codec,
        limit,
        input: Vec::new(),
        pixels: Vec::new(),
        shown: None,
    }))
}

/// Room for a frame of `length` bytes, which the caller fills before `video_kind` or
/// `video_decode`, or null where there is not that much memory.
///
/// # Safety
/// `video` is one `video_open` gave that is not closed, here and below.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_input(video: *mut Video, length: usize) -> *mut u8 {
    let input = unsafe { &mut (*video).input };
    input.clear();
    if input.try_reserve(length).is_err() {
        return core::ptr::null_mut();
    }

    input.resize(length, 0);
    input.as_mut_ptr()
}

/// What the frame in the input is, by its header alone: `KEY`, `INTER`, `DROPPABLE` or `EMPTY`,
/// or `BROKEN`.
///
/// # Safety
/// As `video_input`'s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_kind(video: *const Video) -> i32 {
    let video = unsafe { &*video };
    video.codec.kind(&video.input).unwrap_or(BROKEN)
}

/// Decode the frame in the input, which this uses up.
///
/// # Safety
/// As `video_input`'s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_decode(video: *mut Video) -> i32 {
    let video = unsafe { &mut *video };
    if video.codec.kind(&video.input) == Some(EMPTY) {
        return match video.codec.size() {
            Some(_) => REPEATED,
            None => NO_REFERENCE,
        };
    }

    let result = video.codec.decode(&mut video.input, video.limit);
    video.input.clear();
    match result {
        Ok(()) => {
            video.shown = None;
            DECODED
        }
        Err(Failure::Broken) => BROKEN,
        Err(Failure::TooLarge) => TOO_LARGE,
        Err(Failure::NoReference) => NO_REFERENCE,
    }
}

/// The last picture's width, or 0 where there is none.
///
/// # Safety
/// As `video_input`'s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_width(video: *const Video) -> usize {
    unsafe { &*video }.codec.size().map_or(0, |size| size.0)
}

/// The last picture's height, or 0 where there is none.
///
/// # Safety
/// As `video_input`'s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_height(video: *const Video) -> usize {
    unsafe { &*video }.codec.size().map_or(0, |size| size.1)
}

/// The last picture as RGBA, premultiplied, from its top row, or null where there is none.
/// `deblocking` is DefineVideoStream's: 0 as the frame says, 1 off, more on. The picture is
/// converted here, not as it is decoded, so that frames passed over on the way to another cost
/// their decoding alone.
///
/// # Safety
/// As `video_input`'s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_pixels(video: *mut Video, deblocking: u32) -> *const u8 {
    let video = unsafe { &mut *video };
    if video.codec.size().is_none() {
        return core::ptr::null();
    }

    let deblock = video.codec.deblocks(deblocking);
    if video.shown != Some(deblock) {
        // Given back first, so that the new picture takes its place.
        video.pixels = Vec::new();
        video.pixels = video.codec.rgba(deblock);
        video.shown = Some(deblock);
    }

    video.pixels.as_ptr()
}

/// Forget every picture, as before a seek: the next frame must be a key frame.
///
/// # Safety
/// As `video_input`'s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_reset(video: *mut Video) {
    let video = unsafe { &mut *video };
    video.codec.reset();
    video.pixels = Vec::new();
    video.shown = None;
}

/// Free the decoder and its memory, for the next one to use.
///
/// # Safety
/// As `video_input`'s; the pointer is not used again.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn video_close(video: *mut Video) {
    drop(unsafe { Box::from_raw(video) });
}
