import fs from 'node:fs';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';
import { prepareSigning } from './scripts/lib/signing.mjs';

// client/ (scripts/stage-client.mjs) ships inside the app as resources/client. Released launchers carry a placeholder:
// they download the Revive client from the client feed (pnpm release-client). A launcher built with a real client
// installs that one instead, for a local test (pnpm start, pnpm make).
const clientDir = 'client';
if (!fs.existsSync(`${clientDir}/manifest.json`)) {
  throw new Error(
    'No staged client. Run "pnpm stage-client --placeholder" (or "pnpm stage-client" for a test) first.',
  );
}

// Releases: GitHub Actions runs `pnpm stage-launcher` (`electron-forge make`, then scripts/stage-launcher.mjs uploads
// the build to staging), and it is signed and published to the update feed by hand with `pnpm publish-launcher`. Both refuse a launcher with a client built in, which never asks the client
// feed and must never reach players.
// Forge has no publisher here: its own publish would upload without the signature launchers require, so it is refused,
// also if Forge ever starts its commands differently.
if (process.argv.some((arg) => /electron-forge-publish\.js$/.test(arg) || arg === 'publish')) {
  throw new Error(
    'Launchers are staged by "pnpm stage-launcher" (CI) and published by "pnpm publish-launcher".',
  );
}

// Code signing with Azure Artifact Signing, only when REVIVE_SIGN is set
// (README "Code signing"). One hook signs for both the packager and Squirrel, and skips the client.
const windowsSign = prepareSigning({ description: 'ReviveFPS' });

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: 'ReviveFPS',
    executableName: 'ReviveFPS',
    icon: 'assets/icon',
    // resources/icon.ico is the tray icon.
    extraResource: [clientDir, 'assets/icon.ico'],
    windowsSign,
    win32metadata: {
      CompanyName: 'ReviveFPS',
      ProductName: 'ReviveFPS',
      FileDescription: 'Revive launcher for Titanfall 2',
    },
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({
      name: 'ReviveFPS',
      authors: 'ReviveFPS',
      description: 'Revive launcher for Titanfall 2',
      setupExe: 'ReviveFPS-Setup.exe',
      setupIcon: 'assets/icon.ico',
      // Shown while the installer runs, at its own size: for now the logo (packages/ui/assets/logo_main.png) on black,
      // 600x240, a still GIF with a grey palette.
      loadingGif: 'assets/loading.gif',
      noMsi: true,
      windowsSign,
    }),
  ],
  plugins: [
    new VitePlugin({
      build: [
        { entry: 'src/main.ts', config: 'vite.main.config.mts', target: 'main' },
        { entry: 'src/minimapcopy.ts', config: 'vite.main.config.mts', target: 'main' },
        { entry: 'src/preload.ts', config: 'vite.preload.config.mts', target: 'preload' },
      ],
      renderer: [{ name: 'main_window', config: 'vite.renderer.config.mts' }],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
