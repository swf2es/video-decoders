// The pictures the tests' streams are encoded from, drawn here so that nobody else's are needed: a
// slope of colours, stripes, and a disc that moves, whose alpha is a slope inside a ring; and waves
// that move as a whole.

/** The planes of picture `t` of a film, 8-bit BT.601 as video has it, 16 to 235, with alpha. */
export function draw(width, height, t) {
  const halfWidth = (width + 1) >> 1;
  const halfHeight = (height + 1) >> 1;
  const y = new Uint8Array(width * height);
  const cb = new Uint8Array(halfWidth * halfHeight);
  const cr = new Uint8Array(halfWidth * halfHeight);
  const alpha = new Uint8Array(width * height);
  const centre = [width * (0.35 + 0.02 * t), height * (0.5 + 0.1 * Math.sin(t / 3))];
  const radius = Math.min(width, height) * 0.3;
  const away = (i, j) => Math.hypot(i + 0.5 - centre[0], j + 0.5 - centre[1]) / radius;

  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      const at = j * width + i;
      const distance = away(i, j);
      const stripes = j > height * 0.8 && ((i + t) >> 2) % 2 === 0 ? 60 : 0;
      y[at] = distance < 1 ? 190 - 90 * distance : 50 + (90 * i) / width + stripes;
      alpha[at] = distance < 1 ? 255 : Math.max(0, 255 - 300 * (distance - 1));
    }
  }

  for (let j = 0; j < halfHeight; j++) {
    for (let i = 0; i < halfWidth; i++) {
      const at = j * halfWidth + i;
      const inside = away(i * 2 + 0.5, j * 2 + 0.5) < 1;
      cb[at] = inside ? 90 : 110 + (60 * j) / halfHeight;
      cr[at] = inside ? 190 : 150 - (60 * i) / halfWidth;
    }
  }

  return { y, cb, cr, alpha };
}

/**
 * Picture `t` of a film that moves left and up under the camera, so that an encoder finds what
 * comes in at the right and lower edges behind them, in the picture before.
 */
export function pan(width, height, t) {
  const plane = (columns, rows, scale, middle, reach) => {
    const samples = new Uint8Array(columns * rows);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < columns; i++) {
        const x = i * scale + 3 * t;
        const y = j * scale + 2 * t;
        const waves = Math.sin(x / 4 + Math.sin(y / 9) * 2) + Math.sin(y / 5 - x / 13);
        samples[j * columns + i] = middle + (reach * waves) / 2;
      }
    }

    return samples;
  };
  const half = [(width + 1) >> 1, (height + 1) >> 1];
  return {
    y: plane(width, height, 1, 126, 90),
    cb: plane(...half, 2, 128, 50),
    cr: plane(...half, 2, 128, -50),
  };
}

/** The colours premultiplied, as Flash's encoders have them: black where there is no alpha. */
export function premultiply({ y, cb, cr, alpha }, width) {
  const halfWidth = (width + 1) >> 1;
  const chroma = (plane) =>
    plane.map((value, at) => {
      const i = (at % halfWidth) * 2;
      const j = Math.floor(at / halfWidth) * 2;
      return 128 + Math.round(((value - 128) * alpha[j * width + i]) / 255);
    });

  return {
    y: y.map((value, at) => 16 + Math.round(((value - 16) * alpha[at]) / 255)),
    cb: chroma(cb),
    cr: chroma(cr),
    alpha,
  };
}

/** The planes as RGBA, by h263-rs's conversion, in 16.16 fixed point, for comparing with it. */
export function toRgba({ y, cb, cr, alpha }, width) {
  const halfWidth = (width + 1) >> 1;
  const rgba = new Uint8ClampedArray(y.length * 4);
  for (let at = 0; at < y.length; at++) {
    const i = at % width;
    const j = Math.floor(at / width);
    const half = (j >> 1) * halfWidth + (i >> 1);
    const grey = (y[at] - 16) * 76309 + 32768;
    const blue = cb[half] - 128;
    const red = cr[half] - 128;
    rgba[at * 4] = (grey + red * 104597) >> 16;
    rgba[at * 4 + 1] = (grey - red * 53279 - blue * 25675) >> 16;
    rgba[at * 4 + 2] = (grey + blue * 132201) >> 16;
    rgba[at * 4 + 3] = alpha ? alpha[at] : 255;
    if (alpha) {
      for (let channel = 0; channel < 3; channel++) {
        rgba[at * 4 + channel] = Math.min(rgba[at * 4 + channel], alpha[at]);
      }
    }
  }

  return rgba;
}
