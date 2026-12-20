import { Button, Panel, StatusDot, type Tone } from '@revive/ui';
import { useState, type ReactNode } from 'react';
import type { AccountState, GameMode, LauncherState, SocialView } from '../../shared/api';
import { clientLabel, clientUpdateLabel, hostOf, installLabel, shortVersion } from '../format';
import { InstallChoice } from '../InstallChoice';
import { LoadoutsPanel } from '../LoadoutsPanel';
import { revive } from '../revive';

interface Props {
  state: LauncherState;
  /** Whether the EA account is linked yet: until it is, Play in Revive mode offers to link it first. */
  account: AccountState;
  /** For the player counts under Play. */
  social: SocialView;
  onShowLogs: () => void;
  onShowSettings: () => void;
}

interface View {
  heading: string;
  body: ReactNode;
  action: ReactNode;
}

/** Where Play goes: Revive's servers, or EA's official servers (the EA profile with -vanilla and local stats). */
function ModeSwitch({ state }: { state: LauncherState }) {
  const locked = state.game.kind === 'starting' || state.game.kind === 'running' || !!state.busy;
  return (
    <div className={`mode-switch mode-switch--${state.mode}`} role="radiogroup" aria-label="Servers">
      {(['revive', 'ea'] as const).map((mode) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={state.mode === mode}
          className={`mode-switch__option${state.mode === mode ? ' mode-switch__option--on' : ''}`}
          disabled={locked}
          onClick={() => void revive.setMode(mode)}
        >
          {mode === 'revive' ? 'Revive servers' : 'EA servers'}
        </button>
      ))}
    </div>
  );
}

/**
 * Under Play: how many play where Play goes, following the switch. Revive: games open in Revive mode (the api's Players
 * Online, the same number Find Game shows in the game). EA: Titanfall 2 on Steam, the closest public figure, since EA
 * publishes none; it says Steam so nobody reads it as everyone on EA's servers. A dash, dimmed, until the api sends the
 * number (not signed in, offline, or an api without the Steam count).
 */
function PlayerCount({ mode, social }: { mode: GameMode; social: SocialView }) {
  const players = mode === 'revive' ? social.online : social.steam;
  const where = mode === 'revive' ? 'on Revive' : 'on Steam';
  const title =
    players === null
      ? 'Waiting for Revive’s servers to send the player count'
      : mode === 'revive'
        ? 'Players with Titanfall 2 open in Revive mode right now'
        : 'Titanfall 2 players on Steam right now. EA publishes no count, so players on the EA app are not included.';
  return (
    <p
      className={`player-count player-count--${mode}${players === null ? ' player-count--unknown' : ''}`}
      title={title}
    >
      <span className="player-count__dot" />
      <span className="player-count__number">{players === null ? '–' : COUNT.format(players)}</span>
      <span>playing {where}</span>
    </p>
  );
}

const COUNT = new Intl.NumberFormat('en-US');

export function PlayScreen({ state, account, social, onShowLogs, onShowSettings }: Props) {
  const [backupNote, setBackupNote] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  // "Play without linking": the game links the account itself and asks about the EA token, as before.
  const [skipLink, setSkipLink] = useState(false);
  const { install, client, game, busy, bundle, clientUpdate } = state;
  const installing = busy === 'installing';
  const gameActive = game.kind === 'starting' || game.kind === 'running';
  const working = clientUpdateLabel(clientUpdate);
  const signedIn = account.kind === 'signed-in';
  const eaLinked = signedIn && account.eaName !== null;
  // Only once the api has said there is no link: while loading or offline, the account may well be linked.
  const needsLink = signedIn && account.eaKnown && !eaLinked && !account.offline;

  const install_ = async (allowBackup: boolean) => {
    const outcome = await revive.installClient({ allowBackup });
    if (outcome.backupDir) setBackupNote(outcome.backupDir);
  };

  const linkEA = async () => {
    setLinking(true);
    setLinkError(null);
    const result = await revive.linkEA();
    setLinking(false);
    if (!result.ok) setLinkError(result.error);
  };

  const view = ((): View => {
    // More than one copy found (say the EA app's and Steam's) and none chosen yet: the player picks.
    if (!install && state.installs.length > 0) {
      return {
        heading: 'Choose Titanfall 2',
        body: 'Titanfall 2 is installed more than once on this PC. Pick the copy Revive should play with; you can change it later in Settings.',
        action: <InstallChoice installs={state.installs} selected={null} />,
      };
    }
    if (!install) {
      return {
        heading: 'Find Titanfall 2',
        body: 'Revive could not find Titanfall 2 from the EA app or Steam. Choose the folder it is installed in.',
        action: (
          <Button variant="primary" size="lg" onClick={() => void revive.browseForInstall()}>
            Choose folder…
          </Button>
        ),
      };
    }
    if (gameActive) {
      return {
        heading: game.kind === 'starting' ? 'Starting Titanfall 2…' : 'Titanfall 2 is running',
        body:
          game.kind === 'running' && game.external
            ? 'The game was already running when the launcher opened.'
            : 'Have a good match. The launcher keeps watching the game and shows its log under Logs.',
        action: (
          <Button variant="secondary" size="lg" onClick={onShowLogs}>
            View log
          </Button>
        ),
      };
    }
    // Downloading or installing a client release: the player only waits.
    if (installing && working && clientUpdate.phase !== 'checking') {
      return {
        heading:
          client.kind === 'not-installed' ? 'Installing the Revive client' : 'Updating the Revive client',
        body: working,
        action: (
          <Button variant="primary" size="lg" disabled>
            {clientUpdate.phase === 'downloading' && clientUpdate.total > 0
              ? `${Math.floor((clientUpdate.done / clientUpdate.total) * 100)}%`
              : 'Working…'}
          </Button>
        ),
      };
    }
    // The EA app's default folder under Program Files: Windows lets only administrators change files there.
    if (state.needsFolderAccess) {
      return {
        heading: 'Allow Revive to add its files',
        body: (
          <>
            Windows only lets administrators change files in your Titanfall 2 folder (
            <code>{install.dir}</code>). Click Allow access and choose Yes when Windows asks. Your Windows
            account then gets permission to change files there, so Revive can add its client and the game can
            save its logs. Your game files are not changed.
          </>
        ),
        action: (
          <Button
            variant="primary"
            size="lg"
            disabled={!!busy}
            onClick={() => void revive.allowFolderAccess()}
          >
            {busy === 'allowing' ? 'Waiting for Windows…' : installing ? 'Installing…' : 'Allow access'}
          </Button>
        ),
      };
    }
    switch (client.kind) {
      case 'no-bundle':
        return {
          heading:
            clientUpdate.phase === 'checking'
              ? 'Checking for the Revive client…'
              : 'Revive needs to download its client',
          body:
            clientUpdate.error ??
            'The launcher downloads the Revive client from Revive’s update server the first time it starts.',
          action: (
            <Button
              variant="primary"
              size="lg"
              disabled={clientUpdate.phase === 'checking'}
              onClick={() => void revive.checkClient()}
            >
              Try again
            </Button>
          ),
        };
      case 'not-installed':
        return {
          heading: 'Install the Revive client',
          body: 'Revive downloads its client and adds its own profile folder (R2Revive) and R2ReviveLauncher.exe to your Titanfall 2 folder. Your game files are not changed.',
          action: (
            <Button variant="primary" size="lg" disabled={installing} onClick={() => void install_(false)}>
              {installing ? 'Installing…' : 'Install'}
            </Button>
          ),
        };
      case 'foreign':
        return {
          heading: 'An R2Revive folder is already there',
          body: (
            <>
              Your Titanfall 2 folder already has an <code>R2Revive</code> folder that this launcher did not
              create. Revive will rename it to <code>R2Revive.backup-&lt;date&gt;</code>, keeping everything
              in it, and then install its own copy.
            </>
          ),
          action: (
            <Button variant="primary" size="lg" disabled={installing} onClick={() => void install_(true)}>
              {installing ? 'Installing…' : 'Back up and install'}
            </Button>
          ),
        };
      case 'outdated':
      case 'damaged':
        return {
          heading: client.kind === 'outdated' ? 'Update the Revive client' : 'Repair the Revive client',
          body:
            clientUpdate.error ??
            (client.kind === 'outdated'
              ? `Revive client ${bundle?.version ?? ''} is out. It installs by itself when the game is closed, or now.`
              : 'Some Revive client files are missing or changed. Repairing puts them back.'),
          action: (
            <Button variant="primary" size="lg" disabled={installing} onClick={() => void install_(false)}>
              {installing ? 'Working…' : client.kind === 'outdated' ? 'Update' : 'Repair'}
            </Button>
          ),
        };
      default:
        // Revive mode, first time: link the EA account here, so the game signs in at its first start without asking.
        if (needsLink && !skipLink && (!state.eaAvailable || state.mode === 'revive')) {
          return {
            heading: 'Link your EA account',
            body: (
              <>
                Revive checks that your EA account owns Titanfall 2. It reads the account signed in to the EA
                app, so the EA app has to be running and signed in. Each time the game starts, it sends your
                EA sign-in token to the Revive server for this check; the token is used only for that and is
                never stored.
              </>
            ),
            action: (
              <>
                {state.eaAvailable && <ModeSwitch state={state} />}
                <Button
                  variant="primary"
                  size="xl"
                  className="play-button"
                  disabled={linking}
                  onClick={() => void linkEA()}
                >
                  {linking ? 'Linking…' : 'Link EA account'}
                </Button>
                <button type="button" className="link" disabled={linking} onClick={() => setSkipLink(true)}>
                  Play without linking
                </button>
              </>
            ),
          };
        }
        return {
          heading: 'Ready to play',
          body:
            game.kind === 'exited' && game.code !== 0 && game.code !== null ? (
              <>
                Titanfall 2 closed with exit code {game.code}.{' '}
                <button type="button" className="link" onClick={onShowLogs}>
                  Open the log
                </button>{' '}
                if that was not you.
              </>
            ) : state.mode === 'ea' ? (
              'Plays on EA’s official servers, as the game normally does, and keeps your local stats. The EA app has to be running and signed in.'
            ) : eaLinked ? (
              `Plays as ${account.kind === 'signed-in' ? account.eaName : ''}. The EA app has to be running and signed in; each time the game starts, Revive checks that your EA account owns Titanfall 2.`
            ) : (
              'The EA app has to be running and signed in. The game asks once to send your EA token to the Revive gateway, which checks that you own Titanfall 2.'
            ),
          action: (
            <>
              {state.eaAvailable && <ModeSwitch state={state} />}
              <Button
                variant="primary"
                size="xl"
                className="play-button"
                onClick={() => void revive.launchGame()}
              >
                Play
              </Button>
              <PlayerCount mode={state.eaAvailable ? state.mode : 'revive'} social={social} />
            </>
          ),
        };
    }
  })();

  const clientTone: Tone =
    client.kind === 'current'
      ? 'ok'
      : client.kind === 'no-install' || client.kind === 'no-bundle'
        ? 'idle'
        : 'warn';
  const gameTone: Tone =
    game.kind === 'running'
      ? 'ok'
      : game.kind === 'starting'
        ? 'busy'
        : game.kind === 'error'
          ? 'error'
          : 'idle';

  return (
    <div className="play">
      <section className="hero">
        <p className="eyebrow">Titanfall 2 · Revive</p>
        <h1 className="hero__heading">{view.heading}</h1>
        <p className="hero__body">{view.body}</p>
        {linkError && needsLink && !skipLink && (
          <p className="notice notice--error" role="alert">
            {linkError}
          </p>
        )}
        {state.lastError && (
          <p className="notice notice--error" role="alert">
            {state.lastError}
          </p>
        )}
        {game.kind === 'error' && (
          <p className="notice notice--error" role="alert">
            {game.message}
          </p>
        )}
        {backupNote && (
          <p className="notice">
            Your old folder is now <code>{backupNote}</code>.
          </p>
        )}
        <div className="hero__action">{view.action}</div>
      </section>

      <div className="facts">
        <Panel title="Game">
          <div className="fact">
            <StatusDot tone={install ? 'ok' : 'warn'} />
            <span className="fact__value">{installLabel(install)}</span>
          </div>
          <p className="fact__detail" title={install?.dir}>
            {install?.dir ?? 'No folder chosen'}
          </p>
          <button type="button" className="link" onClick={onShowSettings}>
            Change
          </button>
        </Panel>
        <Panel title="Revive client">
          <div className="fact">
            <StatusDot tone={clientTone} />
            <span className="fact__value">{clientLabel(client)}</span>
          </div>
          <p className="fact__detail">
            {bundle ? `Version ${shortVersion(bundle.version)}` : 'Not downloaded yet'}
            {bundle?.source === 'bundle' ? ' · built into this launcher' : ''}
          </p>
          {bundle && (
            <p className="fact__detail">
              R2Revive {bundle.r2revive} · Northstar {bundle.northstar}
            </p>
          )}
          {working && !installing && <p className="fact__detail">{working}</p>}
        </Panel>
        <Panel title="Status">
          <div className="fact">
            <StatusDot tone={gameTone} />
            <span className="fact__value">
              {game.kind === 'running' ? 'In game' : game.kind === 'starting' ? 'Starting' : 'Not running'}
            </span>
          </div>
          <p className="fact__detail">Servers: {bundle ? hostOf(bundle.gateway) : 'unknown'}</p>
        </Panel>
        {signedIn && eaLinked && state.eaAvailable && account.loadoutsSyncedAt !== undefined && (
          <LoadoutsPanel syncedAt={account.loadoutsSyncedAt} gameOpen={gameActive} />
        )}
      </div>
    </div>
  );
}
