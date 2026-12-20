# Revive FPS launcher

The Windows launcher of [Revive FPS](https://revivefps.com), a fan-made service for Titanfall 2, built on
[Northstar](https://northstar.tf). It finds your copy of the game, installs the
[Revive FPS game client](https://github.com/ReviveFPS/revive-gameclient) and keeps it up to date, starts the game in EA
mode or Revive mode.

When playing on Revive FPS servers, you can use the custom party system built into the launcher. When playing on either
EA or Revive FPS servers, the advanced stats menu shows you a comprehensive breakdown of each game.

Revive FPS is not affiliated with or endorsed by Electronic Arts, Respawn Entertainment or the Northstar project.

## Download

[Download the installer](https://launcher.revivefps.com/updates/win32/x64/ReviveFPS-Setup.exe) (Windows). The link always
gives you the newest version, and the launcher keeps itself up to date after that.

## Requirements

An owned and installed copy of Titanfall 2.

## What is in here

| Path                   | What                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------- |
| `apps/launcher/`       | The launcher (Electron Forge, React). Its [README](apps/launcher/README.md) explains how it works |
| `packages/ui/`         | Revive FPS's theme and React components                                                           |
| `packages/stats-core/` | Reads the match log on your PC and counts the stats                                               |

Revive FPS's servers and online services are not part of this repository.

## Building

You need Windows, Node 22 (`.nvmrc`) and pnpm (`packageManager` in `package.json`).

```
pnpm install
pnpm check                                                    # lint, typecheck, tests, formatting
pnpm --filter @revive/launcher run stage-client --placeholder
pnpm --filter @revive/launcher run start                      # run the launcher
pnpm --filter @revive/launcher run make                       # build the (unsigned) installer
```

`pnpm install` only takes package versions published at least 14 days ago (`minimumReleaseAge` in
`pnpm-workspace.yaml`) and runs install scripts only for packages listed under `allowBuilds`.

The game's minimap pictures are not in this repository. The launcher copies them from your own Titanfall 2 files into its
data folder the first time it starts with the game installed, and the Stats page shows them behind the match map.

## License

The code is under the MIT License in [LICENSE](LICENSE). The license does not cover:

- the Revive FPS name and logo;
- Titanfall 2 itself, or anything copied from or based on it. These belong to Respawn Entertainment and Electronic Arts.

Notices for Northstar and the other open source work the client ships with are in
[THIRD-PARTY-NOTICES.txt](apps/launcher/licenses/THIRD-PARTY-NOTICES.txt).
