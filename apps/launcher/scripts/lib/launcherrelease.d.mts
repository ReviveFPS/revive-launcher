// Types for launcherrelease.mjs (used by the tests).
export interface FileHash {
  size: number;
  sha256: string;
}
export interface LauncherPackage {
  file: string;
  size: number;
  sha256: string;
  sha1: string;
}
export interface StagedRecord {
  kind: 'revive-launcher-staged';
  schema: 1;
  version: string;
  commit: string;
  run: { id: number; attempt: number } | null;
  files: Record<string, FileHash>;
}
export declare const LAUNCHER_MANIFEST: 'launcher.json';
export declare const LAUNCHER_MANIFEST_KIND: 'revive-launcher';
export declare const FEED_PREFIX: string;
export declare const PUBLIC_FEED: string;
export declare const STAGING_PREFIX: string;
export declare const STAGED_RECORD: 'staged.json';
export declare const STAGED_KIND: 'revive-launcher-staged';
export declare const SETUP_FILE: 'ReviveFPS-Setup.exe';
export declare function packageFileOf(version: string): string;
export declare function compareVersions(a: string, b: string): number;
export declare function hashFile(file: string): Promise<{ size: number; sha256: string; sha1: string }>;
export declare function parseReleases(text: string): { sha1: string; file: string; size: number }[];
export declare function checkBuild(
  dir: string,
  version: string,
): Promise<{ pkg: LauncherPackage; files: Record<string, FileHash> }>;
export declare function stagedRecordText(record: Omit<StagedRecord, 'kind' | 'schema'>): string;
export declare function parseStagedRecord(text: string): StagedRecord;
export declare function sameFiles(a: Record<string, FileHash>, b: Record<string, FileHash>): boolean;
export declare function launcherManifestText(release: {
  version: string;
  commit?: string;
  pkg: LauncherPackage;
}): string;
export declare function envelopeRelease(text: string): { version: string; commit?: string };
export declare function releaseNotesText(release: { liveVersion?: string; changes?: string }): string;
export declare function launcherKeyIds(sourceText: string): string[];
