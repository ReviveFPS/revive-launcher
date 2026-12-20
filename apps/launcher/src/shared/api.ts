// Types shared by the main process, the preload bridge and the renderer.
import type { MatchReport, MatchSummary } from '@revive/stats-core';

export type InstallSource = 'ea' | 'steam' | 'manual';

export interface GameInstall {
  /** Titanfall 2 folder (contains Titanfall2.exe). */
  dir: string;
  source: InstallSource;
}

/** The Revive client the game folder should have: the latest release from the feed, or one built into a test launcher. */
export interface BundleInfo {
  /** Release version, e.g. "0.2.0" (a test build's client from before client releases shows its fingerprint). */
  version: string;
  /** Content fingerprint (16 hex). */
  fingerprint: string;
  r2revive: string;
  northstar: string;
  gateway: string;
  /** feed: from Revive's update server; bundle: built into this launcher (local test builds). */
  source: 'feed' | 'bundle';
}

/** Checking for and installing client releases (controller.ts). */
export interface ClientUpdate {
  phase: 'idle' | 'checking' | 'downloading' | 'installing' | 'error';
  /** Bytes downloaded so far and the total, while downloading. */
  done: number;
  total: number;
  /** Why the last check or install failed. */
  error: string | null;
  /** When the feed last answered (ms since 1970). */
  checkedAt: number | null;
}

export type ClientStatus =
  | { kind: 'no-install' }
  | { kind: 'no-bundle' }
  | { kind: 'not-installed' }
  /** A profile folder exists that the launcher did not create (it is backed up before installing). */
  | { kind: 'foreign' }
  | { kind: 'outdated'; installedVersion: string }
  | { kind: 'damaged'; installedVersion: string; missing: number }
  | { kind: 'current'; installedVersion: string };

export type GameMode = 'revive' | 'ea';

export type GameState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  /** `mode`: how this launcher started it; absent for a game it only saw in the process list (`external`). */
  | { kind: 'running'; external: boolean; startedAt: number; mode?: GameMode }
  | { kind: 'exited'; code: number | null; at: number }
  | { kind: 'error'; message: string };

export interface LauncherState {
  appVersion: string;
  installs: GameInstall[];
  install: GameInstall | null;
  bundle: BundleInfo | null;
  client: ClientStatus;
  clientUpdate: ClientUpdate;
  /** Where Play goes: Revive's servers, or EA's official servers (the EA profile, -vanilla). */
  mode: GameMode;
  /** Whether the client has an EA mode (0.2.0 on). */
  eaAvailable: boolean;
  game: GameState;
  /** allowing: waiting for Windows to confirm the folder permission (allowFolderAccess). */
  busy: 'installing' | 'allowing' | null;
  /**
   * Windows doesn't let this account change files in the game folder (the EA app's default under Program Files), so
   * the client can't be installed or updated until the player allows it (allowFolderAccess).
   */
  needsFolderAccess: boolean;
  lastError: string | null;
}

export interface InstallOutcome {
  ok: boolean;
  /** The profile folder belongs to someone else and needs the player's consent to be backed up. */
  needsConsent?: boolean;
  /** Windows refused the write: the player has to allow access to the game folder first. */
  accessDenied?: boolean;
  backupDir?: string;
  error?: string;
}

export interface LogChunk {
  file: string | null;
  /** Byte offset to pass back for the next chunk. */
  offset: number;
  text: string;
  /** True when this chunk starts a new file (or the file shrank): replace what is shown. */
  reset: boolean;
}

export type UpdatePhase =
  'unavailable' | 'idle' | 'checking' | 'downloading' | 'up-to-date' | 'ready' | 'error';

export interface UpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  updateAvailable: boolean;
  releaseName: string;
  checkedAt: number | null;
  message: string;
  error: string;
  errorDetails: string;
  revision: number;
}

/** The Revive account the launcher is signed in to. The session token never leaves the main process. */
export type AccountState =
  | { kind: 'checking' }
  | { kind: 'signed-out' }
  /**
   * `offline`: the api could not be reached to confirm the session; it is kept until the api rejects it. `eaName`: the
   * linked EA account, null until the first game start through the launcher links it, or while unknown.
   * `eaKnown`: the api has answered in this run, so a null `eaName` really means "not linked" (false while loading
   * or offline before the first answer). `loadoutsSyncedAt`: when the EA loadouts were last copied to Revive (an ISO
   * date), null for never, undefined while unknown, not linked or not offered by the api.
   */
  | {
      kind: 'signed-in';
      accountId: string;
      email: string;
      offline: boolean;
      eaName: string | null;
      eaKnown: boolean;
      loadoutsSyncedAt?: string | null;
    };

/** The EA loadouts this PC has (ealoadouts.ts). `capturedAt`: when the game last saved them (ms), null without a file. */
export interface LoadoutSyncView {
  capturedAt: number | null;
  syncing: boolean;
}

export interface AccountResult {
  ok: boolean;
  /** A sentence for the player when `ok` is false. */
  error?: string;
}

/**
 * Linking the EA account from the launcher (ealink.ts). `name`: the linked EA name. `reason`: a short code for what
 * went wrong (the EA app's, the gateway's), `error` the sentence for the player.
 */
export type EALinkResult = { ok: true; name: string } | { ok: false; reason: string; error: string };

// Friends and parties. The shapes follow the api's SocialState (dates arrive as ISO strings).

export type PresenceStatus = 'offline' | 'online' | 'in_game' | 'on_server';

export interface Presence {
  status: PresenceStatus;
  server: { id: string; name: string } | null;
}

export interface PlayerRef {
  id: string;
  name: string;
}

export interface PartyMember extends PlayerRef {
  /** The member's EA user id; the game marks its party members by it. Missing from api versions before 2026-11-28. */
  eaUid?: string | null;
  joinedAt: string;
  presence: Presence;
}

export interface Party {
  id: string;
  leaderId: string;
  groupId: string;
  members: PartyMember[];
  invited: { id: string; player: PlayerRef; from: PlayerRef; expiresAt: string }[];
}

export interface IncomingInvite {
  id: string;
  from: PlayerRef;
  partyId: string;
  leader: PlayerRef;
  size: number;
  expiresAt: string;
}

export interface Friend extends PlayerRef {
  since: string;
  presence: Presence;
  inParty: boolean;
  /** In another party of two or more; inviting asks first. Missing from api versions before 2026-11-26. */
  inOtherParty?: boolean;
  invited: boolean;
}

export interface SocialState {
  /** `name` is null until the EA account is linked (the first game start through the launcher). */
  me: { id: string; name: string | null };
  party: Party | null;
  invites: IncomingInvite[];
  friends: Friend[];
  requests: { incoming: (PlayerRef & { at: string })[]; outgoing: (PlayerRef & { at: string })[] };
  limits: { partySize: number };
}

/** The live connection to the api: `live` while the hub pushes changes. */
export type LiveConnection = 'off' | 'connecting' | 'live' | 'reconnecting';

/** One line of party chat (the api relays it; never stored there). */
export interface ChatMessage {
  id: string;
  from: PlayerRef;
  text: string;
  at: string;
}

/** Party chat: characters per message, as the api counts them (code points). */
export const CHAT_MAX_LENGTH = 200;

/** A mode the queue offers (the api's `matchmaking.modes` setting): the playlist id, as the game knows it. */
export interface QueueMode {
  id: string;
  name: string;
  capacity: number;
}

/** The match a search found: join the gateway's server `serverId` once it is set. */
export interface QueueMatch {
  id: string;
  mode: string;
  map: string;
  /** null while the server starts. */
  serverId: string | null;
  /** 2 IMC, 3 Militia. */
  team: number;
  /** On the server already. */
  admitted: boolean;
  /** The place is given up then unless they arrive; null while the server starts. */
  reservedUntil: string | null;
}

/** The queue, as the api sends it with every push. */
export interface QueueState {
  /** What the queue offers now; empty while the queue is off. */
  offered: QueueMode[];
  /** The party's search (the leader starts and cancels it). */
  search: {
    ticketId: string;
    leaderId: string;
    modes: string[];
    since: string;
    /** searching: no match yet; starting: a server starts for them; matched: join `match.serverId`. */
    stage: 'searching' | 'starting' | 'matched';
    match: QueueMatch | null;
  } | null;
  /** Why the last search ended without a match, for a minute after (a reason code). */
  lastEnded: { reason: string; at: string } | null;
}

export interface SocialView {
  connection: LiveConnection;
  /** The last state from the api; kept while reconnecting. */
  state: SocialState | null;
  /** The party's chat since you joined it, oldest first; empty outside a party. */
  chat: ChatMessage[];
  /** The queue as the api last sent it; null before that, or from an api without one. */
  queue: QueueState | null;
  /** Players with the game open in Revive mode, all of Revive (Players Online); null until the api says. */
  online: number | null;
  /** Titanfall 2 players on Steam right now (the EA servers counter); null until the api says, or while unknown. */
  steam: number | null;
}

/**
 * The games the Stats page can show. EA and Revive games are kept apart: they meet only in the list the page steps
 * through, in the order played, and are never added together.
 */
export interface StatsGames {
  /** EA-mode games from the log on this PC, oldest first. */
  ea: MatchSummary[];
  /** Whether this PC has an EA-mode log at all. */
  eaLog: boolean;
  /** Revive games from the Revive servers, oldest first. Empty until the stats service exists. */
  revive: MatchSummary[];
}

export type Relation = 'self' | 'friend' | 'incoming' | 'outgoing' | 'none';

export interface PlayerSearch {
  ok: boolean;
  players?: (PlayerRef & { relation: Relation })[];
  error?: string;
}

export type SocialAction =
  | { kind: 'add-friend'; playerId: string }
  | { kind: 'remove-friend'; playerId: string }
  | { kind: 'invite'; playerId: string }
  | { kind: 'accept-invite'; inviteId: string }
  | { kind: 'decline-invite'; inviteId: string }
  | { kind: 'cancel-invite'; inviteId: string }
  | { kind: 'leave-party' }
  | { kind: 'remove-member'; playerId: string }
  | { kind: 'make-leader'; playerId: string }
  | { kind: 'chat'; text: string }
  /** The leader starts the party's search with these modes (ids from `queue.offered`). */
  | { kind: 'queue-search'; modes: string[] }
  | { kind: 'queue-cancel' };

/** The API the preload script exposes to the renderer as `window.revive`. */
export interface ReviveApi {
  getSocial(): Promise<SocialView>;
  onSocial(listener: (view: SocialView) => void): () => void;
  onNavigate(listener: (page: string) => void): () => void;
  searchPlayers(name: string): Promise<PlayerSearch>;
  socialAction(action: SocialAction): Promise<AccountResult>;
  getAccount(): Promise<AccountState>;
  onAccount(listener: (state: AccountState) => void): () => void;
  requestSignInCode(email: string): Promise<AccountResult>;
  signIn(email: string, code: string): Promise<AccountResult>;
  signOut(options: { everywhere: boolean }): Promise<AccountResult>;
  /** Links the EA account signed in to the EA app (ealink.ts); the game then signs in without asking. */
  linkEA(): Promise<EALinkResult>;
  getLoadouts(): Promise<LoadoutSyncView>;
  onLoadouts(listener: (view: LoadoutSyncView) => void): () => void;
  /** Replaces the player's Revive loadouts with the ones from their last EA game; ask them first. */
  syncLoadouts(): Promise<AccountResult>;
  getState(): Promise<LauncherState>;
  onState(listener: (state: LauncherState) => void): () => void;
  refresh(): Promise<LauncherState>;
  selectInstall(dir: string): Promise<LauncherState>;
  browseForInstall(): Promise<LauncherState>;
  installClient(options: { allowBackup: boolean }): Promise<InstallOutcome>;
  /** Asks Windows (it shows a confirmation) to let this account change files in the game folder, then installs. */
  allowFolderAccess(): Promise<InstallOutcome>;
  /** Looks for a new client release now (and installs it when the game is closed). */
  checkClient(): Promise<LauncherState>;
  setMode(mode: GameMode): Promise<LauncherState>;
  launchGame(): Promise<LauncherState>;
  readLog(file: string | null, offset: number): Promise<LogChunk>;
  openLogsFolder(): Promise<void>;
  getStats(): Promise<StatsGames>;
  /** Called when a game has ended or a new one started, so the games from `getStats` are out of date. */
  onStatsChanged(listener: () => void): () => void;
  /** One game's page (an id from `getStats`), about `focus` (a player in it) or the player whose game it is. */
  getMatch(id: string, focus?: string): Promise<MatchReport | null>;
  /** A map's minimap picture as a data: URL, or null when it has not been copied from the game's files (yet). */
  getMinimap(map: string): Promise<string | null>;
  /** Called with a map whose picture has just been copied from the game's files. */
  onMinimap(listener: (map: string) => void): () => void;
  getUpdateStatus(): Promise<UpdateStatus>;
  checkForUpdates(): Promise<UpdateStatus>;
  restartToUpdate(): Promise<void>;
  onUpdateStatus(listener: (status: UpdateStatus) => void): () => void;
}

export const IPC = {
  getAccount: 'account:get',
  account: 'account:state',
  requestSignInCode: 'account:request-code',
  signIn: 'account:sign-in',
  signOut: 'account:sign-out',
  linkEA: 'account:link-ea',
  getLoadouts: 'loadouts:get',
  loadouts: 'loadouts:state',
  syncLoadouts: 'loadouts:sync',
  getSocial: 'social:get',
  social: 'social:state',
  searchPlayers: 'social:search',
  socialAction: 'social:action',
  getState: 'launcher:get-state',
  state: 'launcher:state',
  refresh: 'launcher:refresh',
  selectInstall: 'launcher:select-install',
  browseForInstall: 'launcher:browse-for-install',
  installClient: 'launcher:install-client',
  allowFolderAccess: 'launcher:allow-folder-access',
  checkClient: 'launcher:check-client',
  setMode: 'launcher:set-mode',
  launchGame: 'launcher:launch-game',
  readLog: 'launcher:read-log',
  openLogsFolder: 'launcher:open-logs-folder',
  getStats: 'stats:games',
  /** Main to window: a game ended or a new one started; read the games again. */
  statsChanged: 'stats:changed',
  getMatch: 'stats:match',
  getMinimap: 'stats:minimap',
  /** Main to window: this map's picture has been copied from the game's files. */
  minimap: 'stats:minimap-copied',
  getUpdateStatus: 'updates:get-status',
  checkForUpdates: 'updates:check',
  restartToUpdate: 'updates:restart',
  updateStatus: 'updates:status',
  /** Main to window: show a page (a clicked invitation notification opens Party). */
  navigate: 'launcher:navigate',
} as const;
