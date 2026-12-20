# Revive launcher

The Windows launcher players install. It:

- signs the player in to their Revive account first: a six-digit code sent by email, typed into the launcher; the
  same flow creates the account. The session token stays in the main process and is kept in
  `%APPDATA%\ReviveFPS\session.bin`, encrypted with Electron `safeStorage` (Windows DPAPI: only that Windows user can
  read it). When the api cannot be reached the session is kept; only the api rejecting it signs out. Settings has
  **Sign out** and **Sign out everywhere**;
- finds Titanfall 2: the EA app install from the registry (`HKLM\SOFTWARE\Respawn\Titanfall2`, `Install Dir`) and
  Steam copies from Steam's library folders (app 1237970), or a folder the player picks;
- installs and updates the Revive client (`R2ReviveLauncher.exe` in the game folder and the `R2Revive` profile folder:
  Northstar core mods, R2Revive mods and DLL, configs pointed at `https://gateway.revivefps.com`) from client releases,
  which come out apart from the launcher (see "Client releases"): it looks for a new one at start, every hour and when
  the game exits, downloads only the files that changed, and installs it by itself while the game is closed (Play
  installs a pending one first). The first install waits for the player's click;
- starts the game (`R2ReviveLauncher.exe -profile=R2Revive -novid -noallocconsole`, no console window) and follows it
  until it exits. Before each start it asks the api for a one-time launch code and gives it to the game in the
  `RV_LINK_CODE` environment variable, not on the command line, which R2Revive logs. The game sends it with its EA
  login, and the gateway links the EA account to the Revive account; Settings shows the linked EA account after the
  game exits;
- copies the player's EA loadouts and cosmetics to Revive, one way (`src/main/ealoadouts.ts`). Only the game can read
  them, so the client's `R2Revive.EA` mod writes them to a file in the EA profile while the player is in EA's lobby, and
  the launcher sends that file to the api once the game is closed. That happens by itself once per Revive account (the
  api remembers it); after that only with **Copy from EA** on the Play page, which asks first because it replaces every
  Revive loadout. The panel is hidden until an EA account is linked, and while the api does not offer this;
- links the game to itself (`src/main/gamelink.ts`): for each game start it opens a named pipe with a random name
  and gives the game the name and a random key (`RV_PIPE`, `RV_PIPE_KEY`, environment again). Once the game sends the
  key, the launcher sends it the friends and party state of the Party page after every change, and runs the few
  actions the game may ask for (invite, accept, decline, leave, chat) through the same api calls as the Party page.
  The game never gets the session token; friends are added and removed in the launcher only. The pipe closes when the
  game exits;
- shows the game's log (`<game>\R2Revive\logs\nslog*.txt`);
- stays in the system tray when its window is closed (the app icon; click or **Show** opens it, **Quit** quits);
  starting it again shows the running launcher;
- updates itself with Squirrel.Windows from Revive's feed (`https://launcher.revivefps.com/updates/win32/x64`): it
  checks at start and every hour, downloads in the background, and a banner on every screen asks for a restart to
  install (an update also installs at the next start).

## The R2Revive profile folder

The launcher writes `.revive-launcher.json` into the profile folder it manages, listing every file it installed.
Updates replace changed files and remove only files an older version installed; logs and anything else in the folder
stay. An `R2Revive` folder without that marker (for example a developer's own profile) is never changed: the player is
asked first, and it is renamed to `R2Revive.backup-<date>` with everything in it.

## Client releases

The Revive client has its own version (R2Revive `r2revive/client-version.txt`, e.g. `0.2.0`) and its own feed,
`https://launcher.revivefps.com/client/`:

| Key                              | What                                                                                    |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| `client/current.json`            | the release players should have: its manifest, signed (cached 60 seconds)               |
| `client/releases/<version>.json` | every release's signed manifest, for rolling back                                       |
| `client/files/<sha256>.gz`       | each file's content, gzipped, named by the SHA-256 of the unzipped bytes; never changed |

A manifest lists every file with its target, path, SHA-256 and size; its fingerprint is a hash over all of them. The
launcher trusts a manifest only when it is signed by a key in `src/main/clientkeys.ts`, and checks every downloaded
file's size and SHA-256 before installing it.

It keeps the last release that checked out (`%APPDATA%\ReviveFPS\client-current.json`), so a start without internet
still knows the client. The launcher's own updates are signed too, by another key (see "Launcher updates").

`pnpm release-client` publishes the staged client, and `pnpm release-client --rollback 0.2.0` makes an earlier release
current again. It refuses a build with uncommitted changes, a non-prod gateway, a version already released with other
files, and staged files that do not match the manifest. Only the Revive team can sign a release that launchers accept.

`--out <folder>` writes the feed into a folder instead (a dry run; serve it and point a test launcher's
`REVIVE_CLIENT_FEED` at it). A launcher built with a real client in `client/` (`pnpm stage-client`, then `pnpm start`
or `pnpm make`) installs that client and never asks the feed: the way to try a client before releasing it. Released
launchers carry a placeholder, and `stage-launcher` and `publish-launcher` refuse a launcher with a client built in.

## Developing

```
pnpm stage-client          # a client from ../../../revive-gameclient (its build), built into test launchers
pnpm stage-client --placeholder  # no client: the launcher uses the client feed (releases, CI)
pnpm start                 # run the launcher with hot reload (F12 opens DevTools)
pnpm test                  # unit tests (fake game folders in the temp folder; never the real install)
pnpm make                  # unsigned Squirrel installer in out\make\squirrel.windows\x64\ReviveFPS-Setup.exe
pnpm verify-build          # the client in the built package still matches its manifest (--signed: and signatures)
```

`stage-client` takes the Northstar version and SHA-256 from the client repository (`r2revive/northstar-release.txt`) and
caches the zip in the temp folder. `--environment local` points the client at the local compose
gateway for developer builds. The client version is `client-version.txt` as built into `Northstar.dll` (the game sends
it at login, and the gateway can refuse older clients with `ATLAS_REVIVE_MIN_CLIENT_VERSION`): stage-client refuses
a build made before the version file last changed.

The api address is fixed at build time, like the update feed, because the session token is sent there: every build
uses `https://api.revivefps.com`, and `REVIVE_API_URL=http://localhost:8081` points a build or `pnpm start` at the
local api.
Development and the installed launcher share `%APPDATA%\ReviveFPS`, so they share the session too.

Testing aids: `REVIVE_SMOKE_PAGE=play|logs|settings` opens that screen first; `REVIVE_SMOKE_SCREENSHOT=<file.png>`
saves a picture of the window after it loads and quits.

## Launcher updates

Every build checks the prod feed for updates (`REVIVE_UPDATE_FEED` overrides the URL; an empty value turns updates
off). Launcher releases carry no client (players' launchers download it, see "Client releases"), so a launcher is
released only when the launcher itself changes.

Beside Squirrel's `RELEASES`, the feed has `launcher.json`: a manifest naming the version, the commit and the
package's size, SHA-256 and SHA-1, in the same signed envelope as client releases. The launcher
(`src/main/launcherfeed.ts`) checks it against the keys in `src/main/launcherkeys.ts`, downloads the package and checks
it, then hands Squirrel a local folder (`%APPDATA%\ReviveFPS\launcher-update\`) holding only that package and a
`RELEASES` it wrote itself. Squirrel never reads the remote feed, so write access to the feed is not enough to ship a
launcher. The manifest names its kind, so a signed client release cannot pass as a launcher release.

A build is staged first (`pnpm stage-launcher`) and then checked, signed and published by hand
(`pnpm publish-launcher`); a push alone never ships a launcher. Squirrel only moves forward, so a rollback is the old
code under a higher version.

To try the whole flow in a folder, signed with a key file from `pnpm client-signing-key`:

```
pnpm stage-client --placeholder; pnpm make
node scripts/stage-launcher.mjs --out <folder>             # writes <folder>\staging\launcher\<version>\
$env:REVIVE_LAUNCHER_SIGNING_KEY = '<key.pem>'
pnpm publish-launcher --dry-run <folder>                   # writes <folder>\updates\win32\x64\
```

A launcher trusts that key only if it is in `launcherkeys.ts`.

## Release settings

The release scripts take the names of Revive's own services from the environment, or from
`%USERPROFILE%\.revive\release.env` (`NAME=value` lines; `REVIVE_RELEASE_CONFIG` names another file). None are in this
repository, and none are needed to build, run or test the launcher.

| Variable                                                             | What                                               |
| -------------------------------------------------------------------- | -------------------------------------------------- |
| `REVIVE_UPDATES_BUCKET`                                              | the bucket behind the feeds                        |
| `REVIVE_LAUNCHER_SIGNING_KMS_KEY`, `REVIVE_CLIENT_SIGNING_KMS_KEY`   | the keys that sign launcher and client releases    |
| `REVIVE_SIGN_ENDPOINT`, `REVIVE_SIGN_ACCOUNT`, `REVIVE_SIGN_PROFILE` | the Artifact Signing account for code signing      |
| `REVIVE_SIGN_PUBLISHER`                                              | the organization `verify-build --signed` must find |

`release-client` reads only the environment, never the file, so a test client is not published by accident.

## Code signing

Release builds are signed with Azure Artifact Signing. `REVIVE_SIGN` turns it on for `pnpm make`:

| `REVIVE_SIGN` | Build                                                                             |
| ------------- | --------------------------------------------------------------------------------- |
| unset         | unsigned                                                                          |
| `azure`       | signed                                                                            |
| `dry-run`     | every signing step runs, nothing is signed; `out\signing.log` lists what would be |

`scripts/sign-hook.mjs` signs each file the packager and Squirrel hand it: `ReviveFPS.exe` and Electron's DLLs, then
Squirrel's `squirrel.exe`, stub executable, `Update.exe` and the installer. Files that already carry a valid signature
(Microsoft's `d3dcompiler_47.dll`) keep it. The client under `resources\client` is never signed: the launcher checks
those files against the SHA-256s in `manifest.json`. `pnpm verify-build` confirms the built package's client still
matches, and with `--signed` that every program file has a valid signature, Revive's own from `REVIVE_SIGN_PUBLISHER`.

`electron-winstaller` is pinned to `@electron/windows-sign` 2.x in `pnpm-workspace.yaml`: the 1.x it asks for fails
on a checkout path with a space in it.

## Not done yet

- A game folder Windows does not let the player write to (the EA app normally grants it) only shows an error.
- Whether a Steam copy needs Steam running when started directly: to verify with the Steam install.
- Starting with Windows (into the tray): wanted, parked for later.
- A list of the account's sessions (each sign-in records the launcher version); "Sign out everywhere" covers it for
  now.
