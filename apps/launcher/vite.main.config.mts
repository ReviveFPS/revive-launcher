import { defineConfig } from 'vite';

// The Squirrel update feed URL is fixed at build time and never taken from user input. Every build points at the
// prod feed; REVIVE_UPDATE_FEED overrides it, and an empty value turns
// updates off. Unpackaged runs (pnpm start) never check for updates.
const PROD_FEED = 'https://launcher.revivefps.com/updates/win32/x64';
const updateFeed = process.env.REVIVE_UPDATE_FEED ?? PROD_FEED;

// The api, which receives the session token, is fixed at build time the same way; REVIVE_API_URL points a build
// at a local api (http://localhost:8081).
const PROD_API = 'https://api.revivefps.com';
const apiUrl = (process.env.REVIVE_API_URL || PROD_API).replace(/\/+$/, '');

// The gateway, which receives the player's EA auth code when the launcher links the EA account (ealink.ts), is
// fixed at build time the same way; REVIVE_GATEWAY_URL points a build at a local gateway (http://127.0.0.1:8080).
const PROD_GATEWAY = 'https://gateway.revivefps.com';
const gatewayUrl = (process.env.REVIVE_GATEWAY_URL || PROD_GATEWAY).replace(/\/+$/, '');

// Revive client releases (scripts/release-client.mjs), beside it under client/. Releases are signed, so the
// URL only decides where to look; REVIVE_CLIENT_FEED points a build at another feed (a local test server).
const PROD_CLIENT_FEED = 'https://launcher.revivefps.com/client';
const clientFeed = (process.env.REVIVE_CLIENT_FEED || PROD_CLIENT_FEED).replace(/\/+$/, '');

export default defineConfig({
  define: {
    __REVIVE_UPDATE_FEED__: JSON.stringify(updateFeed),
    __REVIVE_API_URL__: JSON.stringify(apiUrl),
    __REVIVE_GATEWAY_URL__: JSON.stringify(gatewayUrl),
    __REVIVE_CLIENT_FEED__: JSON.stringify(clientFeed),
  },
});
