// Decodes a BC7 texture to RGBA. Ported from bcdec_bc7 in bcdec by Sergii "iOrange" Kudlai
// (https://github.com/iOrange/bcdec, MIT License; the notice is in licenses/THIRD-PARTY-NOTICES.txt).

// How a block's 16 pixels split into two or three parts, 64 ways each: one bit per pixel (4 hex digits a way) for two
// parts, two bits per pixel (8 digits) for three. The first pixel of each part stores one bit less; for the first part
// that is pixel 0, for the others it is here, one digit a way.
const TWO_PARTS =
  'cccc8888eeeeecc8c880feecfec8ec80c800ffecfe80e800ffe8ff00fff0f000' +
  'f710008e710008ce008c731031008cce088c31106666366c17e80ff0718e399c' +
  'aaaaf0f05a5a33cc3c3c55aa9696a55a73ce13c8324c3bdc6996c33c99660660' +
  '027204e44e402720c936936c39c6639c93369cc6817ee718ccf00fcc7744ee22';
const THREE_PARTS =
  'aa6850506a5a50405a5a42005450a0a8a5a50000a0a050505555a0a05a5a5050' +
  'aa550000aa555500aaaa55009090909094949494a4a4a4a4a9a594502a0a4250' +
  'a59450400a425054a5a5a50055a0a0a0a8a854546a6a4040a4a450001a1a0500' +
  '0050a4a4aaa590901469691469691400a08585a0aa82141450a4a4506a5a0200' +
  'a9a580005090a0a8a8a090502424242400aa5500249249242449922450a50a50' +
  '500aa550aaaa444466660000a5a0a5a050a050a06928692844aaaa4466666600' +
  'aa44444454a854a89580958096969600a85454a880959580aa14141496960000' +
  'aaaa1414a05050a0a0a5a5a09600000040804080a9a8a9a8aaaaaa442a4a5254';
const SECOND_OF_TWO = 'fffffffffffffffff282288f28228822ff6828ff28222ff66268ff22fffff22f';
const SECOND_OF_THREE = '338383388866653333833368386685a88335688a638536683355585a5a8d3c33';
const THIRD_OF_THREE = 'f8fffffffffffff8f8fff8fa5f8afffffffaaa9ffffffffffffffffffffffff8';

/** The part of each pixel, and 4 added for the pixels that store one bit less. */
const PARTS = new Uint8Array(2 * 64 * 16);
for (let way = 0; way < 64; way++) {
  const two = parseInt(TWO_PARTS.slice(way * 4, way * 4 + 4), 16);
  const three = parseInt(THREE_PARTS.slice(way * 8, way * 8 + 8), 16);
  const a = way * 16;
  const b = (64 + way) * 16;
  for (let i = 0; i < 16; i++) {
    PARTS[a + i] = (two >>> i) & 1;
    PARTS[b + i] = (three >>> (2 * i)) & 3;
  }
  const firsts = [
    a,
    a + parseInt(SECOND_OF_TWO.charAt(way), 16),
    b,
    b + parseInt(SECOND_OF_THREE.charAt(way), 16),
    b + parseInt(THIRD_OF_THREE.charAt(way), 16),
  ];
  for (const i of firsts) PARTS[i]! |= 4;
}

interface Mode {
  parts: 1 | 2 | 3;
  partBits: number;
  colorBits: number;
  alphaBits: number;
  /** An extra low bit for the end colors: none, one for each end, or one shared by a part's two ends. */
  lowBit: 'none' | 'each' | 'shared';
  weightBits: number;
  /** A second set of weights, for alpha (or, swapped, for color). */
  weightBits2: number;
}
const mode = (
  parts: Mode['parts'],
  partBits: number,
  colorBits: number,
  alphaBits: number,
  lowBit: Mode['lowBit'],
  weightBits: number,
  weightBits2 = 0,
): Mode => ({ parts, partBits, colorBits, alphaBits, lowBit, weightBits, weightBits2 });
const MODES: readonly Mode[] = [
  mode(3, 4, 4, 0, 'each', 3),
  mode(2, 6, 6, 0, 'shared', 3),
  mode(3, 6, 5, 0, 'none', 2),
  mode(2, 6, 7, 0, 'each', 2),
  mode(1, 0, 5, 6, 'none', 2, 3),
  mode(1, 0, 7, 8, 'none', 2, 2),
  mode(1, 0, 7, 7, 'each', 4),
  mode(2, 6, 5, 5, 'each', 2),
];

const WEIGHTS: Record<number, readonly number[]> = {
  2: [0, 21, 43, 64],
  3: [0, 9, 18, 27, 37, 46, 55, 64],
  4: [0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64],
};

/** The pixels of a `width` x `height` BC7 texture at byte `start` of `data`: four bytes (RGBA) each, top row first. */
export function decodeBc7(data: Buffer, start: number, width: number, height: number): Buffer {
  const blocks = Math.ceil(width / 4) * Math.ceil(height / 4);
  if (start < 0 || start + blocks * 16 > data.length) throw new Error('Texture outside the file');

  const out = Buffer.alloc(width * height * 4);
  /** Up to six end colors, two for each part. */
  const ends = new Int32Array(24);
  const weights = new Uint8Array(16);
  let block = start;
  let bit = 0;
  const read = (bits: number): number => {
    let value = 0;
    for (let i = 0; i < bits; i++, bit++) value |= ((data[block + (bit >> 3)]! >> (bit & 7)) & 1) << i;
    return value;
  };

  for (let by = 0; by < height; by += 4) {
    for (let bx = 0; bx < width; bx += 4, block += 16) {
      bit = 0;
      let number = 0;
      while (number < 8 && read(1) === 0) number++;
      const m = MODES[number];
      if (!m) continue; // not a valid block: left transparent

      const way = read(m.partBits);
      const rotation = m.weightBits2 ? read(2) : 0;
      const swapped = number === 4 && read(1) === 1;

      const endCount = m.parts * 2;
      for (let channel = 0; channel < 3; channel++) {
        for (let e = 0; e < endCount; e++) ends[e * 4 + channel] = read(m.colorBits);
      }
      for (let e = 0; e < endCount; e++) ends[e * 4 + 3] = read(m.alphaBits);
      if (m.lowBit !== 'none') {
        let low = 0;
        for (let e = 0; e < endCount; e++) {
          if (m.lowBit === 'each' || e % 2 === 0) low = read(1);
          for (let c = 0; c < 4; c++) ends[e * 4 + c] = (ends[e * 4 + c]! << 1) | low;
        }
      }
      // Widen to 8 bits by repeating the top bits below.
      const extra = m.lowBit === 'none' ? 0 : 1;
      const widen = (i: number, bits: number) => {
        const value = ends[i]! << (8 - bits);
        ends[i] = value | (value >> bits);
      };
      for (let e = 0; e < endCount; e++) {
        for (let c = 0; c < 3; c++) widen(e * 4 + c, m.colorBits + extra);
        if (m.alphaBits) widen(e * 4 + 3, m.alphaBits + extra);
        else ends[e * 4 + 3] = 255;
      }

      const split = m.parts === 1 ? -1 : ((m.parts - 2) * 64 + way) * 16;
      const oneBitLess = (i: number) => (split < 0 ? i === 0 : (PARTS[split + i]! & 4) !== 0);
      for (let i = 0; i < 16; i++) weights[i] = read(oneBitLess(i) ? m.weightBits - 1 : m.weightBits);

      for (let i = 0; i < 16; i++) {
        let colorWeight = WEIGHTS[m.weightBits]![weights[i]!]!;
        let alphaWeight = colorWeight;
        if (m.weightBits2) {
          const second = WEIGHTS[m.weightBits2]![read(i === 0 ? m.weightBits2 - 1 : m.weightBits2)]!;
          if (swapped) colorWeight = second;
          else alphaWeight = second;
        }
        const x = bx + (i & 3);
        const y = by + (i >> 2);
        if (x >= width || y >= height) continue;
        const from = split < 0 ? 0 : (PARTS[split + i]! & 3) * 8;
        const at = (y * width + x) * 4;
        for (let c = 0; c < 4; c++) {
          const w = c === 3 ? alphaWeight : colorWeight;
          out[at + c] = (ends[from + c]! * (64 - w) + ends[from + 4 + c]! * w + 32) >> 6;
        }
        if (rotation) {
          const alpha = out[at + 3]!;
          out[at + 3] = out[at + rotation - 1]!;
          out[at + rotation - 1] = alpha;
        }
      }
    }
  }
  return out;
}
