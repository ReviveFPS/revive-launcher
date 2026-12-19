import type { ReviveApi } from '../shared/api';

declare global {
  interface Window {
    revive: ReviveApi;
  }
}

/** The preload bridge (src/preload.ts). */
export const revive: ReviveApi = window.revive;
