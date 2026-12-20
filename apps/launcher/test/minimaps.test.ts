import fs from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { Minimaps } from '../src/main/minimaps';
import { decodeBc7 } from '../src/main/minimaps/bc7';
import { copyMinimaps } from '../src/main/minimaps/copy';
import { extractMinimap, MINIMAPS } from '../src/main/minimaps/extract';
import { encodePng } from '../src/main/minimaps/png';
import { HEADER_SIZE, unpackRpak } from '../src/main/minimaps/unpack';
import placement from '../src/renderer/assets/minimaps/minimaps.json';
import { tempDir, writeFile } from './helpers';

// No game files here: every rpak and picture below is made up by these helpers.

/** A BC7 block of one color, in mode 5 (7 bits a color, 8 alpha). */
function solidBlock(r: number, g: number, b: number, a: number): Buffer {
  let bits = 1n << 5n; // mode 5
  let at = 8n; // after the mode and rotation bits
  for (const channel of [r, r, g, g, b, b]) {
    bits |= BigInt(channel >> 1) << at;
    at += 7n;
  }
  bits |= (BigInt(a) << at) | (BigInt(a) << (at + 8n));
  const block = Buffer.alloc(16);
  block.writeBigUInt64LE(bits & 0xffffffffffffffffn, 0);
  block.writeBigUInt64LE(bits >> 64n, 8);
  return block;
}

/** A packed flag, sizes and the version every rpak starts with. */
function rpakHeader(flags: number): Buffer {
  const header = Buffer.alloc(HEADER_SIZE);
  header.write('RPak', 0, 'latin1');
  header.writeUInt16LE(7, 4);
  header.writeUInt16LE(flags, 6);
  return header;
}

/** An unpacked rpak with one picture of `width` x `height` pixels: a picture asset and its texture. */
function fakeRpak(id: bigint, width: number, height: number, blocks: Buffer): Buffer {
  const header = rpakHeader(0);
  header.writeUInt16LE(2, 0x3c); // pages
  header.writeUInt32LE(2, 0x44); // assets
  const headers = Buffer.alloc(128);
  headers.writeBigUInt64LE(77n, 56); // the picture's texture
  headers.writeUInt16LE(width, 64 + 16);
  headers.writeUInt16LE(height, 64 + 18);
  headers.writeUInt16LE(13, 64 + 22); // BC7
  const pages = Buffer.alloc(24);
  pages.writeUInt32LE(headers.length, 8);
  pages.writeUInt32LE(blocks.length, 12 + 8);
  const asset = (guid: bigint, type: string, headerAt: number, dataPage: number) => {
    const entry = Buffer.alloc(72);
    entry.writeBigUInt64LE(guid, 0);
    entry.writeInt32LE(0, 16);
    entry.writeInt32LE(headerAt, 20);
    entry.writeInt32LE(dataPage, 24);
    entry.write(type, 68, 'latin1');
    return entry;
  };
  return Buffer.concat([header, pages, asset(id, 'uimg', 0, -1), asset(77n, 'txtr', 64, 1), headers, blocks]);
}

type Step = { literals: Buffer } | { repeat: number; distance: number };

/**
 * Packs `size` bytes (the header included) the way the game's files are, from steps that say what to copy and what to
 * repeat. It knows only the codes these tests need: 1, 3 or 4 literals, and repeats of 4 or around 23.
 */
function pack(size: number, steps: Step[]): Buffer {
  const out: number[] = [...rpakHeader(0x100)];
  const slots: number[] = [];
  let written = 0; // bits put in so far
  let used = 0; // bits since the last refill
  const addSlots = (count: number) => {
    for (let i = 0; i < count; i++) slots.push(out.push(0) - 1);
  };
  const put = (bits: number, value: number) => {
    for (let i = 0; i < bits; i++, written++) {
      const slot = slots[written >> 3]!;
      out[slot] = out[slot]! | (((value >>> i) & 1) << (written & 7));
    }
    used += bits;
  };
  const refill = () => {
    addSlots(used >> 3);
    used &= 7;
  };
  addSlots(8);
  const sizeBits = 31 - Math.clz32(size);
  put(6, sizeBits);
  put(sizeBits, size - 2 ** sizeBits);
  refill();
  put(13, 0); // both windows 64 bits: no edges in this file
  refill();
  let afterLiterals = false;
  for (const step of steps) {
    refill();
    if ('literals' in step) {
      // Codes for 4, 3 and 1 literals.
      const code = { 4: [3, 2], 3: [4, 9], 1: [4, 14] }[step.literals.length];
      if (afterLiterals || !code) throw new Error('The test packer cannot do that');
      put(code[0]!, code[1]!);
      out.push(...step.literals);
      afterLiterals = true;
    } else {
      const long = step.repeat !== 4;
      if (long) put(afterLiterals ? 6 : 4, afterLiterals ? 15 : 6);
      else put(afterLiterals ? 1 : 2, 0);
      // Distance: 16 x (high - 1) + low, with low 0 (code 0), 1 (code 11) or 4 (code 3).
      const low = step.distance % 16;
      const high = (step.distance - low) / 16 + 1;
      const highBits = 31 - Math.clz32(high);
      put(4, highBits);
      const lowCode = { 0: [1, 0], 1: [6, 11], 4: [5, 3] }[low]!;
      put(lowCode[0]!, lowCode[1]!);
      put(highBits, high - 2 ** highBits);
      if (long) {
        const rest = step.repeat - 17 + (step.distance < 8 ? 13 : 0);
        // The short form: code 4 is 6 and one more bit, code 6 is 10 and five more.
        const [short, base, extra] = rest >= 10 ? [6, 10, 5] : [4, 6, 1];
        put(3, short!);
        put(extra!, rest - base!);
      }
      afterLiterals = false;
    }
  }
  return Buffer.from(out);
}

function readPng(png: Buffer) {
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const rows = inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
  const pixels = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width * 4; x++) {
      const at = y * width * 4 + x;
      pixels[at] = rows[y * (width * 4 + 1) + 1 + x]! + (x >= 4 ? pixels[at - 4]! : 0);
    }
  }
  return { width, height, pixels };
}

describe('unpackRpak', () => {
  it('returns a file that is not packed as it is', () => {
    const file = Buffer.concat([rpakHeader(0), Buffer.from('data')]);
    expect(unpackRpak(file)).toBe(file);
  });

  it('copies literals and repeats earlier output', () => {
    const file = pack(HEADER_SIZE + 59, [
      { literals: Buffer.from('abcd') },
      { repeat: 4, distance: 4 },
      { literals: Buffer.from('xyz') },
      { repeat: 23, distance: 1 },
      { repeat: 24, distance: 20 },
      { literals: Buffer.from('!') },
    ]);
    const text = unpackRpak(file).subarray(HEADER_SIZE).toString();
    const start = `abcdabcdxyz${'z'.repeat(23)}`;
    const want = `${start}${(start.slice(-20) + start.slice(-20)).slice(0, 24)}!`;
    expect(text).toBe(want);
  });

  it('refuses damaged files', () => {
    expect(() => unpackRpak(Buffer.from('nothing'))).toThrow('Not an rpak');
    const other = rpakHeader(0x100);
    other.writeUInt16LE(8, 4);
    expect(() => unpackRpak(other)).toThrow('version 8');
    const file = pack(HEADER_SIZE + 30, [{ literals: Buffer.from('abcd') }, { repeat: 4, distance: 4 }]);
    expect(() => unpackRpak(file)).toThrow();
    expect(() => unpackRpak(Buffer.concat([rpakHeader(0x100), Buffer.alloc(400, 0x5a)]))).toThrow();
  });
});

describe('decodeBc7', () => {
  it('decodes blocks in reading order and cuts the last ones at the edge', () => {
    const red = solidBlock(255, 0, 0, 255);
    const blue = solidBlock(0, 0, 255, 128);
    const pixels = decodeBc7(Buffer.concat([Buffer.alloc(3), red, blue]), 3, 6, 4);
    expect([...pixels.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect([...pixels.subarray(16, 20)]).toEqual([0, 0, 255, 128]);
    expect(pixels.length).toBe(6 * 4 * 4);
  });

  it('refuses a texture that does not fit in the file', () => {
    expect(() => decodeBc7(Buffer.alloc(16), 0, 8, 4)).toThrow('outside');
  });
});

describe('extractMinimap', () => {
  const green = solidBlock(0, 255, 0, 255);

  it('finds the picture and writes it as a PNG', () => {
    const png = readPng(extractMinimap(fakeRpak(0xabcn, 4, 4, green), 'abc'));
    expect(png).toMatchObject({ width: 4, height: 4 });
    expect([...png.pixels.subarray(60)]).toEqual([0, 255, 0, 255]);
  });

  it('cuts the border off a picture over 1024 pixels', () => {
    const png = readPng(extractMinimap(fakeRpak(1n, 1028, 4, Buffer.concat(Array(257).fill(green))), '1'));
    expect(png).toMatchObject({ width: 1024, height: 4 });
  });

  it('refuses a file without the picture', () => {
    expect(() => extractMinimap(fakeRpak(1n, 4, 4, green), '2')).toThrow('No such picture');
  });

  it('knows a picture for every map the page can place one on', () => {
    expect(Object.keys(MINIMAPS).sort()).toEqual(
      Object.keys(placement)
        .filter((key) => key.startsWith('mp_'))
        .sort(),
    );
  });
});

it('encodePng writes the pixels it was given', () => {
  const pixels = Buffer.from(Array.from({ length: 3 * 2 * 4 }, (_, i) => (i * 37) & 255));
  expect(readPng(encodePng(pixels, 3, 2))).toEqual({ width: 3, height: 2, pixels });
});

describe('copyMinimaps', () => {
  it('copies what it can read and skips the rest', async () => {
    const gameDir = await tempDir('minimap-game');
    const outDir = path.join(await tempDir('minimap-out'), 'minimaps');
    const paks = path.join(gameDir, 'r2', 'paks', 'Win64');
    const { pak, id } = MINIMAPS.mp_eden!;
    await writeFile(path.join(paks, pak), fakeRpak(BigInt(`0x${id}`), 4, 4, solidBlock(0, 0, 0, 255)));
    await writeFile(path.join(paks, MINIMAPS.mp_thaw!.pak), 'damaged');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const copied: string[] = [];
    await copyMinimaps(
      { gameDir, outDir, maps: ['mp_thaw', 'mp_grave', 'mp_eden', 'constructor'] },
      (map) => void copied.push(map),
    );
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
    expect(copied).toEqual(['mp_eden']);
    expect(await fs.readdir(outDir)).toEqual(['mp_eden.png']);
  });
});

describe('Minimaps', () => {
  it('asks only for missing pictures, once for a game folder', async () => {
    const dir = await tempDir('minimaps');
    await writeFile(path.join(dir, 'mp_eden.png'), 'picture');
    const run = vi.fn(async () => undefined);
    const minimaps = new Minimaps({ dir, run, onCopied: () => undefined });
    await Promise.all([minimaps.copyFrom('C:/game'), minimaps.copyFrom('C:/other')]);
    await minimaps.copyFrom('C:/game');
    expect(run).toHaveBeenCalledTimes(1);
    const maps = Object.keys(MINIMAPS).filter((map) => map !== 'mp_eden');
    expect(run).toHaveBeenCalledWith({ gameDir: 'C:/game', outDir: dir, maps }, expect.any(Function));
  });

  it('starts nothing when it has every picture', async () => {
    const dir = await tempDir('minimaps');
    for (const map of Object.keys(MINIMAPS)) await writeFile(path.join(dir, `${map}.png`), 'picture');
    const run = vi.fn(async () => undefined);
    await new Minimaps({ dir, run, onCopied: () => undefined }).copyFrom('C:/game');
    expect(run).not.toHaveBeenCalled();
  });

  it('gives a picture as a data: URL, and only for maps it knows', async () => {
    const dir = await tempDir('minimaps');
    await writeFile(path.join(dir, 'mp_eden.png'), 'picture');
    const minimaps = new Minimaps({ dir, run: async () => undefined, onCopied: () => undefined });
    const base64 = Buffer.from('picture').toString('base64');
    expect(await minimaps.picture('mp_eden')).toBe(`data:image/png;base64,${base64}`);
    expect(await minimaps.picture('mp_thaw')).toBeNull();
    expect(await minimaps.picture('../minimaps/mp_eden')).toBeNull();
    expect(await minimaps.picture(7)).toBeNull();
  });
});
