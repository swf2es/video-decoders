//! VP6, with or without alpha, through NihAV's decoder, which Kostya Shishkov licensed under the
//! MIT License for Ruffle (nihav-vp6), and h263-rs's colour conversion.
use h263_rs_yuv::bt601::yuv420_to_rgba;
use nihav_core::codecs::{DecoderError, NADecoderSupport};
use nihav_core::formats::YUV420_FORMAT;
use nihav_core::frame::{NABufferType, NAVideoBufferRef, NAVideoInfo};
use nihav_duck::codecs::vp6::{VP6BR, VP56Decoder, VP56Parser};
use nihav_duck::codecs::vpcommon::{BoolCoder, VP_YUVA420_FORMAT};

use crate::{EMPTY, Failure, INTER, KEY, Limit};

/// Bytes ahead of a frame with alpha: the length of the colours' frame, big-endian.
const LENGTH: usize = 3;
const LONGEST: usize = 0xff_ffff;
const MACROBLOCK: usize = 16;
/// The profile whose frames always have a second partition.
const SIMPLE: u8 = 0;

/// The decoder for one coded size, which NihAV's keeps as it was opened: it panics on a key frame
/// of another.
struct Open {
    support: NADecoderSupport,
    parser: VP6BR,
    decoder: VP56Decoder,
    size: (usize, usize),
    /// The last key frame's profile, which the frames after it are read by.
    profile: u8,
}

pub struct Vp6 {
    alpha: bool,
    open: Option<Open>,
    last: Option<NAVideoBufferRef<u8>>,
}

/// A key frame's header, as far as it is needed before decoding.
#[derive(PartialEq)]
struct KeyHeader {
    size: (usize, usize),
    profile: u8,
}

/// Whole macroblocks, of which there are never more than the 255 a header can ask for.
fn round_up(size: usize) -> usize {
    size.min(255 * MACROBLOCK).next_multiple_of(MACROBLOCK)
}

fn is_key(frame: &[u8]) -> bool {
    frame[0] & 0x80 == 0
}

fn key_header(frame: &[u8]) -> Result<KeyHeader, Failure> {
    let header = BoolCoder::new(frame)
        .and_then(|mut coder| VP6BR::new().parse_header(&mut coder))
        .map_err(|_| Failure::Broken)?;

    Ok(KeyHeader {
        size: (
            usize::from(header.mb_w) * MACROBLOCK,
            usize::from(header.mb_h) * MACROBLOCK,
        ),
        profile: header.profile,
    })
}

/// How many zero bytes `frame` needs after it for its second partition to be read, or None where
/// the partition starts past its end. NihAV's `BoolCoder` reads four bytes of a partition of
/// three, and does not check where alpha's starts.
fn padding(frame: &[u8], profile: u8) -> Option<usize> {
    let at = if is_key(frame) { 2 } else { 1 };
    if frame[0] & 1 == 0 && profile != SIMPLE {
        return Some(0);
    }

    let offset = usize::from(u16::from_be_bytes([*frame.get(at)?, *frame.get(at + 1)?]));
    match frame.len().checked_sub(offset)? {
        0 => None,
        3 => Some(1),
        _ => Some(0),
    }
}

impl Open {
    fn new(alpha: bool, header: &KeyHeader) -> Result<Self, Failure> {
        let (width, height) = header.size;
        let format = if alpha {
            VP_YUVA420_FORMAT
        } else {
            YUV420_FORMAT
        };
        let mut support = NADecoderSupport::new();
        let mut decoder = VP56Decoder::new(6, alpha, false);
        decoder
            .init(&mut support, NAVideoInfo::new(width, height, false, format))
            .map_err(|_| Failure::Broken)?;

        Ok(Self {
            support,
            parser: VP6BR::new(),
            decoder,
            size: header.size,
            profile: header.profile,
        })
    }
}

impl Vp6 {
    pub fn new(alpha: bool) -> Self {
        Self {
            alpha,
            open: None,
            last: None,
        }
    }

    pub fn reset(&mut self) {
        self.open = None;
        self.last = None;
    }

    pub fn kind(&self, data: &[u8]) -> Option<i32> {
        // A frame with alpha of no colours is one skipped as well.
        let start = if self.alpha { LENGTH } else { 0 };
        if data.len() <= start {
            return Some(EMPTY);
        }

        Some(if is_key(&data[start..]) { KEY } else { INTER })
    }

    pub fn decode(&mut self, data: &mut Vec<u8>, limit: Limit) -> Result<(), Failure> {
        let (colours, alpha) = self.split(data)?;
        // Fewer bytes hold no frame, and the decoder reads four without looking.
        if colours.len() < 4 || alpha.is_some_and(|alpha| alpha.len() < 4) {
            return Err(Failure::Broken);
        }

        // Everything is checked before the decoder is touched: a frame refused here leaves it as
        // it was, and its parser never without the profile the paddings are found by.
        let header = if is_key(colours) {
            let header = key_header(colours)?;
            // Whole macroblocks, which may go past a size that is not of them.
            let whole = Limit {
                width: round_up(limit.width),
                height: round_up(limit.height),
            };
            whole.check(header.size.0, header.size.1)?;
            // The decoder has one size and one profile for both. It takes the profile of the alpha
            // that it refuses, and only after it has decoded the colours.
            if let Some(alpha) = alpha
                && key_header(alpha)? != header
            {
                return Err(Failure::Broken);
            }

            Some(header)
        } else {
            None
        };
        let profile = match (&header, &self.open) {
            (Some(header), _) => header.profile,
            (None, Some(open)) => open.profile,
            (None, None) => return Err(Failure::NoReference),
        };
        if header.is_none() && alpha.is_some_and(is_key) {
            return Err(Failure::Broken);
        }

        let colours_padding = padding(colours, profile).ok_or(Failure::Broken)?;
        let alpha_padding = match alpha {
            Some(alpha) => padding(alpha, profile).ok_or(Failure::Broken)?,
            None => 0,
        };
        if self.alpha && colours.len() + colours_padding > LONGEST {
            return Err(Failure::Broken);
        }

        pad(data, self.alpha, colours_padding, alpha_padding);

        if let Some(header) = header {
            match &mut self.open {
                Some(open) if open.size == header.size => {
                    // Nothing of what came before reaches a key frame, or what follows it.
                    open.parser = VP6BR::new();
                    open.profile = header.profile;
                }
                open => *open = Some(Open::new(self.alpha, &header)?),
            }
        }

        let open = self.open.as_mut().ok_or(Failure::NoReference)?;
        let decoded = open
            .decoder
            .decode_frame(&mut open.support, data, &mut open.parser);
        match decoded {
            Ok((NABufferType::Video(picture), _)) => {
                self.last = Some(picture);
                Ok(())
            }
            Err(DecoderError::MissingReference) => Err(Failure::NoReference),
            _ => Err(Failure::Broken),
        }
    }

    /// The frame of the colours and, with alpha, the one of the alpha.
    fn split<'a>(&self, data: &'a [u8]) -> Result<(&'a [u8], Option<&'a [u8]>), Failure> {
        if !self.alpha {
            return Ok((data, None));
        }

        let length = usize::from(data[0]) << 16 | usize::from(data[1]) << 8 | usize::from(data[2]);
        let (colours, alpha) = data[LENGTH..]
            .split_at_checked(length)
            .ok_or(Failure::Broken)?;
        Ok((colours, Some(alpha)))
    }

    pub fn size(&self) -> Option<(usize, usize)> {
        Some(self.last.as_ref()?.get_dimensions(0))
    }

    pub fn rgba(&self) -> Vec<u8> {
        let Some(picture) = &self.last else {
            return Vec::new();
        };
        // The planes follow one another without gaps, as the size is of whole macroblocks.
        let plane = |i: usize| {
            let (width, height) = picture.get_dimensions(i);
            assert_eq!(picture.get_stride(i), width);
            &picture.get_data()[picture.get_offset(i)..][..width * height]
        };
        let mut rgba = yuv420_to_rgba(plane(0), plane(1), plane(2), picture.get_dimensions(0).0);
        if self.alpha {
            for (pixel, &alpha) in rgba.as_chunks_mut::<4>().0.iter_mut().zip(plane(3)) {
                // The colours are premultiplied before they are encoded, which leaves some a
                // little brighter than their alpha allows.
                *pixel = [
                    pixel[0].min(alpha),
                    pixel[1].min(alpha),
                    pixel[2].min(alpha),
                    alpha,
                ];
            }
        }

        rgba
    }
}

/// Add the zero bytes `padding` asks for, which read as the end of the data does.
fn pad(data: &mut Vec<u8>, alpha: bool, colours_padding: usize, alpha_padding: usize) {
    if alpha && colours_padding > 0 {
        let length = u32::from_be_bytes([0, data[0], data[1], data[2]]) + 1;
        data[..LENGTH].copy_from_slice(&length.to_be_bytes()[1..]);
        data.insert(LENGTH + length as usize - 1, 0);
    }

    if alpha_padding > 0 || (!alpha && colours_padding > 0) {
        data.push(0);
    }
}
