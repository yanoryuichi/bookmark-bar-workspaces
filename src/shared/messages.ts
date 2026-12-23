import type { Backup, LayoutItem, RestorePreview, SetupInfo, Status, BackupMeta } from './types';

export type RestoreSource = { kind: 'auto'; id: string } | { kind: 'file'; data: unknown };

export interface SaveSettingsInput {
  bookmarkBarId: string;
  workspacesFolderId: string;
  layout: LayoutItem[];
  /** 初期設定時、または対象ルート変更時のみ使用する */
  activeWorkspaceId?: string;
  /** 警告を確認済みであれば true */
  acknowledgeWarnings?: boolean;
}

export interface SaveSettingsResult {
  saved: boolean;
  warnings: string[];
  /** 新しい対象を保存する際、確認後にレイアウトから外す以前の共通項目 */
  missingCommonIds?: string[];
}

export interface RequestMap {
  getStatus: { req: Record<string, never>; res: Status };
  /** 画面に表示した説明の版への同意 */
  acceptDataUse: { req: { version: number }; res: { accepted: boolean } };
  getSetupInfo: { req: { barId?: string; folderId?: string }; res: SetupInfo };
  switchWorkspace: { req: { targetId: string }; res: { switched: boolean } };
  reassign: { req: { targetId: string }; res: { changed: boolean } };
  saveSettings: { req: SaveSettingsInput; res: SaveSettingsResult };
  exportBackup: { req: { barId?: string; folderId?: string }; res: Backup };
  listBackups: { req: Record<string, never>; res: BackupMeta[] };
  getAutoBackup: { req: { id: string }; res: Backup };
  deleteBackup: { req: { id: string }; res: { deleted: boolean } };
  previewRestore: {
    req: { source: RestoreSource; barId: string; folderId: string };
    res: RestorePreview;
  };
  restore: {
    req: { source: RestoreSource; barId: string; folderId: string; confirmed: boolean };
    res: { restored: boolean; settingsPlan: RestorePreview['settingsPlan'] };
  };
  retryRecovery: { req: Record<string, never>; res: { recovered: boolean } };
  dismissJournal: { req: { confirmed: boolean }; res: { dismissed: boolean } };
}

export type RequestType = keyof RequestMap;

export type Request = {
  [K in RequestType]: { type: K; payload: RequestMap[K]['req'] };
}[RequestType];

export const WORKSPACE_STATE_CHANGED = 'workspaceStateChanged';

export type Response<T> =
  { ok: true; data: T } | { ok: false; error: { code: string; message: string } };
