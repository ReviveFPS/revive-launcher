import { Button, Panel, StatusDot } from '@revive/ui';
import { useEffect, useRef, useState } from 'react';
import type { LoadoutSyncView } from '../shared/api';
import { revive } from './revive';

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

/**
 * The player's EA loadouts in Revive: copied by the launcher once, then only with this button. Only the game can read
 * them, in EA's lobby, so the panel says which EA game they come from, or that one is needed first.
 */
export function LoadoutsPanel({ syncedAt, gameOpen }: { syncedAt: string | null; gameOpen: boolean }) {
  const [view, setView] = useState<LoadoutSyncView | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);

  useEffect(() => {
    const stop = revive.onLoadouts(setView);
    void revive.getLoadouts().then(setView);
    return stop;
  }, []);

  if (!view) return null;
  const { capturedAt, syncing } = view;

  const sync = async () => {
    setConfirming(false);
    setResult(null);
    setResult(await revive.syncLoadouts());
  };

  return (
    <Panel title="EA loadouts">
      <div className="fact">
        <StatusDot tone={syncing ? 'busy' : syncedAt ? 'ok' : 'idle'} />
        <span className="fact__value">
          {syncing ? 'Copying…' : syncedAt ? `Copied ${DATE.format(new Date(syncedAt))}` : 'Not copied yet'}
        </span>
      </div>
      {result && !result.ok ? (
        <p className="fact__detail fact__detail--wrap loadouts__error" role="alert">
          {result.error}
        </p>
      ) : (
        <p className="fact__detail fact__detail--wrap">
          {capturedAt === null
            ? 'To bring your EA loadouts to Revive, start the game once on EA servers and wait a few seconds in the multiplayer lobby.'
            : syncedAt
              ? `To copy newer ones, play on EA servers first. Last EA game: ${DATE_TIME.format(capturedAt)}.`
              : gameOpen
                ? 'Revive copies them when you close the game.'
                : `From your last EA game, ${DATE_TIME.format(capturedAt)}.`}
        </p>
      )}
      {capturedAt !== null && (
        <button
          type="button"
          className="link"
          disabled={syncing || gameOpen}
          title={gameOpen ? 'Close Titanfall 2 first' : undefined}
          onClick={() => setConfirming(true)}
        >
          Copy from EA
        </button>
      )}
      {confirming && (
        <ConfirmCopy
          capturedAt={capturedAt}
          onCopy={() => void sync()}
          onClose={() => setConfirming(false)}
        />
      )}
    </Panel>
  );
}

/** Asks first: it replaces loadouts the player may have edited in Revive. */
function ConfirmCopy({
  capturedAt,
  onCopy,
  onClose,
}: {
  capturedAt: number | null;
  onCopy: () => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className="confirm"
      onCancel={onClose}
      // A click on the backdrop lands on the dialog itself.
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <h2 className="confirm__title">Override your Revive loadouts?</h2>
      <p className="confirm__body">
        All your pilot and titan loadouts in Revive, Pilot Hunter ones too, and your faction, calling card and
        callsign icon are replaced with the ones from your last EA game
        {capturedAt !== null && ` (${DATE_TIME.format(capturedAt)})`}. Changes you made in Revive are lost.
        You can edit them again afterwards.
      </p>
      <div className="confirm__actions">
        <Button size="sm" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="danger" onClick={onCopy}>
          Override
        </Button>
      </div>
    </dialog>
  );
}
