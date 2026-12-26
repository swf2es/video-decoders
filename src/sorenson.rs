//! Sorenson H.263, "Spark", through h263-rs: its decoder, its deblocking filter and its colour
//! conversion, which are Flash Player's as Ruffle found them.
use h263_rs::parser::H263Reader;
use h263_rs::{DecoderOption, H263State, PictureOption, PictureTypeCode};
use h263_rs_deblock::deblock::{QUANT_TO_STRENGTH, deblock};
use h263_rs_yuv::bt601::yuv420_to_rgba;

use crate::{DROPPABLE, EMPTY, Failure, INTER, KEY, Limit};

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

pub struct Sorenson {
    state: H263State,
}

impl Sorenson {
    pub fn new() -> Self {
        Self { state: state() }
    }

    pub fn decode(&mut self, data: &[u8], limit: Limit) -> Result<(), Failure> {
        let header = header(data).ok_or(Failure::Broken)?;
        let size = header.size.ok_or(Failure::Broken)?;
        limit.check(size.0.into(), size.1.into())?;
        let reference = self
            .state
            .get_reference_picture()
            .and_then(|picture| picture.format().into_width_and_height());

        if header.kind == KEY && reference != Some(size) {
            // What a cut key frame does not reach comes from the reference, which h263-rs reads
            // as if it had this picture's size: it panics where it has not.
            let mut state = state();
            decode(&mut state, data)?;
            self.state = state;
            return Ok(());
        }

        match reference {
            None => Err(Failure::NoReference),
            Some(reference) if reference != size => Err(Failure::Broken),
            Some(_) => decode(&mut self.state, data),
        }
    }

    pub fn size(&self) -> Option<(usize, usize)> {
        let (width, height) = self
            .state
            .get_last_picture()?
            .format()
            .into_width_and_height()?;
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
        let Some(picture) = self.state.get_last_picture() else {
            return Vec::new();
        };
        let (y, cb, cr) = picture.as_yuv();
        let width = picture.luma_samples_per_row();
        if !filter {
            return yuv420_to_rgba(y, cb, cr, width);
        }

        let chroma_width = picture.chroma_samples_per_row();
        let strength = QUANT_TO_STRENGTH[usize::from(picture.as_header().quantizer)];
        yuv420_to_rgba(
            &smooth(y, width, strength),
            &smooth(cb, chroma_width, strength),
            &smooth(cr, chroma_width, strength),
            width,
        )
    }
}

fn decode(state: &mut H263State, data: &[u8]) -> Result<(), Failure> {
    state
        .decode_next_picture(&mut H263Reader::from_source(data))
        .map_err(|_| Failure::Broken)
}

/// `deblock`, but for a plane of a single row, which has no edge to filter and on which it
/// panics.
fn smooth(plane: &[u8], width: usize, strength: u8) -> Vec<u8> {
    if plane.len() < width * 2 {
        return plane.to_vec();
    }

    deblock(plane, width, strength)
}
