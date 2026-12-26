// VP6's constant tables, for the encoder in vp6.mjs, copied from nihav-vp6 (nihav-duck/src/codecs,
// https://github.com/ruffle-rs/nihav-vp6 at b412f20b). They are in no way part of the WebAssembly
// file's sources, and under NihAV's licence:
//
// Copyright (c) 2021 Kostya Shishkov
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

/** By the frame's quantizer. */
export const DC_QUANTS = [
  47, 47, 47, 47, 45, 43, 43, 43, 43, 43, 42, 41, 41, 40, 40, 40, 40, 35, 35, 35, 35, 33, 33, 33,
  33, 32, 32, 32, 27, 27, 26, 26, 25, 25, 24, 24, 23, 23, 19, 19, 19, 19, 18, 18, 17, 16, 16, 16,
  16, 16, 15, 11, 11, 11, 10, 10, 9, 8, 7, 5, 3, 3, 2, 2,
];

/** By the frame's quantizer. */
export const AC_QUANTS = [
  94, 92, 90, 88, 86, 82, 78, 74, 70, 66, 62, 58, 54, 53, 52, 51, 50, 49, 48, 47, 46, 45, 44, 43,
  42, 40, 39, 37, 36, 35, 34, 33, 32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20, 19, 18, 17,
  16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1,
];

/** The least level of each category of large ones. */
export const LEVEL_BASE = [5, 7, 11, 19, 35, 67];

/** The probabilities of the bits a large level adds to its category's base, up to a 128. */
export const LEVEL_BIT_PROBS = [
  [159, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [165, 145, 128, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [173, 148, 140, 128, 0, 0, 0, 0, 0, 0, 0, 0],
  [176, 155, 140, 135, 128, 0, 0, 0, 0, 0, 0, 0],
  [180, 157, 141, 134, 130, 128, 0, 0, 0, 0, 0, 0],
  [254, 254, 243, 230, 196, 177, 153, 140, 133, 130, 129, 128],
];

/** How many bits a large level adds, where they are Huffman coded. */
export const LEVEL_BITS = [1, 2, 3, 4, 5, 11];

/** The order a long vector's bits come in, before bit 3. */
export const LONG_VECTOR_ORDER = [0, 1, 2, 7, 6, 5, 4];

/** Whether a vector's component is long, at a key frame. */
export const VECTOR_LONG_PROBS = [162, 164];

/** A long component's bits, at a key frame. */
export const VECTOR_BIT_PROBS = [
  [247, 210, 135, 68, 138, 220, 239, 246],
  [244, 184, 201, 44, 173, 221, 239, 253],
];

/** A short component's tree, at a key frame. */
export const VECTOR_TREE_PROBS = [
  [225, 146, 172, 147, 214, 39, 156],
  [204, 170, 119, 235, 140, 230, 228],
];

/** Runs of zeros among the coefficients, at a key frame. */
export const ZERO_RUN_PROBS = [
  [198, 197, 196, 146, 198, 204, 169, 142, 130, 136, 149, 149, 191, 249],
  [135, 201, 181, 154, 98, 117, 132, 126, 146, 169, 184, 240, 246, 254],
];

/** Whether a frame changes the probability above, and so on below. */
export const VECTOR_LONG_CHANGES = [237, 231];

/** Of a component's sign. */
export const VECTOR_SIGN_CHANGES = [246, 243];

/** Of a short component's tree. */
export const VECTOR_TREE_CHANGES = [
  [253, 253, 254, 254, 254, 254, 254],
  [245, 253, 254, 254, 254, 254, 254],
];

/** Of a long component's bits. */
export const VECTOR_BIT_CHANGES = [
  [254, 254, 254, 254, 254, 250, 250, 252],
  [254, 254, 254, 254, 254, 251, 251, 254],
];

/** Of the DC's tokens, by plane. */
export const DC_CHANGES = [
  [146, 255, 181, 207, 232, 243, 238, 251, 244, 250, 249],
  [179, 255, 214, 240, 250, 255, 244, 255, 255, 255, 255],
];

/** Of a coefficient's place in the scan. */
export const SCAN_CHANGES = [
  0, 132, 132, 159, 153, 151, 161, 170, 164, 162, 136, 110, 103, 114, 129, 118, 124, 125, 132, 136,
  114, 110, 142, 135, 134, 123, 143, 126, 153, 183, 166, 161, 171, 180, 179, 164, 203, 218, 225,
  217, 215, 206, 203, 217, 229, 241, 248, 243, 253, 255, 253, 255, 255, 255, 255, 255, 255, 255,
  255, 255, 255, 255, 255, 255,
];

/** Of runs of zeros. */
export const ZERO_RUN_CHANGES = [
  [219, 246, 238, 249, 232, 239, 249, 255, 248, 253, 239, 244, 241, 248],
  [198, 232, 251, 253, 219, 241, 253, 255, 248, 249, 244, 238, 251, 255],
];

/** Of the AC's tokens, by what came before, plane and band. */
export const AC_CHANGES = [
  [
    [
      [227, 246, 230, 247, 244, 255, 255, 255, 255, 255, 255],
      [255, 255, 209, 231, 231, 249, 249, 253, 255, 255, 255],
      [255, 255, 225, 242, 241, 251, 253, 255, 255, 255, 255],
      [255, 255, 241, 253, 252, 255, 255, 255, 255, 255, 255],
      [255, 255, 248, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
    ],
    [
      [240, 255, 248, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 240, 253, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
    ],
  ],
  [
    [
      [206, 203, 227, 239, 247, 255, 253, 255, 255, 255, 255],
      [207, 199, 220, 236, 243, 252, 252, 255, 255, 255, 255],
      [212, 219, 230, 243, 244, 253, 252, 255, 255, 255, 255],
      [236, 237, 247, 252, 253, 255, 255, 255, 255, 255, 255],
      [240, 240, 248, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
    ],
    [
      [230, 233, 249, 255, 255, 255, 255, 255, 255, 255, 255],
      [238, 238, 250, 255, 255, 255, 255, 255, 255, 255, 255],
      [248, 251, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
    ],
  ],
  [
    [
      [225, 239, 227, 231, 244, 253, 243, 255, 255, 253, 255],
      [232, 234, 224, 228, 242, 249, 242, 252, 251, 251, 255],
      [235, 249, 238, 240, 251, 255, 249, 255, 253, 253, 255],
      [249, 253, 251, 250, 255, 255, 255, 255, 255, 255, 255],
      [251, 250, 249, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
    ],
    [
      [243, 244, 250, 250, 255, 255, 255, 255, 255, 255, 255],
      [249, 248, 250, 253, 255, 255, 255, 255, 255, 255, 255],
      [253, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
      [255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255],
    ],
  ],
];

/** What makes the DC's tokens' probabilities of its values', by the blocks beside it. */
export const DC_WEIGHTS = [
  [
    [122, 133],
    [133, 51],
    [142, -16],
  ],
  [
    [0, 1],
    [0, 1],
    [0, 1],
  ],
  [
    [78, 171],
    [169, 71],
    [221, -30],
  ],
  [
    [139, 117],
    [214, 44],
    [246, -3],
  ],
  [
    [168, 79],
    [210, 38],
    [203, 17],
  ],
];

/** Each coefficient's band. */
export const AC_BANDS = [
  0, 0, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  4, 4, 4, 4, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
];

/** Each coefficient's band in the scan, at a key frame. */
export const SCAN_ORDER = [
  0, 0, 1, 1, 1, 2, 2, 2, 2, 2, 2, 3, 3, 4, 4, 4, 5, 5, 5, 5, 6, 6, 7, 7, 7, 7, 7, 8, 8, 9, 9, 9, 9,
  9, 9, 10, 10, 11, 11, 11, 11, 11, 11, 12, 12, 12, 12, 12, 12, 13, 13, 13, 13, 13, 14, 14, 14, 14,
  15, 15, 15, 15, 15, 15,
];

/** Where each coefficient of the scan lies in its block. */
export const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

/** How often each macroblock type follows each, at a key frame, in pairs. */
export const MODE_COUNTS = [
  [42, 69, 2, 1, 7, 1, 42, 44, 22, 6, 3, 1, 2, 0, 5, 1, 1, 0, 0, 0],
  [8, 229, 1, 1, 8, 0, 0, 0, 0, 0, 2, 1, 1, 0, 0, 0, 1, 1, 0, 0],
  [35, 122, 1, 1, 6, 1, 34, 46, 0, 0, 2, 1, 1, 0, 1, 0, 1, 1, 0, 0],
];
