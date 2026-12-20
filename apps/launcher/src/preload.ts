// The bridge between the sandboxed window and the main process: a fixed list of calls, nothing else.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type AccountState,
  type LauncherState,
  type LoadoutSyncView,
  type ReviveApi,
  type SocialView,
  type UpdateStatus,
} from './shared/api';

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api: ReviveApi = {
  getSocial: () => ipcRenderer.invoke(IPC.getSocial),
  onSocial: (listener) => subscribe<SocialView>(IPC.social, listener),
  onNavigate: (listener) => subscribe<string>(IPC.navigate, listener),
  searchPlayers: (name) => ipcRenderer.invoke(IPC.searchPlayers, name),
  socialAction: (action) => ipcRenderer.invoke(IPC.socialAction, action),
  getAccount: () => ipcRenderer.invoke(IPC.getAccount),
  onAccount: (listener) => subscribe<AccountState>(IPC.account, listener),
  requestSignInCode: (email) => ipcRenderer.invoke(IPC.requestSignInCode, email),
  signIn: (email, code) => ipcRenderer.invoke(IPC.signIn, email, code),
  signOut: (options) => ipcRenderer.invoke(IPC.signOut, options),
  linkEA: () => ipcRenderer.invoke(IPC.linkEA),
  getLoadouts: () => ipcRenderer.invoke(IPC.getLoadouts),
  onLoadouts: (listener) => subscribe<LoadoutSyncView>(IPC.loadouts, listener),
  syncLoadouts: () => ipcRenderer.invoke(IPC.syncLoadouts),
  getState: () => ipcRenderer.invoke(IPC.getState),
  onState: (listener) => subscribe<LauncherState>(IPC.state, listener),
  refresh: () => ipcRenderer.invoke(IPC.refresh),
  selectInstall: (dir) => ipcRenderer.invoke(IPC.selectInstall, dir),
  browseForInstall: () => ipcRenderer.invoke(IPC.browseForInstall),
  installClient: (options) => ipcRenderer.invoke(IPC.installClient, options),
  allowFolderAccess: () => ipcRenderer.invoke(IPC.allowFolderAccess),
  checkClient: () => ipcRenderer.invoke(IPC.checkClient),
  setMode: (mode) => ipcRenderer.invoke(IPC.setMode, mode),
  launchGame: () => ipcRenderer.invoke(IPC.launchGame),
  readLog: (file, offset) => ipcRenderer.invoke(IPC.readLog, file, offset),
  openLogsFolder: () => ipcRenderer.invoke(IPC.openLogsFolder),
  getStats: () => ipcRenderer.invoke(IPC.getStats),
  onStatsChanged: (listener) => subscribe<null>(IPC.statsChanged, () => listener()),
  getMatch: (id, focus) => ipcRenderer.invoke(IPC.getMatch, id, focus),
  getMinimap: (map) => ipcRenderer.invoke(IPC.getMinimap, map),
  onMinimap: (listener) => subscribe<string>(IPC.minimap, listener),
  getUpdateStatus: () => ipcRenderer.invoke(IPC.getUpdateStatus),
  checkForUpdates: () => ipcRenderer.invoke(IPC.checkForUpdates),
  restartToUpdate: () => ipcRenderer.invoke(IPC.restartToUpdate),
  onUpdateStatus: (listener) => subscribe<UpdateStatus>(IPC.updateStatus, listener),
};

contextBridge.exposeInMainWorld('revive', api);
