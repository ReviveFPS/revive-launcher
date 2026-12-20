// Reads a map's minimap picture out of the player's own game files. Read-only: the game folder is never changed.
import { decodeBc7 } from './bc7';
import { encodePng } from './png';
import { unpackRpak } from './unpack';

/** Where a map's picture is: a file in the game's r2/paks/Win64 folder and the picture's id in it. */
export interface MinimapSource {
  pak: string;
  id: string;
}

/** Every multiplayer map with a minimap (Rise has none), in the file the map first shipped in. */
export const MINIMAPS: Readonly<Record<string, MinimapSource>> = {
  mp_angel_city: { pak: 'mp_angel_city(01).rpak', id: 'ec6252c6c197452e' },
  mp_black_water_canal: { pak: 'mp_black_water_canal.rpak', id: '8d81300c9d9cc2ce' },
  mp_coliseum: { pak: 'mp_coliseum.rpak', id: '998d33c81236060a' },
  mp_coliseum_column: { pak: 'mp_coliseum_column(02).rpak', id: '60df31b99aac934c' },
  mp_colony02: { pak: 'mp_colony02(03).rpak', id: '938dc1a4b8f519f7' },
  mp_complex3: { pak: 'mp_complex3.rpak', id: 'be2ab86e0aa7737a' },
  mp_crashsite3: { pak: 'mp_crashsite3.rpak', id: 'eb667c61a3351ce1' },
  mp_drydock: { pak: 'mp_drydock.rpak', id: '1e1aa6bbe4aad489' },
  mp_eden: { pak: 'mp_eden.rpak', id: '545f4cf78c121318' },
  mp_forwardbase_kodai: { pak: 'mp_forwardbase_kodai.rpak', id: 'd192e70e6cd84901' },
  mp_glitch: { pak: 'mp_glitch(04).rpak', id: '90f2131afa129f82' },
  mp_grave: { pak: 'mp_grave.rpak', id: '5f009630a79094ca' },
  mp_homestead: { pak: 'mp_homestead.rpak', id: 'bb741b6c2015b390' },
  mp_lf_deck: { pak: 'mp_lf_deck(04).rpak', id: 'a1aecf812f48ad8d' },
  mp_lf_meadow: { pak: 'mp_lf_meadow(02).rpak', id: 'cc5b64efb4b776df' },
  mp_lf_stacks: { pak: 'mp_lf_stacks(02).rpak', id: '932b5332151b4cbe' },
  mp_lf_township: { pak: 'mp_lf_township(07).rpak', id: 'c6a68bea23176376' },
  mp_lf_traffic: { pak: 'mp_lf_traffic(06).rpak', id: 'ebc1f080ffc45d00' },
  mp_lf_uma: { pak: 'mp_lf_uma(08).rpak', id: '48a2b85ec2fd9b58' },
  mp_relic02: { pak: 'mp_relic02(05).rpak', id: 'cbc79419187c72ed' },
  mp_thaw: { pak: 'mp_thaw.rpak', id: 'a61deb85810e03bd' },
  mp_wargames: { pak: 'mp_wargames(06).rpak', id: '7317adbc7c1c2b69' },
};

/**
 * The two Coliseum pictures are 1028 pixels with a 2-pixel border; minimaps.json, which places a picture in the
 * world, is for the 1024 inside it.
 */
const MAX_SIDE = 1024;

interface Asset {
  id: bigint;
  type: string;
  /** Where the asset's header and its data are in the unpacked file, or null without one. */
  header: number | null;
  data: number | null;
}

/** The assets listed in an unpacked rpak (version 7). */
function readAssets(pak: Buffer): Asset[] {
  // The header's counts, then tables in a fixed order, then every page of data end to end.
  const patches = pak.readUInt16LE(0x3e);
  const pageCount = pak.readUInt16LE(0x3c);
  const assetCount = pak.readUInt32LE(0x44);
  let at = 0x58;
  if (patches > 0) {
    if (pak.readUInt32LE(0x58) !== 0) throw new Error('The file only changes another one');
    at = 0x60 + patches * 18;
  }
  at += pak.readUInt16LE(0x38) + pak.readUInt16LE(0x3a) * 16;
  const pagesAt = at;
  const assetsAt = pagesAt + pageCount * 12 + pak.readUInt32LE(0x40) * 8;
  let data =
    assetsAt +
    assetCount * 72 +
    pak.readUInt32LE(0x48) * 8 +
    pak.readUInt32LE(0x4c) * 4 +
    pak.readUInt32LE(0x50) * 4 +
    pak.readUInt32LE(0x54);

  const pages: number[] = [];
  for (let i = 0; i < pageCount; i++) {
    pages.push(data);
    data += pak.readUInt32LE(pagesAt + i * 12 + 8);
  }
  const pointer = (p: number): number | null => {
    const page = pages[pak.readInt32LE(p)];
    return page === undefined ? null : page + pak.readInt32LE(p + 4);
  };
  const assets: Asset[] = [];
  for (let i = 0; i < assetCount; i++) {
    const p = assetsAt + i * 72;
    assets.push({
      id: pak.readBigUInt64LE(p),
      type: pak.toString('latin1', p + 68, p + 72),
      header: pointer(p + 16),
      data: pointer(p + 24),
    });
  }
  return assets;
}

/** The BC7 format number in a texture's header. */
const FORMAT_BC7_SRGB = 13;

/** The picture with this id in a game file, as a PNG. Throws when the file is not what it should be. */
export function extractMinimap(file: Buffer, id: string): Buffer {
  const pak = unpackRpak(file);
  const assets = readAssets(pak);
  const picture = assets.find((a) => a.type === 'uimg' && a.id === BigInt(`0x${id}`));
  if (!picture || picture.header === null) throw new Error('No such picture in the file');
  // The picture's texture is an asset of its own.
  const textureId = pak.readBigUInt64LE(picture.header + 56);
  const texture = assets.find((a) => a.type === 'txtr' && a.id === textureId);
  if (!texture || texture.header === null || texture.data === null) throw new Error('No texture for it');
  const width = pak.readUInt16LE(texture.header + 16);
  const height = pak.readUInt16LE(texture.header + 18);
  const format = pak.readUInt16LE(texture.header + 22);
  if (format !== FORMAT_BC7_SRGB || width < 4 || height < 4 || width > 4096 || height > 4096) {
    throw new Error(`Unexpected texture: format ${format}, ${width} x ${height}`);
  }
  const pixels = decodeBc7(pak, texture.data, width, height);

  const w = Math.min(width, MAX_SIDE);
  const h = Math.min(height, MAX_SIDE);
  if (w === width && h === height) return encodePng(pixels, w, h);
  const left = (width - w) >> 1;
  const top = (height - h) >> 1;
  const cropped = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const from = ((top + y) * width + left) * 4;
    pixels.copy(cropped, y * w * 4, from, from + w * 4);
  }
  return encodePng(cropped, w, h);
}
