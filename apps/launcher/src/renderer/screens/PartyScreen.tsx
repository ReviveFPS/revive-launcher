import { Button, Panel } from '@revive/ui';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  CHAT_MAX_LENGTH,
  type ChatMessage,
  type Friend,
  type Presence,
  type PlayerRef,
  type PlayerSearch,
  type QueueState,
  type SocialAction,
  type SocialState,
  type SocialView,
} from '../../shared/api';
import { revive } from '../revive';

// Friends and parties. Everything shown comes from the api's state, pushed over the live connection; actions
// answer with the new state, so nothing here keeps its own copy. Few words: the layout and the empty states teach.

/** Runs an action; resolves with whether it worked. */
type Run = (key: string, action: SocialAction) => Promise<boolean>;

const PRESENCE_ORDER: Record<Presence['status'], number> = {
  on_server: 0,
  in_game: 1,
  online: 2,
  offline: 3,
};

function presenceText(presence: Presence): string {
  switch (presence.status) {
    case 'on_server':
      return presence.server ? `Playing on ${presence.server.name}` : 'Playing';
    case 'in_game':
      return 'In game';
    case 'online':
      return 'Online';
    case 'offline':
      return 'Offline';
  }
}

/** A muted color per name, so the same player always gets the same avatar. */
function hueOf(name: string): number {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return hash;
}

function Avatar({
  name,
  presence,
  pending,
  size,
}: {
  name: string;
  presence?: Presence;
  pending?: boolean;
  /** sm in the friends list, lg in party seats. */
  size?: 'sm' | 'lg';
}) {
  const classes = ['avatar', size && `avatar--${size}`, pending && 'avatar--pending']
    .filter(Boolean)
    .join(' ');
  return (
    <span
      className={classes}
      style={pending ? undefined : { background: `hsl(${hueOf(name)} 32% 26%)` }}
      aria-hidden="true"
    >
      {name.slice(0, 1).toUpperCase()}
      {presence && <span className={`avatar__presence avatar__presence--${presence.status}`} />}
    </span>
  );
}

/** One player in a list: avatar, name, a line under it, actions; `quiet` actions show on hover or keyboard focus. */
function Person({
  name,
  sub,
  presence,
  pending,
  me,
  tag,
  actions,
  quiet,
  size,
}: {
  name: string;
  sub?: ReactNode;
  presence?: Presence;
  pending?: boolean;
  me?: boolean;
  tag?: string;
  actions?: ReactNode;
  quiet?: ReactNode;
  size?: 'sm';
}) {
  return (
    <li className="person">
      <Avatar name={name} presence={presence} pending={pending} size={size} />
      <div className="person__text">
        <span className="person__line">
          <span className={`person__name${me ? ' person__name--me' : ''}`}>{name}</span>
          {tag && <span className="person__tag">{tag}</span>}
        </span>
        {sub && <span className="person__sub">{sub}</span>}
      </div>
      {quiet && <div className="person__quiet">{quiet}</div>}
      {actions && <div className="person__actions">{actions}</div>}
    </li>
  );
}

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="section">
      <h3 className="section__title">
        {title}
        {count !== undefined && <span className="section__count">{count}</span>}
      </h3>
      <ul className="people">{children}</ul>
    </section>
  );
}

function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <span className="empty__title">{title}</span>
      {children && <span className="empty__body">{children}</span>}
    </div>
  );
}

/** Runs one action at a time and keeps its error for the panel that started it. */
function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run: Run = async (key, action) => {
    setBusy(key);
    setError(null);
    const result = await revive.socialAction(action);
    setBusy(null);
    if (!result.ok) setError(result.error ?? 'That did not work. Try again.');
    return result.ok;
  };
  return { busy, error, run };
}

function Invitations({ state }: { state: SocialState }) {
  const { busy, error, run } = useAction();
  if (state.invites.length === 0) return null;
  return (
    <div className="invitations">
      <ul className="people">
        {state.invites.map((invite) => (
          <Person
            key={invite.id}
            name={invite.from.name}
            sub={`Invited you · party of ${invite.size}`}
            actions={
              <>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!!busy}
                  onClick={() =>
                    void run(`accept-${invite.id}`, { kind: 'accept-invite', inviteId: invite.id })
                  }
                >
                  Join
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() =>
                    void run(`decline-${invite.id}`, { kind: 'decline-invite', inviteId: invite.id })
                  }
                >
                  Decline
                </Button>
              </>
            }
          />
        ))}
      </ul>
      {error && <p className="inline-error">{error}</p>}
    </div>
  );
}

function timeOf(at: string): string {
  return new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Party chat: lines from everyone in the party (also shown in the game's lobby later), and a box to send one. */
function PartyChat({ chat, meId }: { chat: ChatMessage[]; meId: string }) {
  const [text, setText] = useState('');
  const { busy, error, run } = useAction();
  const lines = useRef<HTMLOListElement>(null);

  // Follow new lines.
  useEffect(() => {
    const list = lines.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [chat.length]);

  const send = async () => {
    const message = text.trim();
    if (!message || busy) return;
    if (await run('chat', { kind: 'chat', text: message })) setText('');
  };

  return (
    <div className="chat">
      {chat.length === 0 ? (
        <p className="chat__empty">Messages here reach everyone in the party.</p>
      ) : (
        <ol className="chat__lines" ref={lines} aria-live="polite">
          {chat.map((line) => (
            <li key={line.id} className="chat__line">
              <span className="chat__time">{timeOf(line.at)}</span>
              <span className={`chat__name${line.from.id === meId ? ' chat__name--me' : ''}`}>
                {line.from.name}
              </span>
              <span className="chat__text">{line.text}</span>
            </li>
          ))}
        </ol>
      )}
      <form
        className="chat__box"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <input
          className="chat__input"
          value={text}
          // Emoji take two characters here; the api counts them as one.
          maxLength={CHAT_MAX_LENGTH * 2}
          placeholder="Message your party"
          aria-label="Message your party"
          onChange={(event) => setText(event.target.value)}
        />
      </form>
      {error && <p className="inline-error">{error}</p>}
    </div>
  );
}

/** How you stand with a player: friends, a request you sent, one they sent you, or nothing yet. */
/** The stock map names (the game's own localisation), for the queue line. */
const MAP_NAMES: Record<string, string> = {
  mp_angel_city: 'Angel City',
  mp_black_water_canal: 'Black Water Canal',
  mp_colony02: 'Colony',
  mp_complex3: 'Complex',
  mp_crashsite3: 'Crash Site',
  mp_drydock: 'Drydock',
  mp_eden: 'Eden',
  mp_forwardbase_kodai: 'Forwardbase Kodai',
  mp_glitch: 'Glitch',
  mp_grave: 'Boomtown',
  mp_homestead: 'Homestead',
  mp_relic02: 'Relic',
  mp_rise: 'Rise',
  mp_thaw: 'Exoplanet',
  mp_wargames: 'War Games',
};

/** Why the last search ended without a match (the api's ticket reasons), in a few words. */
function endedText(reason: string): string {
  switch (reason) {
    case 'cancelled':
      return 'Search cancelled.';
    case 'party_changed':
      return 'The party changed, so the search stopped.';
    case 'no_server':
      return 'No server could start. Try again.';
    case 'no_show':
      return 'You did not join your match in time.';
    case 'no_mode':
      return 'Those modes are not on offer any more.';
    default:
      return 'The search ended.';
  }
}

function clock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The party's search: the leader starts it from Find Game in the game; it can be cancelled here too. */
function QueueStatus({ queue, leading }: { queue: QueueState; leading: boolean }) {
  const { busy, error, run } = useAction();
  const search = queue.search;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (search?.stage !== 'searching') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [search?.stage]);

  if (!search) {
    if (!queue.lastEnded) return null;
    return <p className="queue queue--ended">{endedText(queue.lastEnded.reason)}</p>;
  }
  const names = search.modes.map((id) => queue.offered.find((m) => m.id === id)?.name ?? id);
  const match = search.match;
  let text: string;
  if (search.stage === 'matched' && match) {
    const mode = queue.offered.find((m) => m.id === match.mode)?.name ?? match.mode;
    text = `Match found: ${mode} on ${MAP_NAMES[match.map] ?? match.map}. ${
      match.admitted ? 'In the match.' : 'Joining…'
    }`;
  } else if (search.stage === 'starting') {
    text = `Starting a server for ${match ? (queue.offered.find((m) => m.id === match.mode)?.name ?? match.mode) : names.join(', ')}…`;
  } else {
    text = `Searching: ${names.join(', ')} · ${clock(now - Date.parse(search.since))}`;
  }
  return (
    <div className="queue">
      <span className="queue__text">{text}</span>
      {leading && search.stage !== 'matched' && (
        <Button
          size="sm"
          variant="ghost"
          disabled={!!busy}
          onClick={() => void run('cancel-search', { kind: 'queue-cancel' })}
        >
          Cancel search
        </Button>
      )}
      {error && <p className="inline-error">{error}</p>}
    </div>
  );
}

function relationOf(state: SocialState, playerId: string): 'friend' | 'outgoing' | 'incoming' | 'none' {
  if (state.friends.some((f) => f.id === playerId)) return 'friend';
  if (state.requests.outgoing.some((r) => r.id === playerId)) return 'outgoing';
  if (state.requests.incoming.some((r) => r.id === playerId)) return 'incoming';
  return 'none';
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path d="M8 2v12M2 8h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** A party member's seat: big avatar, name, what they are doing; `menu` holds the leader's actions for them. */
function MemberSeat({
  name,
  presence,
  me,
  leader,
  actions,
  menu,
}: {
  name: string;
  /** Missing for your own seat outside a party (the api reports no presence for you then). */
  presence?: Presence;
  me?: boolean;
  leader?: boolean;
  actions?: ReactNode;
  menu?: ReactNode;
}) {
  const sub = presence ? presenceText(presence) : 'You';
  return (
    <li className="seat">
      <Avatar name={name} presence={presence} size="lg" />
      <span className="seat__text">
        <span className={`seat__name${me ? ' seat__name--me' : ''}`} title={name}>
          {name}
        </span>
        {/* Server names are long and seats narrow: the whole line shows on hover. */}
        <span className="seat__sub" title={sub}>
          {sub}
        </span>
      </span>
      {leader && <span className="seat__tag">Leader</span>}
      {actions && <span className="seat__actions">{actions}</span>}
      {menu && <span className="seat__menu">{menu}</span>}
    </li>
  );
}

/** A seat held for an invited player until they answer or the invitation runs out. */
function InvitedSeat({ name, withdraw }: { name: string; withdraw?: ReactNode }) {
  return (
    <li className="seat seat--invited">
      <Avatar name={name} pending size="lg" />
      <span className="seat__text">
        <span className="seat__name">{name}</span>
        <span className="seat__sub">Invited · waiting</span>
      </span>
      {withdraw && <span className="seat__menu">{withdraw}</span>}
    </li>
  );
}

/** An empty seat: it fills from the friends list, so a click takes you there. */
function OpenSeat({ onClick }: { onClick: () => void }) {
  return (
    <li className="seat-slot">
      <button type="button" className="seat seat--open" onClick={onClick}>
        <span className="seat__plus">
          <PlusIcon />
        </span>
        <span className="seat__text">
          <span className="seat__name">Open seat</span>
          <span className="seat__sub">Invite from Friends</span>
        </span>
      </button>
    </li>
  );
}

/**
 * The party as a lobby: one seat per place (members, then invitations, then open seats), party chat under it.
 * Outside a party you sit alone with the rest of the seats open; the first invitation starts a party.
 */
function PartyPanel({
  state,
  chat,
  queue,
  onOpenSeat,
}: {
  state: SocialState;
  chat: ChatMessage[];
  queue: QueueState | null;
  onOpenSeat: () => void;
}) {
  const { busy, error, run } = useAction();
  const party = state.party;
  const meId = state.me.id;
  const leading = party?.leaderId === meId;
  const queueOn = !!queue && queue.offered.length > 0;
  const leader = party?.members.find((m) => m.id === party.leaderId);
  const taken = party ? party.members.length + party.invited.length : 1;
  const open = Math.max(0, state.limits.partySize - taken);
  // The leader takes the first seat, as in the game's lobby.
  const members = party
    ? [...party.members].sort((a, b) => Number(b.id === party.leaderId) - Number(a.id === party.leaderId))
    : [];

  // Party members you are not friends with yet (the game's party row opens this page for it).
  const friendAction = (playerId: string) => {
    const rel = relationOf(state, playerId);
    if (rel === 'friend') return null;
    if (rel === 'outgoing') return <span className="person__state">Request sent</span>;
    return (
      <Button
        size="sm"
        variant={rel === 'incoming' ? 'primary' : 'secondary'}
        disabled={!!busy}
        onClick={() => void run(`add-${playerId}`, { kind: 'add-friend', playerId })}
      >
        {rel === 'incoming' ? 'Accept friend' : 'Add friend'}
      </Button>
    );
  };

  return (
    <Panel
      className="party"
      title={
        <>
          Party
          {leader && <span className="party__room"> | #{leader.name}</span>}
        </>
      }
      actions={
        party ? (
          <span className="party__size">
            {taken} / {state.limits.partySize}
          </span>
        ) : (
          <span className="party__solo">Not in a party</span>
        )
      }
    >
      {queue && <QueueStatus queue={queue} leading={!party || leading} />}
      <ul className="seats">
        {party ? (
          members.map((member) => (
            <MemberSeat
              key={member.id}
              name={member.name}
              presence={member.presence}
              me={member.id === meId}
              leader={member.id === party.leaderId}
              actions={member.id !== meId && friendAction(member.id)}
              menu={
                leading &&
                member.id !== meId && (
                  <MoreMenu
                    label={`More for ${member.name}`}
                    disabled={!!busy}
                    items={[
                      {
                        label: 'Make leader',
                        onSelect: () =>
                          void run(`lead-${member.id}`, { kind: 'make-leader', playerId: member.id }),
                      },
                      {
                        label: 'Remove from party',
                        danger: true,
                        onSelect: () =>
                          void run(`kick-${member.id}`, { kind: 'remove-member', playerId: member.id }),
                      },
                    ]}
                  />
                )
              }
            />
          ))
        ) : (
          <MemberSeat name={state.me.name ?? ''} me />
        )}
        {party?.invited.map((invite) => (
          <InvitedSeat
            key={invite.id}
            name={invite.player.name}
            withdraw={
              (leading || invite.from.id === meId) && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() =>
                    void run(`cancel-${invite.id}`, { kind: 'cancel-invite', inviteId: invite.id })
                  }
                >
                  Withdraw
                </Button>
              )
            }
          />
        ))}
        {Array.from({ length: open }, (_, i) => (
          <OpenSeat key={`open-${i}`} onClick={onOpenSeat} />
        ))}
      </ul>
      {party && (
        <>
          <PartyChat chat={chat} meId={meId} />
          <div className="party__footer">
            <span className="party__hint">
              {queueOn
                ? 'The leader finds a match for the whole party with Find Game in the game.'
                : 'Join the same server in the game’s browser to play together.'}
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={!!busy}
              onClick={() => void run('leave', { kind: 'leave-party' })}
            >
              Leave party
            </Button>
          </div>
        </>
      )}
      {error && <p className="inline-error">{error}</p>}
    </Panel>
  );
}

function SearchIcon() {
  return (
    <svg className="search__icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
      <circle cx="7" cy="7" r="5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

/** `flash` is on for a moment after a click on an open seat, to show where seats fill from. */
function Search({
  state,
  inputRef,
  flash,
}: {
  state: SocialState;
  inputRef: RefObject<HTMLInputElement | null>;
  flash: boolean;
}) {
  const [name, setName] = useState('');
  /** The last answer and the text it answered: shown only while the box still holds that text. */
  const [found, setFound] = useState<{ query: string; result: PlayerSearch } | null>(null);
  const { busy, error, run } = useAction();
  const query = name.trim();
  const result = found?.query === query ? found.result : null;
  const active = query.length >= 3;

  // Search as the player types, once the text is long enough; the latest answer wins.
  useEffect(() => {
    if (query.length < 3) return;
    let alive = true;
    const timer = setTimeout(() => {
      void revive.searchPlayers(query).then((next) => {
        if (alive) setFound({ query, result: next });
      });
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query]);

  // Relations change as requests are sent; read them from the live state, not the search answer.
  const relation = (player: PlayerRef) => {
    if (state.friends.some((f) => f.id === player.id)) return 'friend';
    if (state.requests.outgoing.some((r) => r.id === player.id)) return 'outgoing';
    if (state.requests.incoming.some((r) => r.id === player.id)) return 'incoming';
    return 'none';
  };

  return (
    <div className="search">
      <div className={`search__box${flash ? ' search__box--flash' : ''}`}>
        <SearchIcon />
        <input
          ref={inputRef}
          className="search__input"
          value={name}
          maxLength={32}
          placeholder="Add a friend by EA ID"
          aria-label="Add a friend by EA ID"
          spellCheck={false}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && setName('')}
        />
        {name && (
          <button type="button" className="search__clear" aria-label="Clear" onClick={() => setName('')}>
            ×
          </button>
        )}
      </div>
      {active && (
        <div className="search__results">
          {!result ? (
            <span className="search__status">Searching…</span>
          ) : !result.ok ? (
            <span className="inline-error">{result.error}</span>
          ) : result.players?.length === 0 ? (
            <Empty title="No player found">Friends show up here once they&apos;ve played Revive.</Empty>
          ) : (
            <ul className="people">
              {result.players?.map((player) => {
                const rel = relation(player);
                return (
                  <Person
                    key={player.id}
                    name={player.name}
                    size="sm"
                    actions={
                      rel === 'friend' ? (
                        <span className="person__state">Friends</span>
                      ) : rel === 'outgoing' ? (
                        <span className="person__state">Sent</span>
                      ) : (
                        <Button
                          size="sm"
                          variant={rel === 'incoming' ? 'primary' : 'secondary'}
                          disabled={!!busy}
                          onClick={() =>
                            void run(`add-${player.id}`, { kind: 'add-friend', playerId: player.id })
                          }
                        >
                          {rel === 'incoming' ? 'Accept' : 'Add'}
                        </Button>
                      )
                    }
                  />
                );
              })}
            </ul>
          )}
          {error && <p className="inline-error">{error}</p>}
        </div>
      )}
    </div>
  );
}

interface MenuItem {
  label: string;
  danger?: boolean;
  onSelect: () => void;
}

/** A "more" button whose menu holds rare or lasting actions, kept away from the everyday buttons. */
function MoreMenu({ label, items, disabled }: { label: string; items: MenuItem[]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // Close on a click elsewhere or Escape.
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => event.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className={`menu${open ? ' menu--open' : ''}`} ref={root}>
      <button
        type="button"
        className="menu__button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        ⋯
      </button>
      {open && (
        <div className="menu__list" role="menu">
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              role="menuitem"
              className={`menu__item${item.danger ? ' menu__item--danger' : ''}`}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Asks before unfriending: it lasts, and undoing it takes a new request the other player must accept. */
function ConfirmRemoveFriend({
  friend,
  busy,
  run,
  onClose,
}: {
  friend: Friend;
  busy: string | null;
  run: Run;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const remove = async () => {
    if (await run(`unfriend-${friend.id}`, { kind: 'remove-friend', playerId: friend.id })) onClose();
  };

  return (
    <dialog
      ref={dialog}
      className="confirm"
      onCancel={onClose}
      // A click on the backdrop lands on the dialog itself.
      onClick={(event) => event.target === dialog.current && onClose()}
    >
      <h2 className="confirm__title">Remove {friend.name} from your friends?</h2>
      <p className="confirm__body">
        You won&apos;t see each other online or be able to send party invites. To be friends again, one of you
        has to send a new request and the other has to accept it.
      </p>
      <div className="confirm__actions">
        <Button size="sm" variant="ghost" autoFocus onClick={onClose}>
          Cancel
        </Button>
        <Button size="sm" variant="danger" disabled={!!busy} onClick={() => void remove()}>
          Remove friend
        </Button>
      </div>
    </dialog>
  );
}

/** Points at the party: left beside it, up when the party sits above the friends (narrow windows). */
function InviteArrow() {
  return (
    <svg className="invite-button__arrow" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
      <path
        d="M10 6H2M5 3L2 6l3 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A friend who is not in your party yet (the ones who are sit in its seats instead). */
function FriendRow({
  friend,
  state,
  busy,
  run,
}: {
  friend: Friend;
  state: SocialState;
  busy: string | null;
  run: Run;
}) {
  const [confirming, setConfirming] = useState<'remove' | 'invite' | null>(null);
  const party = state.party;
  const full = !!party && party.members.length + party.invited.length >= state.limits.partySize;
  const elsewhere = !!friend.inOtherParty;
  const offline = friend.presence.status === 'offline';
  const invite = () => {
    setConfirming(null);
    void run(`invite-${friend.id}`, { kind: 'invite', playerId: friend.id });
  };
  const inviteButton = (
    <Button
      size="sm"
      className="invite-button"
      disabled={!!busy || full}
      title={full ? 'Your party is full' : undefined}
      aria-label={`Invite ${friend.name} to your party`}
      onClick={() => (elsewhere ? setConfirming('invite') : invite())}
    >
      <InviteArrow />
      Invite
    </Button>
  );
  const menu = (
    <MoreMenu
      label={`More for ${friend.name}`}
      items={[{ label: 'Remove friend', danger: true, onSelect: () => setConfirming('remove') }]}
    />
  );

  // Accepting moves them out of their party, so ask first; never refuse.
  if (confirming === 'invite') {
    return (
      <Person
        name={friend.name}
        size="sm"
        presence={friend.presence}
        tag="In a party"
        sub={`${friend.name} is already in a party. Are you sure you want to invite them to join yours?`}
        actions={
          <>
            <Button size="sm" variant="primary" disabled={!!busy || full} onClick={invite}>
              Invite
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
              Cancel
            </Button>
          </>
        }
      />
    );
  }
  // Inviting an offline friend rarely helps (the invitation runs out in minutes), so that button waits for hover.
  return (
    <Person
      name={friend.name}
      size="sm"
      presence={friend.presence}
      tag={elsewhere ? 'In a party' : undefined}
      sub={presenceText(friend.presence)}
      quiet={
        offline ? (
          <>
            {inviteButton}
            {menu}
          </>
        ) : (
          menu
        )
      }
      actions={
        <>
          {confirming === 'remove' && (
            <ConfirmRemoveFriend friend={friend} busy={busy} run={run} onClose={() => setConfirming(null)} />
          )}
          {!offline && inviteButton}
        </>
      }
    />
  );
}

/**
 * The friends you can pick from: a flat list beside the party, not a second card like it. A friend sits in one
 * place only, so those in your party or invited to it leave this list for the party's seats.
 */
function FriendsPanel({
  state,
  searchRef,
  flash,
}: {
  state: SocialState;
  searchRef: RefObject<HTMLInputElement | null>;
  flash: boolean;
}) {
  const { busy, error, run } = useAction();
  const sorted = [...state.friends].sort(
    (a, b) => PRESENCE_ORDER[a.presence.status] - PRESENCE_ORDER[b.presence.status],
  );
  const listed = sorted.filter((f) => !f.inParty && !f.invited);
  const seated = sorted.length - listed.length;
  const online = listed.filter((f) => f.presence.status !== 'offline');
  const offline = listed.filter((f) => f.presence.status === 'offline');
  const { incoming, outgoing } = state.requests;
  const nobody = state.friends.length === 0 && incoming.length === 0 && outgoing.length === 0;

  return (
    <Panel
      className="friends"
      title="Friends"
      actions={online.length > 0 && <span className="friends__count">{online.length} online</span>}
    >
      <Search state={state} inputRef={searchRef} flash={flash} />
      {incoming.length > 0 && (
        <Section title="Requests" count={incoming.length}>
          {incoming.map((request) => (
            <Person
              key={request.id}
              name={request.name}
              size="sm"
              sub="Wants to be friends"
              actions={
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!!busy}
                    onClick={() =>
                      void run(`add-${request.id}`, { kind: 'add-friend', playerId: request.id })
                    }
                  >
                    Accept
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!!busy}
                    onClick={() =>
                      void run(`decline-${request.id}`, { kind: 'remove-friend', playerId: request.id })
                    }
                  >
                    Decline
                  </Button>
                </>
              }
            />
          ))}
        </Section>
      )}
      {online.length > 0 && (
        <Section title="Online" count={online.length}>
          {online.map((friend) => (
            <FriendRow key={friend.id} friend={friend} state={state} busy={busy} run={run} />
          ))}
        </Section>
      )}
      {offline.length > 0 && (
        <Section title="Offline" count={offline.length}>
          {offline.map((friend) => (
            <FriendRow key={friend.id} friend={friend} state={state} busy={busy} run={run} />
          ))}
        </Section>
      )}
      {outgoing.length > 0 && (
        <Section title="Sent" count={outgoing.length}>
          {outgoing.map((request) => (
            <Person
              key={request.id}
              name={request.name}
              size="sm"
              pending
              sub="Request sent"
              quiet={
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!busy}
                  onClick={() =>
                    void run(`withdraw-${request.id}`, { kind: 'remove-friend', playerId: request.id })
                  }
                >
                  Withdraw
                </Button>
              }
            />
          ))}
        </Section>
      )}
      {seated > 0 && (
        <p className="friends__seated">
          {seated === 1 ? '1 friend is' : `${seated} friends are`} in your party.
        </p>
      )}
      {nobody && <Empty title="No friends yet">Search for Revive players by EA ID.</Empty>}
      {error && <p className="inline-error">{error}</p>}
    </Panel>
  );
}

export function PartyScreen({ social }: { social: SocialView }) {
  const { state, connection } = social;
  const searchRef = useRef<HTMLInputElement>(null);
  const [flash, setFlash] = useState(false);
  const flashTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  // An open seat sends you to the friends list (below the party in narrow windows): bring it into view and type.
  const openSeat = () => {
    searchRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    searchRef.current?.focus({ preventScroll: true });
    setFlash(true);
    clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(false), 900);
  };
  if (!state) {
    return (
      <div className="loading">
        {connection === 'reconnecting' ? 'Cannot reach Revive. Trying again…' : 'Connecting to Revive…'}
      </div>
    );
  }
  if (!state.me.name) {
    return (
      <div className="party-screen">
        <Panel title="Party">
          <Empty title="Link your EA account to start">
            Link your EA account on the Play page. Friends find you by your EA ID.
          </Empty>
        </Panel>
      </div>
    );
  }
  return (
    <div className="party-screen">
      {connection !== 'live' && <p className="reconnecting">Reconnecting…</p>}
      <div className="party-grid">
        <div className="party-grid__column">
          <Invitations state={state} />
          <PartyPanel state={state} chat={social.chat} queue={social.queue} onOpenSeat={openSeat} />
        </div>
        <div className="party-grid__column">
          <FriendsPanel state={state} searchRef={searchRef} flash={flash} />
        </div>
      </div>
    </div>
  );
}
