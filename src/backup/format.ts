// バックアップ形式（SPEC.md §8.2）の生成と検証。
import { isStagingFolder } from '../domain/classify';
import { isFolder, type BNode, type TreeIndex } from '../domain/tree';
import { UserError, errorMessage } from '../shared/errors';
import type {
  Backup,
  BackupNode,
  BackupReason,
  ConfigurationStatus,
  LayoutItem,
  Settings,
} from '../shared/types';

export const BACKUP_FORMAT = 'bookmark-bar-workspaces';
export const MAX_BACKUP_NODES = 100_000;
export const MAX_BACKUP_DEPTH = 100;
export const MAX_BACKUP_FILE_BYTES = 8 * 1024 * 1024;

const REASONS: readonly BackupReason[] = [
  'manual',
  'switch',
  'settings-change',
  'reassign',
  'pre-restore',
  'recovery',
];
const STATUSES: readonly ConfigurationStatus[] = ['valid', 'unverified', 'invalid'];

function toBackupNode(node: BNode): BackupNode {
  if (isFolder(node)) {
    return {
      key: node.id,
      type: 'folder',
      title: node.title,
      children: (node.children ?? []).map(toBackupNode),
    };
  }
  return { key: node.id, type: 'bookmark', title: node.title, url: node.url ?? '' };
}

export interface BuildBackupInput {
  tree: TreeIndex;
  barId: string;
  folderId: string;
  settings: Settings | null;
  reason: BackupReason;
  configurationStatus: ConfigurationStatus;
  operation?: { from?: string; to?: string };
  excludeIds?: ReadonlySet<string>;
  now: Date;
}

/**
 * 参照キーには元のブックマーク ID を使う（設定内の ID 参照と同じキー体系）。
 * 復元用の検証を通らないものは作成せず、理由を示して中止する。
 */
export function buildBackup(input: BuildBackupInput): Backup {
  const { tree, barId, folderId } = input;
  const bar = tree.get(barId);
  const folder = tree.get(folderId);
  if (!bar || !folder) {
    throw new UserError(
      'BACKUP_SCOPE',
      'バックアップ対象のブックマークバーまたは格納フォルダーを特定できません。設定画面で対象を指定し直してください。',
    );
  }
  if (tree.isAncestor(barId, folderId)) {
    throw new UserError(
      'BACKUP_SCOPE',
      '格納フォルダーがブックマークバーの中にあるため、復元できるバックアップを作成できません。格納フォルダーを「その他のブックマーク」の直下に戻すか、設定画面で指定し直してください。',
    );
  }
  const barRoot = tree.rootOf(barId);
  const folderRoot = tree.rootOf(folderId);
  const backup: Backup = {
    format: BACKUP_FORMAT,
    schemaVersion: 1,
    createdAt: input.now.toISOString(),
    reason: input.reason,
    source: {
      bookmarkBar: { key: bar.id, title: bar.title, syncing: barRoot?.syncing },
      workspacesFolder: { key: folder.id, title: folder.title, syncing: folderRoot?.syncing },
    },
    settings: input.settings ? structuredClone(input.settings) : null,
    bookmarkBarChildren: tree.children(barId).map(toBackupNode),
    workspacesFolderChildren: tree
      .children(folderId)
      .filter((n) => !isStagingFolder(n, input.excludeIds))
      .map(toBackupNode),
    configurationStatus: input.configurationStatus,
  };
  if (input.operation) backup.operation = input.operation;
  try {
    parseBackup(backup);
  } catch (e) {
    throw new UserError(
      'BACKUP_LIMIT',
      `現在のブックマークからは復元できるバックアップを作成できないため、処理を中止しました（${
        e instanceof BackupFormatError ? e.detail : errorMessage(e)
      }）。ブックマーク全体の保存には、ブックマークマネージャーの「ブックマークをエクスポート」を使用してください。`,
    );
  }
  return backup;
}

/** バックアップファイルの内容。読み込みの上限を超えるファイルは作成しない */
export function serializeBackup(backup: Backup): string {
  const fits = (s: string) => new TextEncoder().encode(s).length <= MAX_BACKUP_FILE_BYTES;
  const formatted = JSON.stringify(backup, null, 2);
  if (fits(formatted)) return formatted;
  const compact = JSON.stringify(backup);
  if (fits(compact)) return compact;
  throw new UserError(
    'BACKUP_LIMIT',
    `バックアップが復元できるファイルサイズの上限（${MAX_BACKUP_FILE_BYTES / 1024 / 1024} MiB）を超えるため、保存しませんでした。ブックマークマネージャーの「ブックマークをエクスポート」を使用してください。`,
  );
}

export function countNodes(nodes: BackupNode[]): number {
  let n = 0;
  for (const node of nodes) {
    n += 1;
    if (node.type === 'folder') n += countNodes(node.children);
  }
  return n;
}

// ---------------------------------------------------------------- validation

class BackupFormatError extends UserError {
  constructor(readonly detail: string) {
    super(
      'BACKUP_INVALID',
      `バックアップファイルの形式が不正なため、復元を開始しませんでした。（${detail}）`,
    );
  }
}
const invalid = (detail: string) => new BackupFormatError(detail);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, field: string): string => {
  if (typeof v !== 'string') throw invalid(`${field} が文字列ではありません`);
  return v;
};

function parseNodes(
  raw: unknown,
  keys: Set<string>,
  depth: number,
  counter: { n: number },
): BackupNode[] {
  if (!Array.isArray(raw)) throw invalid('children が配列ではありません');
  if (depth > MAX_BACKUP_DEPTH) {
    throw invalid(`フォルダーの階層が上限の ${MAX_BACKUP_DEPTH} を超えています`);
  }
  return raw.map((item): BackupNode => {
    if (!isObj(item)) throw invalid('ノードがオブジェクトではありません');
    if (++counter.n > MAX_BACKUP_NODES) {
      throw invalid(`件数が上限の ${MAX_BACKUP_NODES} を超えています`);
    }
    const key = str(item.key, 'key');
    if (key.length === 0) throw invalid('key が空です');
    if (keys.has(key)) throw invalid(`参照キー ${key} が重複しています`);
    keys.add(key);
    const title = str(item.title, 'title');
    if (item.type === 'bookmark') {
      const url = str(item.url, 'url');
      try {
        new URL(url);
      } catch {
        throw invalid('URL の形式が不正なブックマークがあります');
      }
      return { key, type: 'bookmark', title, url };
    }
    if (item.type === 'folder') {
      return {
        key,
        type: 'folder',
        title,
        children: parseNodes(item.children, keys, depth + 1, counter),
      };
    }
    throw invalid('ノードの種別が不正です');
  });
}

function parseSettings(raw: unknown): Settings | null {
  if (raw === null) return null;
  if (!isObj(raw)) throw invalid('settings が不正です');
  if (raw.schemaVersion !== 1) throw invalid('settings のスキーマバージョンが未対応です');
  if (!Array.isArray(raw.layout)) throw invalid('layout が配列ではありません');
  const layout: LayoutItem[] = raw.layout.map((l: unknown) => {
    if (!isObj(l)) throw invalid('layout の要素が不正です');
    if (l.type === 'common') return { type: 'common', id: str(l.id, 'layout.id') };
    if (l.type === 'slot') return { type: 'slot', name: str(l.name, 'layout.name') };
    throw invalid('layout の種別が不正です');
  });
  const s: Settings = {
    schemaVersion: 1,
    bookmarkBarId: str(raw.bookmarkBarId, 'bookmarkBarId'),
    workspacesFolderId: str(raw.workspacesFolderId, 'workspacesFolderId'),
    activeWorkspaceId: str(raw.activeWorkspaceId, 'activeWorkspaceId'),
    layout,
  };
  if (typeof raw.lastKnownActiveName === 'string') s.lastKnownActiveName = raw.lastKnownActiveName;
  if (typeof raw.barSyncing === 'boolean') s.barSyncing = raw.barSyncing;
  if (raw.requiresReassign === true) s.requiresReassign = true;
  return s;
}

/** 設定の参照先がバックアップの内容に揃っているか。問題があれば理由を返す */
function danglingReference(
  settings: Settings,
  source: Backup['source'],
  bar: BackupNode[],
  folder: BackupNode[],
): string | null {
  if (settings.bookmarkBarId !== source.bookmarkBar.key) {
    return 'settings のバー参照が一致しません';
  }
  if (settings.workspacesFolderId !== source.workspacesFolder.key) {
    return 'settings の格納フォルダー参照が一致しません';
  }
  const barKeys = new Set(bar.map((n) => n.key));
  if (settings.layout.some((l) => l.type === 'common' && !barKeys.has(l.id))) {
    return '共通項目の参照がバー内に存在しません';
  }
  const active = folder.find((n) => n.key === settings.activeWorkspaceId);
  return active?.type === 'folder' ? null : '選択中ワークスペースの参照が存在しません';
}

/**
 * 信頼できない入力を検証し、既知のフィールドだけからなる新しいオブジェクトを返す。
 * 不整合・未確認と記録された状態のバックアップでは、設定の参照先が失われていることがある。
 * その場合はブックマークだけを復元できるよう、設定なし（configurationStatus は invalid）として返す。
 */
export function parseBackup(raw: unknown): Backup {
  if (!isObj(raw)) throw invalid('JSON オブジェクトではありません');
  if (raw.format !== BACKUP_FORMAT)
    throw invalid('Bookmark Bar Workspaces のバックアップではありません');
  if (raw.schemaVersion !== 1) {
    throw new UserError(
      'BACKUP_UNSUPPORTED',
      `未対応のバックアップのバージョン（${String(raw.schemaVersion)}）のため、復元を開始しませんでした。`,
    );
  }
  const createdAt = str(raw.createdAt, 'createdAt');
  if (Number.isNaN(Date.parse(createdAt))) throw invalid('createdAt が日時ではありません');
  if (!REASONS.includes(raw.reason as BackupReason)) throw invalid('reason が不正です');
  if (!STATUSES.includes(raw.configurationStatus as ConfigurationStatus)) {
    throw invalid('configurationStatus が不正です');
  }
  if (!isObj(raw.source) || !isObj(raw.source.bookmarkBar) || !isObj(raw.source.workspacesFolder)) {
    throw invalid('source が不正です');
  }
  const src = (o: Record<string, unknown>, f: string) => {
    const r: { key: string; title: string; syncing?: boolean } = {
      key: str(o.key, `${f}.key`),
      title: str(o.title, `${f}.title`),
    };
    if (typeof o.syncing === 'boolean') r.syncing = o.syncing;
    return r;
  };
  const source = {
    bookmarkBar: src(raw.source.bookmarkBar, 'bookmarkBar'),
    workspacesFolder: src(raw.source.workspacesFolder, 'workspacesFolder'),
  };
  if (source.bookmarkBar.key === source.workspacesFolder.key)
    throw invalid('source のキーが重複しています');

  const keys = new Set<string>([source.bookmarkBar.key, source.workspacesFolder.key]);
  const counter = { n: 0 };
  const bookmarkBarChildren = parseNodes(raw.bookmarkBarChildren, keys, 1, counter);
  const workspacesFolderChildren = parseNodes(raw.workspacesFolderChildren, keys, 1, counter);
  let settings = parseSettings(raw.settings ?? null);
  let configurationStatus = raw.configurationStatus as ConfigurationStatus;

  if (settings) {
    const problem = danglingReference(
      settings,
      source,
      bookmarkBarChildren,
      workspacesFolderChildren,
    );
    if (problem) {
      if (configurationStatus === 'valid') throw invalid(problem);
      settings = null;
      configurationStatus = 'invalid';
    }
  }

  const backup: Backup = {
    format: BACKUP_FORMAT,
    schemaVersion: 1,
    createdAt,
    reason: raw.reason as BackupReason,
    source,
    settings,
    bookmarkBarChildren,
    workspacesFolderChildren,
    configurationStatus,
  };
  if (isObj(raw.operation)) {
    const op: { from?: string; to?: string } = {};
    if (typeof raw.operation.from === 'string') op.from = raw.operation.from;
    if (typeof raw.operation.to === 'string') op.to = raw.operation.to;
    backup.operation = op;
  }
  return backup;
}

export function backupFileName(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `bookmark-bar-workspaces-backup-${date.getFullYear()}${p(date.getMonth() + 1)}${p(
    date.getDate(),
  )}-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}.json`;
}

/** Chrome は作成時に URL を正規化することがあるため、比較時は同じ規則で正規化する */
export function normalizeUrl(url: string | undefined): string {
  if (url === undefined) return '';
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
}

/** 復元後のツリー比較用：キーを除いた構造 */
export function shapeOf(nodes: BackupNode[]): unknown[] {
  return nodes.map((n) =>
    n.type === 'folder'
      ? { f: n.title, c: shapeOf(n.children) }
      : { b: n.title, u: normalizeUrl(n.url) },
  );
}

export function shapeOfTree(nodes: BNode[]): unknown[] {
  return nodes.map((n) =>
    isFolder(n)
      ? { f: n.title, c: shapeOfTree(n.children ?? []) }
      : { b: n.title, u: normalizeUrl(n.url) },
  );
}
