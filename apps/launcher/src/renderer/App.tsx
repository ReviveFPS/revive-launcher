import { Button, Logo } from '@revive/ui';
import { useEffect, useState } from 'react';
import type { AccountState, LauncherState, SocialView, UpdateStatus } from '../shared/api';
import { revive } from './revive';
import { LogsScreen } from './screens/LogsScreen';
import { PartyScreen } from './screens/PartyScreen';
import { PlayScreen } from './screens/PlayScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SignInScreen } from './screens/SignInScreen';
import { StatsScreen } from './screens/StatsScreen';

type Page = 'play' | 'party' | 'stats' | 'logs' | 'settings';
const PAGES: { id: Page; label: string }[] = [
  { id: 'play', label: 'Play' },
  { id: 'party', label: 'Party' },
  { id: 'stats', label: 'Stats' },
  { id: 'logs', label: 'Logs' },
  { id: 'settings', label: 'Settings' },
];

function initialPage(): Page {
  const hash = window.location.hash.replace('#', '');
  return PAGES.some((p) => p.id === hash) ? (hash as Page) : 'play';
}

/** The newest party invitation, on every screen: join or decline without opening the Party page. */
function InviteBanner({ social, onOpen }: { social: SocialView; onOpen: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const invite = social.state?.invites[0];
  if (!invite) return null;

  async function answer(kind: 'accept-invite' | 'decline-invite') {
    if (!invite) return;
    setBusy(true);
    setError(null);
    const result = await revive.socialAction({ kind, inviteId: invite.id });
    setBusy(false);
    if (!result.ok) setError(result.error ?? 'That did not work. Try again.');
    else if (kind === 'accept-invite') onOpen();
  }

  return (
    <div className="update-banner invite-banner" role="status">
      <span>
        {error ?? (
          <>
            <strong>{invite.from.name}</strong> invited you to their party.
          </>
        )}
      </span>
      <span className="invite-banner__actions">
        <Button variant="primary" disabled={busy} onClick={() => void answer('accept-invite')}>
          Join
        </Button>
        <Button variant="ghost" disabled={busy} onClick={() => void answer('decline-invite')}>
          Decline
        </Button>
      </span>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<LauncherState | null>(null);
  const [page, setPage] = useState<Page>(initialPage);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [account, setAccount] = useState<AccountState>({ kind: 'checking' });
  const [social, setSocial] = useState<SocialView>({
    connection: 'off',
    state: null,
    chat: [],
    queue: null,
    online: null,
    steam: null,
  });

  useEffect(() => {
    let alive = true;
    const unsubscribe = revive.onAccount((next) => alive && setAccount(next));
    void revive.getAccount().then((next) => alive && setAccount(next));
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const unsubscribe = revive.onState((next) => alive && setState(next));
    void revive.getState().then((next) => alive && setState(next));
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const unsubscribe = revive.onUpdateStatus((next) => alive && setUpdate(next));
    void revive.getUpdateStatus().then((next) => alive && setUpdate(next));
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const unsubscribe = revive.onSocial((next) => alive && setSocial(next));
    void revive.getSocial().then((next) => alive && setSocial(next));
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  // The main process opens a page, e.g. Party when an invitation notification is clicked.
  useEffect(
    () =>
      revive.onNavigate((next) => {
        if (PAGES.some((p) => p.id === next)) setPage(next as Page);
      }),
    [],
  );

  const signedIn = account.kind === 'signed-in';
  const playerName = social.state?.me.name ?? (signedIn ? account.eaName : null);
  // Things waiting for the player on the Party page.
  const waiting = (social.state?.invites.length ?? 0) + (social.state?.requests.incoming.length ?? 0);

  return (
    <div className={`shell${signedIn ? '' : ' shell--signin'}`}>
      <div className="ambient ambient--one" />
      <div className="ambient ambient--two" />
      <header className="titlebar">
        <Logo height={18} />
      </header>
      <div className="banners">
        {/* A downloaded update installs on the next start; the launcher stays in the tray, so ask for a restart. */}
        {update?.phase === 'ready' && (
          <div className="update-banner" role="status">
            <span>
              {update.releaseName ? `Launcher ${update.releaseName}` : 'A launcher update'} is ready to
              install.
            </span>
            <Button variant="primary" onClick={() => void revive.restartToUpdate()}>
              Restart to update
            </Button>
          </div>
        )}
        {signedIn && page !== 'party' && <InviteBanner social={social} onOpen={() => setPage('party')} />}
      </div>
      {/* A Revive account comes first; playing on Revive servers needs it. */}
      {!signedIn ? (
        <main className="content">
          {account.kind === 'checking' ? <div className="loading">Loading…</div> : <SignInScreen />}
        </main>
      ) : (
        <>
          <nav className="rail" aria-label="Main">
            <ul>
              {PAGES.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    className={`rail__item${page === p.id ? ' rail__item--active' : ''}`}
                    aria-current={page === p.id ? 'page' : undefined}
                    onClick={() => setPage(p.id)}
                  >
                    {p.label}
                    {p.id === 'party' && waiting > 0 && (
                      <span className="rail__badge" aria-label={`${waiting} waiting`}>
                        {waiting}
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
            <div className="rail__footer">
              {/* The EA ID is the name other players see (and search for). The email is only for signing in, so it
                  shows in Settings, not here. */}
              {playerName ? (
                <span className="rail__player">{playerName}</span>
              ) : (
                // Only once the api has said so: while loading or offline, "not linked" may be wrong.
                account.kind === 'signed-in' &&
                account.eaKnown && (
                  <button type="button" className="rail__unlinked" onClick={() => setPage('play')}>
                    <span className="rail__unlinked-title">EA account not linked</span>
                    <span>Link it on the Play page</span>
                  </button>
                )
              )}
              {account.kind === 'signed-in' && account.offline && (
                <span className="rail__offline">Offline</span>
              )}
              <span>Launcher {state?.appVersion ?? ''}</span>
            </div>
          </nav>
          <main className="content">
            {!state ? (
              <div className="loading">Loading…</div>
            ) : page === 'play' ? (
              <PlayScreen
                state={state}
                account={account}
                social={social}
                onShowLogs={() => setPage('logs')}
                onShowSettings={() => setPage('settings')}
              />
            ) : page === 'party' ? (
              <PartyScreen social={social} />
            ) : page === 'stats' ? (
              <StatsScreen state={state} />
            ) : page === 'logs' ? (
              <LogsScreen key={state.install?.dir ?? 'none'} state={state} />
            ) : (
              <SettingsScreen state={state} update={update} onUpdate={setUpdate} account={account} />
            )}
          </main>
        </>
      )}
    </div>
  );
}
