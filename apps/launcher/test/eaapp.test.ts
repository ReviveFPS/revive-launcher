import crypto from 'node:crypto';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LSX_FIXED_KEY,
  lsxDecrypt,
  lsxEncrypt,
  lsxSeed,
  lsxSessionKey,
  readEAApp,
  xmlAttr,
} from '../src/main/eaapp';

interface FakeOptions {
  /** GetProfile's attributes; absent: an EA app with nobody signed in. */
  profile?: { UserId: string; Persona: string };
  authCode?: string;
  /** Answers our key with something else (not the EA app). */
  badAccept?: boolean;
  /** Never answers GetAuthCode. */
  silent?: boolean;
}

const servers: net.Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => s.close(r))));
});

/** The EA app's side of the handshake, as the Maxima project implements it. */
async function fakeEAApp(options: FakeOptions): Promise<{ port: number; requests: string[] }> {
  const requests: string[] = [];
  const server = net.createServer((socket) => {
    const challenge = crypto.randomBytes(16).toString('hex');
    let key: Buffer | null = null;
    let buffer = '';
    socket.setEncoding('utf8');
    socket.write(
      `<LSX><Event sender="EALS"><Challenge build="release" key="${challenge}" version="13,841,1,6356"/></Event></LSX>\0`,
    );
    const send = (xml: string) => socket.write(`${key ? lsxEncrypt(xml, key) : xml}\0`);
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf('\0')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        const xml = key ? lsxDecrypt(frame, key) : frame;
        requests.push(xml.replace(/(response|key)="[^"]*"/g, '$1="…"'));
        if (xml.includes('<ChallengeResponse')) {
          expect(lsxDecrypt(xmlAttr(xml, 'response')!, LSX_FIXED_KEY)).toBe(challenge);
          const accept = options.badAccept
            ? lsxEncrypt('somebody else', LSX_FIXED_KEY)
            : lsxEncrypt(xmlAttr(xml, 'key')!, LSX_FIXED_KEY);
          send(
            `<LSX><Response id="1" sender="EALS"><ChallengeAccepted response="${accept}"/></Response></LSX>`,
          );
          key = lsxSessionKey(lsxSeed(accept));
          // The EA app pushes events once a game is connected; the launcher ignores them.
          send('<LSX><Event sender="EbisuSDK"><PresenceVisibilityEvent Visible="true"/></Event></LSX>');
          continue;
        }
        const id = /id="(\d+)"/.exec(xml)![1];
        if (xml.includes('<GetProfile')) {
          const p = options.profile;
          send(
            `<LSX><Response id="${id}" sender="EbisuSDK">` +
              (p
                ? `<GetProfileResponse UserIndex="0" UserId="${p.UserId}" PersonaId="1" Persona="${p.Persona}"/>`
                : '<ErrorSuccess Code="-1" Description="not signed in"/>') +
              '</Response></LSX>',
          );
        } else if (xml.includes('<GetAuthCode') && !options.silent) {
          send(
            `<LSX><Response id="${id}" sender="EbisuSDK">` +
              (options.authCode ? `<AuthCode value="${options.authCode}"/>` : '<ErrorSuccess Code="-1"/>') +
              '</Response></LSX>',
          );
        }
      }
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as net.AddressInfo).port, requests };
}

describe('the EA app connection', () => {
  it('derives the session key the way OriginSDK does', () => {
    // Seed 0 is the fixed key; any other seed gives a different 16-byte key.
    expect(lsxSessionKey(0)).toEqual(LSX_FIXED_KEY);
    const key = lsxSessionKey(lsxSeed('a1'));
    expect(key).toHaveLength(16);
    expect(key).not.toEqual(LSX_FIXED_KEY);
    expect(lsxDecrypt(lsxEncrypt('<LSX/>', key), key)).toBe('<LSX/>');
  });

  it('reads the EA account and an auth code, asking as Titanfall 2 does', async () => {
    const { port, requests } = await fakeEAApp({
      profile: { UserId: '1000000000001', Persona: 'Pilot&amp;One' },
      authCode: 'QUOxAAEA-code',
    });
    expect(await readEAApp({ port })).toEqual({
      ok: true,
      userId: '1000000000001',
      persona: 'Pilot&One',
      authCode: 'QUOxAAEA-code',
    });
    expect(requests[0]).toContain('<ContentId>1039093</ContentId><Title>Titanfall2</Title>');
    expect(requests.at(-1)).toContain('<GetAuthCode ClientId="TITANFALL2-PC-SERVER" Scope="" version="3"/>');
  });

  it('says when the EA app is not running', async () => {
    const server = net.createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address() as net.AddressInfo;
    await new Promise((r) => server.close(r));
    expect(await readEAApp({ port })).toEqual({ ok: false, reason: 'not_running' });
  });

  it('says when nobody is signed in to the EA app', async () => {
    const { port, requests } = await fakeEAApp({ authCode: 'x' });
    expect(await readEAApp({ port })).toEqual({ ok: false, reason: 'not_signed_in' });
    expect(requests.some((r) => r.includes('GetAuthCode'))).toBe(false);
  });

  it('gives up on something on the port that does not know the handshake', async () => {
    const { port, requests } = await fakeEAApp({
      profile: { UserId: '1', Persona: 'P' },
      authCode: 'x',
      badAccept: true,
    });
    expect(await readEAApp({ port })).toEqual({ ok: false, reason: 'refused' });
    expect(requests).toHaveLength(1);
  });

  it('says when the EA app gives no auth code, or does not answer', async () => {
    const none = await fakeEAApp({ profile: { UserId: '1', Persona: 'P' } });
    expect(await readEAApp({ port: none.port })).toEqual({ ok: false, reason: 'refused' });
    const silent = await fakeEAApp({ profile: { UserId: '1', Persona: 'P' }, authCode: 'x', silent: true });
    expect(await readEAApp({ port: silent.port, timeoutMs: 300 })).toEqual({ ok: false, reason: 'timeout' });
  });
});
