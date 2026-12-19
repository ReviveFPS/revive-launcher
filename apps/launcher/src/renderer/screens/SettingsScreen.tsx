import { Button, Panel } from '@revive/ui';
import { useState } from 'react';
import notices from '../../../licenses/THIRD-PARTY-NOTICES.txt?raw';
import type { AccountState, LauncherState, UpdateStatus } from '../../shared/api';
import { clientLabel, clientUpdateLabel, hostOf, shortVersion } from '../format';
import { InstallChoice } from '../InstallChoice';
import { revive } from '../revive';

function updateText(status: UpdateStatus | null): string {
  if (!status) return '';
  switch (status.phase) {
    case 'unavailable':
      return status.message;
    case 'idle':
      return 'Updates are checked at start and every hour.';
    case 'checking':
      return 'Checking for updates…';
    case 'downloading':
      return 'Downloading an update…';
    case 'up-to-date':
      return 'You have the latest launcher.';
    case 'ready':
      return `Version ${status.releaseName || 'update'} is ready. Restart the launcher to install it.`;
    case 'error':
      return status.error;
  }
}

function AccountPanel({ account }: { account: AccountState }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (account.kind !== 'signed-in') return null;

  async function signOut(everywhere: boolean) {
    setBusy(true);
    setError(null);
    const result = await revive.signOut({ everywhere });
    setBusy(false);
    if (!result.ok) setError(result.error ?? 'Signing out failed. Try again.');
  }

  return (
    <Panel
      title="Revive account"
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={() => void signOut(true)}>
            Sign out everywhere
          </Button>
          <Button disabled={busy} onClick={() => void signOut(false)}>
            Sign out
          </Button>
        </>
      }
    >
      <dl className="pairs">
        <dt>Email</dt>
        <dd>{account.email}</dd>
        <dt>EA account</dt>
        <dd>{account.eaName ?? <span className="muted">Not linked yet: link it on the Play page</span>}</dd>
      </dl>
      {account.offline && (
        <p className="notice">
          Revive could not be reached, so your sign-in was not checked. It is kept for now.
        </p>
      )}
      {error && <p className="notice notice--error">{error}</p>}
    </Panel>
  );
}

// Northstar's MIT License asks for its notice in every copy; the launcher shows it here, with the licenses of the
// packages bundled into the launcher (scripts/launcher-notices.mjs writes the file). The client carries its own copy.
function CreditsPanel() {
  const [open, setOpen] = useState(false);
  return (
    <Panel
      title="Credits and licenses"
      actions={
        <Button variant="ghost" onClick={() => setOpen(!open)}>
          {open ? 'Hide licenses' : 'Show licenses'}
        </Button>
      }
    >
      <p>
        Revive's game client is built on <strong>Northstar</strong>, the open-source Titanfall 2 modding
        framework by the R2Northstar team and its contributors, used under the MIT License. Thank you to
        everyone who built it.
      </p>
      <p className="muted">github.com/R2Northstar</p>
      {open && (
        <pre
          style={{
            maxHeight: 320,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            fontSize: 12,
            userSelect: 'text',
            margin: '12px 0 0',
          }}
        >
          {notices}
        </pre>
      )}
    </Panel>
  );
}

export function SettingsScreen({
  state,
  update,
  onUpdate,
  account,
}: {
  state: LauncherState;
  update: UpdateStatus | null;
  onUpdate: (status: UpdateStatus) => void;
  account: AccountState;
}) {
  const { install, installs, client, bundle, busy, clientUpdate } = state;

  const canReinstall =
    !!install && !!bundle && client.kind !== 'foreign' && client.kind !== 'no-bundle' && !busy;
  const working = clientUpdateLabel(clientUpdate);

  return (
    <div className="settings">
      <AccountPanel account={account} />
      <Panel
        title="Titanfall 2"
        actions={
          <Button variant="ghost" onClick={() => void revive.refresh()}>
            Scan again
          </Button>
        }
      >
        {installs.length === 0 && <p className="muted">No install found from the EA app or Steam.</p>}
        <InstallChoice installs={installs} selected={install} />
        {state.lastError && <p className="notice notice--error">{state.lastError}</p>}
      </Panel>

      <Panel
        title="Revive client"
        actions={
          <>
            {bundle?.source !== 'bundle' && (
              <Button
                variant="ghost"
                disabled={!!busy || clientUpdate.phase === 'checking'}
                onClick={() => void revive.checkClient()}
              >
                Check for updates
              </Button>
            )}
            <Button
              disabled={!canReinstall}
              onClick={() => void revive.installClient({ allowBackup: false })}
            >
              {busy === 'installing' ? 'Working…' : 'Reinstall'}
            </Button>
          </>
        }
      >
        <dl className="pairs">
          <dt>Status</dt>
          <dd>{working ?? clientLabel(client)}</dd>
          <dt>Latest</dt>
          <dd>
            {bundle
              ? `${shortVersion(bundle.version)}${bundle.source === 'bundle' ? ' (built into this launcher)' : ''}`
              : '–'}
          </dd>
          <dt>Contains</dt>
          <dd>{bundle ? `R2Revive ${bundle.r2revive}, Northstar ${bundle.northstar}` : '–'}</dd>
          <dt>Fingerprint</dt>
          <dd>{bundle ? bundle.fingerprint : '–'}</dd>
          <dt>Servers</dt>
          <dd>{bundle ? hostOf(bundle.gateway) : '–'}</dd>
          {bundle?.source === 'feed' && (
            <>
              <dt>Last checked</dt>
              <dd>
                {clientUpdate.checkedAt ? new Date(clientUpdate.checkedAt).toLocaleString() : 'Not yet'}
              </dd>
            </>
          )}
        </dl>
        {clientUpdate.error && <p className="notice notice--error">{clientUpdate.error}</p>}
      </Panel>

      <Panel
        title="Launcher updates"
        actions={
          update?.phase === 'ready' ? (
            <Button variant="primary" onClick={() => void revive.restartToUpdate()}>
              Restart to update
            </Button>
          ) : (
            <Button
              disabled={
                !update ||
                update.phase === 'unavailable' ||
                update.phase === 'checking' ||
                update.phase === 'downloading'
              }
              onClick={() => void revive.checkForUpdates().then(onUpdate)}
            >
              Check now
            </Button>
          )
        }
      >
        <dl className="pairs">
          <dt>Version</dt>
          <dd>{state.appVersion}</dd>
          <dt>Updates</dt>
          <dd>{updateText(update)}</dd>
        </dl>
      </Panel>

      <CreditsPanel />

      <p className="disclaimer">
        Revive is a fan-made service for Titanfall 2, built on Northstar. It is not affiliated with or
        endorsed by Electronic Arts, Respawn Entertainment or the Northstar project.
      </p>
    </div>
  );
}
