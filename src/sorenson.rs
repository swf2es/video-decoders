//! Sorenson H.263, "Spark", through h263-rs: its decoder, its deblocking filter and its colour
//! conversion, which are Flash Player's as Ruffle found them.
//!
//! A picture is coded in whole macroblocks and shown cut to its size. Flash keeps what is behind
//! the cut: vectors that leave the picture read it, and the deblocking filter does. h263-rs cuts
//! before it decodes, so it is given whole macroblocks here, and the cut is made after it.
use std::borrow::Cow;

use h263_rs::parser::H263Reader;
use h263_rs::{DecoderOption, H263State, PictureOption, PictureTypeCode};
use h263_rs_deblock::deblock::{QUANT_TO_STRENGTH, deblock};
use h263_rs_yuv::bt601::yuv420_to_rgba;

use crate::{DROPPABLE, EMPTY, Failure, INTER, KEY, Limit};

const MACROBLOCK: u16 = 16;

struct Header {
    kind: i32,
    /// None for the format the bitstream reserves.
    size: Option<(u16, u16)>,
}

fn state() -> H263State {
    H263State::new(DecoderOption::SORENSON_SPARK_BITSTREAM)
}

fn header(data: &[u8]) -> Option<Header> {
    let picture = state()
        .parse_picture(&mut H263Reader::from_source(data), None)
        .ok()??;
    let kind = match picture.picture_type {
        PictureTypeCode::IFrame => KEY,
        PictureTypeCode::PFrame => INTER,
        PictureTypeCode::DisposablePFrame => DROPPABLE,
        _ => return None,
    };

    Some(Header {
        kind,
        size: picture.format?.into_width_and_height(),
    })
}

pub fn kind(data: &[u8]) -> Option<i32> {
    if data.is_empty() {
        return Some(EMPTY);
    }

    Some(header(data)?.kind)
}

/// The size in whole macroblocks, or None past what a header can ask for.
fn round_up((width, height): (u16, u16)) -> Option<(u16, u16)> {
    Some((
        width.checked_next_multiple_of(MACROBLOCK)?,
        height.checked_next_multiple_of(MACROBLOCK)?,
    ))
}

/// The frame, whose header is sound, with another size in it. A size is a code of 3 bits, either a
/// size itself or saying that two numbers follow, of 8 bits or of 16. The last has room for any, so
/// it is what this writes. That moves what is behind it by whole bytes.
fn resize(data: &[u8], (width, height): (u16, u16)) -> Vec<u8> {
    // The start code is 16 zeros and a one, which h263-rs finds behind a bit too many as well.
    let late = u32::from(data[2] < 0x80);
    // Behind it are 13 bits, and then the size.
    let before = u32::from_be_bytes([data[0], data[1], data[2], data[3]]) >> (2 - late);
    let code = u16::from_be_bytes([data[3], data[4]]) >> (7 - late) & 7;
    let behind = 4 + match code {
        0 => 2,
        1 => 4,
        _ => 0,
    };

    // 65 bits, or 66, and the rest of the last byte as it was.
    let sizes = u128::from(width) << 16 | u128::from(height);
    let head = (u128::from(before) << 3 | 1) << 32 | sizes;
    let mut frame = Vec::with_capacity(data.len() + 4);
    frame.extend_from_slice(&(head << (7 - late)).to_be_bytes()[7..]);
    frame[8] |= data[behind] & 0x7f >> late;
    frame.extend_from_slice(&data[behind + 1..]);
    frame
}

pub struct Sorenson {
    state: H263State,
    /// The pictures' size as they are shown. A frame has the size of the one it builds on.
    size: Option<(u16, u16)>,
}

impl Sorenson {
    pub fn new() -> Self {
        Self {
            state: state(),
            size: None,
        }
    }

    pub fn decode(&mut self, data: &[u8], limit: Limit) -> Result<(), Failure> {
        let header = header(data).ok_or(Failure::Broken)?;
        let size = header.size.ok_or(Failure::Broken)?;
        limit.check(size.0.into(), size.1.into())?;
        let whole = round_up(size).ok_or(Failure::TooLarge)?;
        let data = if whole == size {
            Cow::Borrowed(data)
        } else {
            Cow::Owned(resize(data, whole))
        };

        if header.kind == KEY && self.size != Some(size) {
            // What a cut key frame does not reach comes from the reference, which h263-rs reads
            // as if it had this picture's size: it panics where it has not.
            let mut state = state();
            decode(&mut state, &data)?;
            self.state = state;
            self.size = Some(size);
            return Ok(());
        }

        match self.size {
            None => Err(Failure::NoReference),
            Some(reference) if reference != size => Err(Failure::Broken),
            Some(_) => decode(&mut self.state, &data),
        }
    }

    pub fn size(&self) -> Option<(usize, usize)> {
        let (width, height) = self.size?;
        Some((width.into(), height.into()))
    }

    /// DefineVideoStream's field: 0 leaves it to the frame, 1 is off, and the levels above, of
    /// which Sorenson has one, are on.
    pub fn deblocks(&self, deblocking: u32) -> bool {
        match deblocking {
            0 => self.state.get_last_picture().is_some_and(|picture| {
                picture
                    .as_header()
                    .options
                    .contains(PictureOption::USE_DEBLOCKER)
            }),
            1 => false,
            _ => true,
        }
    }

    pub fn rgba(&self, filter: bool) -> Vec<u8> {
        let (Some(picture), Some((width, height))) = (self.state.get_last_picture(), self.size())
        else {
            return Vec::new();
        };
        let (y, cb, cr) = picture.as_yuv();
        let strides = (
            picture.luma_samples_per_row(),
            picture.chroma_samples_per_row(),
        );
        let [y, cb, cr] = if filter {
            let strength = QUANT_TO_STRENGTH[usize::from(picture.as_header().quantizer)];
            [
                Cow::Owned(smooth_luma(y, strides.0, strength)),
                Cow::Owned(deblock(cb, strides.1, strength)),
                Cow::Owned(deblock(cr, strides.1, strength)),
            ]
        } else {
            [y, cb, cr].map(Cow::Borrowed)
        };

        let half = (width.div_ceil(2), height.div_ceil(2));
        yuv420_to_rgba(
            &cut(y, strides.0, (width, height)),
            &cut(cb, strides.1, half),
            &cut(cr, strides.1, half),
            width,
        )
    }
}

/// The first `width` samples of the first `height` rows of a plane.
fn cut(plane: Cow<[u8]>, stride: usize, (width, height): (usize, usize)) -> Cow<[u8]> {
    if plane.len() == width * height {
        return plane;
    }

    let mut shown = Vec::with_capacity(width * height);
    for row in plane.chunks_exact(stride).take(height) {
        shown.extend_from_slice(&row[..width]);
    }

    Cow::Owned(shown)
}

fn decode(state: &mut H263State, data: &[u8]) -> Result<(), Failure> {
    state
        .decode_next_picture(&mut H263Reader::from_source(data))
        .map_err(|_| Failure::Broken)
}

/// `deblock` as Flash has it for the luma. In the last row of macroblocks Flash filters the
/// horizontal edge in the middle once for each macroblock, but every time in the first one: the
/// first 16 columns as many times as the row has macroblocks, and the others never. The vertical
/// edges follow the horizontal ones there as everywhere.
fn smooth_luma(plane: &[u8], stride: usize, strength: u8) -> Vec<u8> {
    const BLOCK: usize = 8;
    /// The rows that the filter of a horizontal edge reads and changes, half on either side.
    const ROWS: usize = 4;

    let last = plane.len() - 2 * BLOCK * stride;
    let around =
        plane.len() - (BLOCK + ROWS / 2) * stride..plane.len() - (BLOCK - ROWS / 2) * stride;
    let mut rows = plane[around.clone()].to_vec();
    for x in [0, BLOCK] {
        // A plane 8 columns wide and 16 rows high has this edge and no other.
        let mut block: Vec<u8> = plane[last..]
            .chunks_exact(stride)
            .flat_map(|row| &row[x..x + BLOCK])
            .copied()
            .collect();
        for _ in 0..stride / usize::from(MACROBLOCK) {
            let filtered = deblock(&block, BLOCK, strength);
            if filtered == block {
                break;
            }
            block = filtered;
        }

        let filtered = block.chunks_exact(BLOCK).skip(BLOCK - ROWS / 2);
        for (row, filtered) in rows.chunks_exact_mut(stride).zip(filtered) {
            row[x..x + BLOCK].copy_from_slice(filtered);
        }
    }

    // A plane 4 rows high has vertical edges alone.
    let mut smooth = deblock(plane, stride, strength);
    smooth[around].copy_from_slice(&deblock(&rows, stride, strength));
    smooth
}
