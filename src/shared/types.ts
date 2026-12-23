// Shared data model. See SPEC.md §5.1 and §8.2.

export type LayoutItem = { type: 'common'; id: string } | { type: 'slot'; name: string };

export interface Settings {
  schemaVersion: 1;
  bookmarkBarId: string;
  workspacesFolderId: string;
  activeWorkspaceId: string;
  /** 自由領域は常に末尾なので要素として保存しない */
  layout: LayoutItem[];
  // ---- 補助フィールド（意味を変えない範囲での追加） ----
  /** 表示専用。選択中フォルダーが消失した場合などに「最後に設定された名前」を示す */
  lastKnownActiveName?: string;
  /** 設定時のバーの同期区分（不一致検出用） */
  barSyncing?: boolean;
  /** 復元直後など、所属先の再指定が完了するまで通常切り替えを禁止する */
  requiresReassign?: boolean;
}

export type BackupNode =
  | { key: string; type: 'bookmark'; title: string; url: string }
  | { key: string; type: 'folder'; title: string; children: BackupNode[] };

export type BackupReason =
  'manual' | 'switch' | 'settings-change' | 'reassign' | 'pre-restore' | 'recovery';

export type ConfigurationStatus = 'valid' | 'unverified' | 'invalid';

export interface Backup {
  format: 'bookmark-bar-workspaces';
  schemaVersion: 1;
  createdAt: string;
  reason: BackupReason;
  source: {
    bookmarkBar: { key: string; title: string; syncing?: boolean };
    workspacesFolder: { key: string; title: string; syncing?: boolean };
  };
  settings: Settings | null;
  bookmarkBarChildren: BackupNode[];
  workspacesFolderChildren: BackupNode[];
  configurationStatus: ConfigurationStatus;
  operation?: { from?: string; to?: string };
}

export interface BackupMeta {
  id: string;
  createdAt: string;
  reason: BackupReason;
  operation?: { from?: string; to?: string };
  nodeCount: number;
  configurationStatus: ConfigurationStatus;
}

export interface Issue {
  code: string;
  message: string;
}

/** データの取り扱いの説明の版。説明の内容を実質的に変えた場合は上げて、同意を取り直す */
export const DATA_USE_VERSION = 1;

export type AppState =
  | 'consentRequired'
  | 'unconfigured'
  | 'unsupported'
  | 'ready'
  | 'busy'
  | 'inconsistent'
  | 'recoveryRequired';

export interface WorkspaceInfo {
  id: string;
  title: string;
  /** 同名のワークスペースがある場合の補足表示（例: "2番目"） */
  label: string;
  empty: boolean;
}

export interface LastResult {
  ok: boolean;
  message: string;
  at: string;
}

export interface Status {
  state: AppState;
  settings: Settings | null;
  workspaces: WorkspaceInfo[];
  activeName: string | null;
  issues: Issue[];
  journal: { id: string; type: string; startedAt: string; stage: string } | null;
  lastResult: LastResult | null;
}

export interface RootInfo {
  id: string;
  title: string;
  folderType: string;
  syncing: boolean | undefined;
}

export interface FolderChoice {
  id: string;
  path: string;
  rootId: string;
  syncing: boolean | undefined;
}

export interface BarItem {
  id: string;
  title: string;
  isFolder: boolean;
}

export interface SetupInfo {
  supported: boolean;
  unsupportedReason?: string;
  bars: RootInfo[];
  /** 同じ同期区分の Other bookmarks 直下のフォルダーと、保存済みの格納フォルダー */
  containerCandidates: Record<string, FolderChoice[]>;
  /** 指定されたバーの直下項目 */
  barItems: BarItem[];
  /** 指定された格納フォルダーのワークスペース */
  workspaces: WorkspaceInfo[];
  settings: Settings | null;
}

export interface RestorePreview {
  backup: {
    createdAt: string;
    reason: BackupReason;
    configurationStatus: ConfigurationStatus;
    operation?: { from?: string; to?: string };
    barCount: number;
    folderCount: number;
    workspaceNames: string[];
    activeName: string | null;
  };
  target: { barId: string; barTitle: string; folderId: string; folderPath: string };
  current: { barCount: number; folderCount: number };
  settingsPlan: 'apply' | 'requires-reassign' | 'unconfigured';
  warnings: string[];
}
