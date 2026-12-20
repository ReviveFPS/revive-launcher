// Unpacks a Titanfall 2 .rpak file (format version 7). The packed data is one stream of bytes holding two things:
// literal bytes, copied as they are, and 64 bits at a time of codes that say how many literals to copy or how far back
// to repeat. Input and output are split into windows, with the size of each input block written at the output's window
// edges.

/** The file header, never packed. */
export const HEADER_SIZE = 0x58;
const MAGIC = 0x6b615052; // "RPak"
const VERSION = 7;
const FLAG_PACKED = 0x100;
/** Larger than any map file; a damaged size must not ask for all memory. */
const MAX_UNPACKED = 1 << 30;

type PrefixCode = readonly [bits: number, code: number, symbol: number];

/** Expands prefix codes into a table indexed by the next bits of the stream. */
function table(size: number, codes: readonly PrefixCode[]) {
  const symbols = new Int8Array(size);
  const lengths = new Uint8Array(size);
  for (const [bits, code, symbol] of codes) {
    for (let i = code; i < size; i += 1 << bits) {
      symbols[i] = symbol;
      lengths[i] = bits;
    }
  }
  return { symbols, lengths };
}

// A negative symbol copies that many literals, a positive one repeats that many bytes from earlier output. The second
// table is used right after literals.
// prettier-ignore
const OPS = table(256, [
  [2, 0, 4], [3, 2, -4], [4, 1, -2], [4, 5, -17], [4, 6, 17], [4, 9, -3], [4, 14, -1], [5, 3, 8], [5, 13, 5],
  [5, 19, 16], [5, 29, 6], [6, 7, -7], [6, 11, 7], [6, 15, -12], [6, 23, -10], [6, 27, -5], [6, 39, -8], [6, 43, 12],
  [6, 55, -11], [6, 59, -6], [7, 47, -9], [8, 31, 11], [8, 63, -13], [8, 95, 14], [8, 111, 9], [8, 127, -15],
  [8, 159, 13], [8, 191, -14], [8, 223, 15], [8, 239, 10], [8, 255, -16],
]);
// prettier-ignore
const OPS_AFTER_LITERALS = table(256, [
  [1, 0, 4], [2, 1, 5], [3, 3, 6], [5, 7, 7], [5, 23, 8], [6, 15, 17], [7, 31, 12], [7, 47, 9], [7, 111, 10],
  [8, 63, 14], [8, 95, 11], [8, 127, 16], [8, 191, 15], [8, 223, 13], [8, 255, -1],
]);
/** The low four bits of a distance. */
// prettier-ignore
const DISTANCE_LOW = table(64, [
  [1, 0, 0], [2, 1, 8], [5, 3, 4], [5, 19, 12], [6, 7, 6], [6, 11, 1], [6, 15, 11], [6, 23, 9], [6, 27, 3],
  [6, 31, 14], [6, 39, 7], [6, 43, 2], [6, 47, 13], [6, 55, 10], [6, 59, 5], [6, 63, 15],
]);

/** The symbol for "17 or more": the rest of the length follows, in the short form or (short code 0) the long one. */
const LONG_MATCH = 17;
const SHORT_BASE = [0, 0, 2, 4, 6, 8, 10, 42];
const SHORT_EXTRA = [0, 1, 1, 1, 1, 1, 5, 5];
const LONG_BASE = [74, 106, 138, 170, 202, 234, 266, 298, 330, 362, 394, 426, 938, 1450, 9642, 140714];
const LONG_EXTRA = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 9, 9, 13, 17, 21];

/** The next 64 bits of codes, as two halves, topped up from the stream a byte at a time. */
class BitBuffer {
  lo: number;
  hi: number;
  /** Bits taken since the last refill: that many at the top of `hi` are empty. */
  used = 0;

  constructor(
    private readonly src: Buffer,
    public pos: number,
  ) {
    this.lo = src.readUInt32LE(pos);
    this.hi = src.readUInt32LE(pos + 4);
    this.pos += 8;
  }

  peek(bits: number): number {
    return this.lo & ((1 << bits) - 1);
  }

  /** Drops up to 31 bits. */
  skip(bits: number): void {
    this.used += bits;
    if (bits === 0) return;
    this.lo = ((this.lo >>> bits) | (this.hi << (32 - bits))) >>> 0;
    this.hi >>>= bits;
  }

  take(bits: number): number {
    const value = this.peek(bits);
    this.skip(bits);
    return value;
  }

  /** Fills the empty top with whole bytes from the stream. */
  refill(): void {
    if (this.used === 0) return;
    if (this.used > 64) throw new Error('Damaged file: too many bits read');
    const a = this.src.readUInt32LE(this.pos);
    const b = this.src.readUInt32LE(this.pos + 4);
    const free = 64 - this.used;
    if (free > 32) this.hi |= a << (free - 32);
    else if (free === 32) this.hi = a;
    else if (free === 0) {
      this.lo = a;
      this.hi = b;
    } else {
      this.lo |= a << free;
      this.hi = (b << free) | (a >>> (32 - free));
    }
    this.pos += this.used >> 3;
    this.used &= 7;
    this.lo >>>= 0;
    this.hi = (this.hi & (0xffffffff >>> this.used)) >>> 0;
  }

  /** One byte put in early: the longest length codes need more bits than can be left after a distance. */
  addByte(): void {
    const at = 64 - this.used;
    const value = this.src[this.pos++] ?? 0;
    if (at >= 32) this.hi = (this.hi | (value << (at - 32))) >>> 0;
    else {
      this.lo = (this.lo | (value << at)) >>> 0;
      if (at > 24) this.hi = (this.hi | (value >>> (32 - at))) >>> 0;
    }
    this.used -= 8;
  }
}

/** The file as if it had never been packed: its header, then the unpacked data. */
export function unpackRpak(file: Buffer): Buffer {
  if (file.length < HEADER_SIZE || file.readUInt32LE(0) !== MAGIC) throw new Error('Not an rpak file');
  if (file.readUInt16LE(4) !== VERSION) throw new Error(`Unknown rpak version ${file.readUInt16LE(4)}`);
  if (!(file.readUInt16LE(6) & FLAG_PACKED)) return file;

  // Reading a few bytes past the end is normal: codes are read eight bytes at a time.
  const src = Buffer.concat([file, Buffer.alloc(16)]);
  const bits = new BitBuffer(src, HEADER_SIZE);

  // The stream opens with the unpacked size and the two window sizes.
  const sizeBits = bits.take(6);
  if (sizeBits > 30) throw new Error('Damaged file: bad size');
  const size = bits.peek(sizeBits) + 2 ** sizeBits;
  if (size > MAX_UNPACKED || size < HEADER_SIZE) throw new Error('Damaged file: bad size');
  bits.skip(sizeBits);
  bits.refill();
  const inWindowBits = ((bits.take(6) - 1) & 63) + 1;
  const outWindowBits = ((bits.take(6) - 1) & 63) + 1;
  bits.skip(1);
  const inWindow = 2 ** inWindowBits;
  const outWindow = 2 ** outWindowBits;

  // Each input block's size is a little-endian number in the stream, after the bytes the codes still need.
  const sizeBytes = inWindowBits >= 64 ? 0 : (inWindowBits >> 3) + 1;
  const readBlockSize = (at: number) => (sizeBytes ? src.readUIntLE(at, Math.min(sizeBytes, 6)) : 0);
  const blockSizeAt = bits.pos + (bits.used >> 3);
  let blockEnd = sizeBytes ? readBlockSize(blockSizeAt) : file.length;
  bits.refill();
  bits.pos = blockSizeAt + sizeBytes;

  let inEdge = inWindow - 7;
  let outEdge = size;
  if (outWindow < size) {
    outEdge = outWindow;
    blockEnd -= sizeBytes;
  }
  let checkAt = Math.min(inEdge, blockEnd);

  const dst = Buffer.alloc(size);
  let out = HEADER_SIZE;
  let afterLiterals = false;

  /** The rest of a long length. `early` when the buffer may be short of bits for the longest codes. */
  const longLength = (early: boolean): number => {
    const short = bits.take(3);
    if (short !== 0) return (SHORT_BASE[short] ?? 0) + bits.take(SHORT_EXTRA[short] ?? 0);
    const long = bits.take(4);
    const extra = LONG_EXTRA[long] ?? 0;
    if (early && bits.used - 3 + extra > 60) bits.addByte();
    return (LONG_BASE[long] ?? 0) + bits.take(extra);
  };
  const nearEdge = (at: number, window: number) => window - 1 - (at % window) < 15;

  for (;;) {
    const ops = afterLiterals ? OPS_AFTER_LITERALS : OPS;
    const next = bits.peek(8);
    const op = ops.symbols[next] ?? 0;
    bits.skip(ops.lengths[next] ?? 0);

    if (op < 0) {
      let length = -op;
      if (length === (afterLiterals ? 1 : LONG_MATCH)) {
        // The game copies 16 literals at once here, except where that would cross an edge.
        const careful = nearEdge(bits.pos, inWindow) || nearEdge(out, outWindow) || size - out < 16;
        length = (careful ? 1 : length) + longLength(false);
      }
      if (out + length > size || bits.pos + length > file.length) {
        throw new Error('Damaged file: literals past the end');
      }
      src.copy(dst, out, bits.pos, bits.pos + length);
      bits.pos += length;
      out += length;
      afterLiterals = true;
    } else {
      afterLiterals = false;
      let distanceBits = bits.take(4);
      if (distanceBits === 15) distanceBits += bits.take(2);
      const low = bits.peek(6);
      bits.skip(DISTANCE_LOW.lengths[low] ?? 0);
      const high = bits.take(distanceBits) + (1 << distanceBits);
      const distance = (DISTANCE_LOW.symbols[low] ?? 0) + high * 16 - 16;

      let length = op;
      if (op === LONG_MATCH) {
        length += longLength(true);
        if (distance < 8) length -= 13;
      }
      if (distance < 1 || distance > out || out + length > size) {
        throw new Error('Damaged file: bad repeat');
      }
      if (distance >= length) dst.copy(dst, out, out - distance, out - distance + length);
      else for (let i = 0; i < length; i++) dst[out + i] = dst[out + i - distance] ?? 0;
      out += length;
    }

    if (bits.pos >= checkAt) {
      if (out === outEdge) {
        if (out === size) break;
        // An output window is full: the next input block's size follows, whole within one input window.
        bits.skip(1);
        const left = sizeBytes ? (inWindow - (bits.pos % inWindow)) % inWindow : Infinity;
        if (left < sizeBytes) {
          bits.pos += left;
          if (inEdge < bits.pos) inEdge += inWindow;
        }
        blockEnd += readBlockSize(bits.pos);
        bits.pos += sizeBytes;
        outEdge = out + outWindow;
        if (outEdge >= size) {
          blockEnd += sizeBytes;
          outEdge = size;
        }
      }
      if (inEdge <= bits.pos) {
        bits.pos = Math.floor((bits.pos + 7) / inWindow) * inWindow;
        inEdge += inWindow;
      }
      checkAt = Math.min(inEdge, blockEnd);
    }
    bits.refill();
  }
  file.copy(dst, 0, 0, HEADER_SIZE);
  return dst;
}
