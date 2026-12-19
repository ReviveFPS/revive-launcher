/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />

/** Squirrel update feed URL, fixed at build time (vite.main.config.mts). Empty when updates are not set up. */
declare const __REVIVE_UPDATE_FEED__: string;

/** The api's address, fixed at build time (vite.main.config.mts): the session token is only ever sent there. */
declare const __REVIVE_API_URL__: string;

/** The gateway's address, fixed at build time (vite.main.config.mts): the EA auth code is only ever sent there. */
declare const __REVIVE_GATEWAY_URL__: string;

/** The Revive client release feed, fixed at build time (vite.main.config.mts; clientfeed.ts). */
declare const __REVIVE_CLIENT_FEED__: string;
