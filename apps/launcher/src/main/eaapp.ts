import crypto from 'node:crypto';
import net from 'node:net';

/**
 * The EA app's local game connection. Titanfall 2's OriginSDK connects to the EA app on
 * 127.0.0.1:3216 ("LSX"), answers a challenge and asks for the player's profile and an auth code for EA's ownership
 * check (Stryder). The launcher does the same once, before the game first starts, so the EA account is linked in the
 * launcher instead of through the game's pop-up and restart.
 *
 * The handshake: the EA app sends a challenge key; the answer is that key encrypted with a fixed AES-128-ECB key (the
 * same in every OriginSDK, published by the Maxima project), plus a key of our own. Later messages are encrypted with a
 * session key derived from the EA app's answer to our key. Messages are XML; each frame ends with a NUL byte;
 * encrypted frames are hex.
 *
 * The auth code is a secret: it goes to the gateway only (ealink.ts) and is never logged or stored.
 */

export const EA_APP_PORT = 3216;

/** What the game itself sends (seen in the EA app's log): Titanfall 2 started outside the EA app. */
const GAME_CONTENT_ID = '1039093';
const GAME_TITLE = 'Titanfall2';
const SDK_VERSION = '9.12.1.3';
/** The ownership check's client id, as the game asks for it. */
const AUTH_CLIENT_ID = 'TITANFALL2-PC-SERVER';

export const LSX_FIXED_KEY = Buffer.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);

export function lsxEncrypt(text: string, key: Buffer): string {
  const cipher = crypto.createCipheriv('aes-128-ecb', key, null);
  return Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]).toString('hex');
}

export function lsxDecrypt(hex: string, key: Buffer): string {
  const decipher = crypto.createDecipheriv('aes-128-ecb', key, null);
  const data = Buffer.from(hex.replace(/[^0-9a-fA-F]/g, ''), 'hex');
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

/** The session key: MSVC rand() seeded from the first two characters of the EA app's answer (version 3). */
export function lsxSessionKey(seed: number): Buffer {
  if (seed === 0) return LSX_FIXED_KEY;
  let state = 7;
  const rand = () => {
    state = (Math.imul(state, 214013) + 2531011) >>> 0;
    return (state >>> 16) & 0xffff;
  };
  state = (rand() + seed) >>> 0;
  const key = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) key[i] = rand() & 0xff;
  return key;
}

export function lsxSeed(acceptResponse: string): number {
  return ((acceptResponse.charCodeAt(0) << 8) | acceptResponse.charCodeAt(1)) & 0xffff;
}

function unescapeXml(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function xmlAttr(xml: string, name: string): string | undefined {
  const value = new RegExp(`\\s${name}="([^"]*)"`).exec(xml)?.[1];
  return value === undefined ? undefined : unescapeXml(value);
}

export type EAAppFailure =
  /** Nothing listens on the port: the EA app is not running. */
  | 'not_running'
  /** The EA app answered, but no EA account is signed in. */
  | 'not_signed_in'
  /** The EA app did not accept the connection, or gave no auth code (it may have changed). */
  | 'refused'
  | 'timeout';

export type EAAppResult =
  { ok: true; userId: string; persona: string; authCode: string } | { ok: false; reason: EAAppFailure };

export interface EAAppOptions {
  host?: string;
  port?: number;
  timeoutMs?: number;
}

/** Reads the signed-in EA account and a fresh auth code from the EA app, then disconnects. */
export function readEAApp(options: EAAppOptions = {}): Promise<EAAppResult> {
  const { host = '127.0.0.1', port = EA_APP_PORT, timeoutMs = 10_000 } = options;

  return new Promise((resolve) => {
    const socket = net.connect(port, host);
    let settled = false;
    let buffer = '';
    let sessionKey: Buffer | null = null;
    let nextId = 2;
    const pending = new Map<string, (xml: string) => void>();
    const ownKey = crypto.randomBytes(16).toString('hex');

    const finish = (result: EAAppResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs);

    const request = (inner: string) =>
      new Promise<string>((answer) => {
        const id = String(nextId++);
        pending.set(id, answer);
        const xml = `<LSX><Request recipient="EbisuSDK" id="${id}">${inner}</Request></LSX>`;
        socket.write(`${lsxEncrypt(xml, sessionKey!)}\0`);
      });

    const afterHandshake = async () => {
      const profile = await request('<GetProfile index="0" version="3"/>');
      const userId = xmlAttr(profile, 'UserId');
      const persona = xmlAttr(profile, 'Persona');
      if (!userId || !/^[1-9]\d{0,19}$/.test(userId) || !persona) {
        finish({ ok: false, reason: 'not_signed_in' });
        return;
      }
      const auth = await request(`<GetAuthCode ClientId="${AUTH_CLIENT_ID}" Scope="" version="3"/>`);
      const authCode = /<AuthCode\s/.test(auth) ? xmlAttr(auth, 'value') : undefined;
      if (!authCode) {
        finish({ ok: false, reason: 'refused' });
        return;
      }
      finish({ ok: true, userId, persona, authCode });
    };

    const onMessage = (xml: string) => {
      if (/<Challenge\s/.test(xml)) {
        const challenge = xmlAttr(xml, 'key');
        if (!challenge) return finish({ ok: false, reason: 'refused' });
        socket.write(
          `<LSX><Request recipient="EALS" id="1"><ChallengeResponse response="${lsxEncrypt(challenge, LSX_FIXED_KEY)}" ` +
            `key="${ownKey}" version="3"><ContentId>${GAME_CONTENT_ID}</ContentId><Title>${GAME_TITLE}</Title>` +
            `<MultiplayerId>${GAME_CONTENT_ID}</MultiplayerId><Language/><Version>${SDK_VERSION}</Version>` +
            '</ChallengeResponse></Request></LSX>\0',
        );
        return;
      }
      if (/<ChallengeAccepted\s/.test(xml)) {
        const accepted = xmlAttr(xml, 'response');
        // The EA app proves it knows the fixed key too; anything else listening on the port gets nothing more.
        if (!accepted || accepted !== lsxEncrypt(ownKey, LSX_FIXED_KEY)) {
          return finish({ ok: false, reason: 'refused' });
        }
        sessionKey = lsxSessionKey(lsxSeed(accepted));
        afterHandshake().catch(() => finish({ ok: false, reason: 'refused' }));
        return;
      }
      const id = /<Response[^>]*\sid="([^"]*)"/.exec(xml)?.[1];
      const answer = id ? pending.get(id) : undefined;
      if (id && answer) {
        pending.delete(id);
        answer(xml);
      }
      // Anything else (presence events the EA app pushes once a "game" is connected) is ignored.
    };

    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 1 << 20) return finish({ ok: false, reason: 'refused' });
      let end: number;
      while ((end = buffer.indexOf('\0')) >= 0) {
        const frame = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!frame) continue;
        let xml: string;
        try {
          xml = sessionKey && !frame.startsWith('<') ? lsxDecrypt(frame, sessionKey) : frame;
        } catch {
          return finish({ ok: false, reason: 'refused' });
        }
        onMessage(xml);
      }
    });
    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish({ ok: false, reason: error.code === 'ECONNREFUSED' ? 'not_running' : 'refused' }),
    );
    socket.on('close', () => finish({ ok: false, reason: 'refused' }));
  });
}
