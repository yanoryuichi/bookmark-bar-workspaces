// リストア（SPEC.md §8.5, §8.6）。
// 既存の内容は直ちに削除せず、格納フォルダー内の一時フォルダーに退避する。
// 新しいツリーも一時フォルダー内に構築し、差し替え・検証・コミットの後にだけ退避分を削除する。
import { isStagingFolder } from '../domain/classify';
import {
  isFolder,
  STAGING_PREFIX,
  STAGING_SUBFOLDERS,
  type BNode,
  type TreeIndex,
} from '../domain/tree';
import { loadTree } from '../background/switch';
import type { BookmarksPort } from '../infrastructure/ports';
import {
  journalChain,
  type Journal,
  type Repository,
  type RestoreJournal,
} from '../infrastructure/repository';
import { UserError, errorMessage } from '../shared/errors';
import type { Backup, BackupNode, RestorePreview, Settings } from '../shared/types';
import { countNodes, normalizeUrl, shapeOf, shapeOfTree } from './format';
import { checkRoots } from '../domain/inspect';

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);

export function stagingTitle(opId: string): string {
  return `${STAGING_PREFIX}${opId}`;
}

/** 復元後の設定。キーを復元先の実 ID に置き換える */
export function mapSettings(
  backup: Backup,
  map: ReadonlyMap<string, string>,
  barId: string,
  folderId: string,
  barSyncing: boolean | undefined,
): Settings | null {
  const s = backup.settings;
  if (!s) return null;
  const activeId = map.get(s.activeWorkspaceId);
  if (!activeId) return null;
  const layout = s.layout.map((l) => {
    if (l.type === 'slot') return { ...l };
    const id = map.get(l.id);
    if (!id) throw new Error(`mapping for ${l.id} not found`);
    return { type: 'common' as const, id };
  });
  const activeNode = backup.workspacesFolderChildren.find((n) => n.key === s.activeWorkspaceId);
  const mapped: Settings = {
    schemaVersion: 1,
    bookmarkBarId: barId,
    workspacesFolderId: folderId,
    activeWorkspaceId: activeId,
    layout,
    lastKnownActiveName: activeNode?.title ?? s.lastKnownActiveName,
    barSyncing,
  };
  if (backup.configurationStatus !== 'valid' || s.requiresReassign) mapped.requiresReassign = true;
  return mapped;
}

export function settingsPlanOf(backup: Backup): RestorePreview['settingsPlan'] {
  if (!backup.settings) return 'unconfigured';
  if (backup.configurationStatus !== 'valid' || backup.settings.requiresReassign) {
    return 'requires-reassign';
  }
  return 'apply';
}

/** 復元先として妥当かを検証する（変更可能性・同期区分・親子関係・管理対象の重なり） */
export function checkRestoreTarget(
  tree: TreeIndex,
  barId: string,
  folderId: string,
  requireDirectContainer: boolean,
): void {
  const roots = checkRoots(tree, barId, folderId, { requireDirectContainer });
  if (roots.issues.length > 0) {
    throw UserError.fromIssues(
      'RESTORE_TARGET',
      '復元先が不正なため、復元を開始しませんでした。',
      roots.issues,
    );
  }
  for (const child of tree.children(barId)) {
    if (tree.subtreeHasUnmodifiable(child.id)) {
      throw new UserError(
        'RESTORE_TARGET',
        'ブックマークバーに変更できない項目が含まれるため、復元できません。',
      );
    }
  }
}

export function buildPreview(
  tree: TreeIndex,
  backup: Backup,
  barId: string,
  folderId: string,
  requireDirectContainer: boolean,
  excludeIds: ReadonlySet<string>,
): RestorePreview {
  checkRestoreTarget(tree, barId, folderId, requireDirectContainer);
  const bar = tree.get(barId);
  const barRoot = tree.rootOf(barId);
  const plan = settingsPlanOf(backup);
  const activeKey = backup.settings?.activeWorkspaceId;
  const workspaceNames = backup.workspacesFolderChildren
    .filter((n) => n.type === 'folder')
    .map((n) => n.title);
  const warnings: string[] = [
    'ブックマークバー全体（共通項目を含む）と格納フォルダー全体が、バックアップ時点の内容に置き換えられます。',
    '復元により作成されるブックマークは新しい ID になります。登録日時やファビコンなどは復元されません。',
  ];
  if (barRoot?.syncing) {
    warnings.push(
      'このブックマークは同期の対象です。復元結果は同期している他の PC にも反映される可能性があります。',
    );
  }
  if (
    backup.source.bookmarkBar.syncing !== undefined &&
    barRoot?.syncing !== undefined &&
    backup.source.bookmarkBar.syncing !== barRoot.syncing
  ) {
    warnings.push(
      'バックアップ取得時と復元先で、同期区分（アカウント側／ローカル側）が異なります。',
    );
  }
  if (plan === 'requires-reassign') {
    warnings.push(
      'バックアップ時点の設定が未確認または不整合のため、復元後に「再指定」が必要です。それまで通常の切り替えはできません。',
    );
  }
  if (plan === 'unconfigured') {
    warnings.push(
      backup.configurationStatus === 'invalid'
        ? 'バックアップ時点の設定は、共通項目や所属ワークスペースなどの参照先が失われているため復元できません。ブックマークだけを復元します。復元後に初期設定が必要です。'
        : 'バックアップに設定が含まれていないため、復元後に初期設定が必要です。',
    );
  }
  return {
    backup: {
      createdAt: backup.createdAt,
      reason: backup.reason,
      configurationStatus: backup.configurationStatus,
      operation: backup.operation,
      barCount: countNodes(backup.bookmarkBarChildren),
      folderCount: countNodes(backup.workspacesFolderChildren),
      workspaceNames,
      activeName: backup.workspacesFolderChildren.find((n) => n.key === activeKey)?.title ?? null,
    },
    target: {
      barId,
      barTitle: bar?.title ?? '',
      folderId,
      folderPath: tree.path(folderId),
    },
    current: {
      barCount: tree.countDescendants(barId),
      folderCount: tree
        .children(folderId)
        .filter((n) => !isStagingFolder(n, excludeIds))
        .reduce((sum, n) => sum + 1 + tree.countDescendants(n.id), 0),
    },
    settingsPlan: plan,
    warnings,
  };
}

async function createNodes(
  bookmarks: BookmarksPort,
  nodes: BackupNode[],
  parentId: string,
  map: Map<string, string>,
): Promise<string[]> {
  const ids: string[] = [];
  for (const [index, node] of nodes.entries()) {
    const created = await bookmarks.create(
      node.type === 'folder'
        ? { parentId, index, title: node.title }
        : { parentId, index, title: node.title, url: node.url },
    );
    map.set(node.key, created.id);
    ids.push(created.id);
    if (node.type === 'folder') await createNodes(bookmarks, node.children, created.id, map);
  }
  return ids;
}

export interface RestoreContext {
  bookmarks: BookmarksPort;
  repo: Repository;
}

/** 復元本体。journal は保存済みであること。失敗時は例外（呼び出し側でロールバック） */
export async function performRestore(
  ctx: RestoreContext,
  journal: RestoreJournal,
  backup: Backup,
): Promise<RestoreJournal> {
  const { bookmarks, repo } = ctx;
  const { barId, folderId } = journal;

  const staging = await bookmarks.create({ parentId: folderId, title: journal.stagingTitle });
  let j: RestoreJournal = { ...journal, stagingId: staging.id };
  await repo.saveJournal(j);
  const sub = {
    newBar: (await bookmarks.create({ parentId: staging.id, title: 'new-bar' })).id,
    newFolder: (await bookmarks.create({ parentId: staging.id, title: 'new-folder' })).id,
    oldBar: (await bookmarks.create({ parentId: staging.id, title: 'old-bar' })).id,
    oldFolder: (await bookmarks.create({ parentId: staging.id, title: 'old-folder' })).id,
  };
  j = { ...j, staging: sub };
  await repo.saveJournal(j);

  const map = new Map<string, string>([
    [backup.source.bookmarkBar.key, barId],
    [backup.source.workspacesFolder.key, folderId],
  ]);
  const newBarIds = await createNodes(bookmarks, backup.bookmarkBarChildren, sub.newBar, map);
  const newFolderIds = await createNodes(
    bookmarks,
    backup.workspacesFolderChildren,
    sub.newFolder,
    map,
  );

  const tree = await loadTree(bookmarks);
  const newSettings = mapSettings(backup, map, barId, folderId, tree.rootOf(barId)?.syncing);
  const createdIds = [...map.values()].filter((id) => id !== barId && id !== folderId);
  j = { ...j, stage: 'swapping', newBarIds, newFolderIds, newSettings, createdIds };
  await repo.saveJournal(j);

  // 差し替え：既存 → 退避、新規 → 本来の位置
  for (const [i, id] of journal.originalBar.entries()) {
    await bookmarks.move(id, { parentId: sub.oldBar, index: i });
  }
  for (const [i, id] of journal.originalFolder.entries()) {
    await bookmarks.move(id, { parentId: sub.oldFolder, index: i });
  }
  for (const [i, id] of newBarIds.entries()) {
    await bookmarks.move(id, { parentId: barId, index: i });
  }
  for (const id of newFolderIds) {
    await bookmarks.move(id, { parentId: folderId });
  }

  // 検証：退避領域を除いたツリーの内容
  const after = await loadTree(bookmarks);
  const barOk =
    JSON.stringify(shapeOfTree(after.children(barId))) ===
    JSON.stringify(shapeOf(backup.bookmarkBarChildren));
  const excludeIds = stagingIds(after, j);
  const folderChildren = after.children(folderId).filter((n) => !isStagingFolder(n, excludeIds));
  const folderOk =
    JSON.stringify(shapeOfTree(folderChildren)) ===
    JSON.stringify(shapeOf(backup.workspacesFolderChildren));
  if (!barOk || !folderOk) throw new Error('復元後の内容がバックアップと一致しません');
  if (
    !sameIds(
      after.children(barId).map((n) => n.id),
      newBarIds,
    )
  ) {
    throw new Error('復元後のバーの並びが想定と異なります');
  }
  return j;
}

/** 記録した一時フォルダー。ID の記録前に停止した場合は、復元開始後にできた同名のフォルダー */
function findStaging(tree: TreeIndex, journal: RestoreJournal): string[] {
  if (journal.stagingId) return tree.has(journal.stagingId) ? [journal.stagingId] : [];
  const original = new Set(journal.originalFolder);
  return tree
    .children(journal.folderId)
    .filter((n) => isFolder(n) && n.title === journal.stagingTitle && !original.has(n.id))
    .map((n) => n.id);
}

/** 未完了の処理（引き継いだものを含む）が使用している一時フォルダーの ID */
export function stagingIds(tree: TreeIndex, journal: Journal | null): Set<string> {
  return new Set(
    journalChain(journal).flatMap((j) => (j.type === 'restore' ? findStaging(tree, j) : [])),
  );
}

const q = (n: { title: string }) => `「${n.title || '(無題)'}」`;

/** 一時フォルダーに想定外の内容があり、削除できない */
class StagingError extends Error {
  constructor(detail: string) {
    super(
      `${detail}。必要な項目を格納フォルダーとブックマークバー以外の場所へ移してから「復旧を再試行」を実行してください。一時フォルダーの内容がすべて不要であれば、ブックマークマネージャーで一時フォルダーを削除してから再試行することもできます`,
    );
  }
}

/** 一時フォルダーの位置と直下の構成が記録と一致することを確認する */
function checkStagingFrame(tree: TreeIndex, journal: RestoreJournal, stagingId: string): void {
  if (tree.parentIdOf(stagingId) !== journal.folderId) {
    throw new StagingError('一時フォルダーの位置が記録と異なります');
  }
  const sub = journal.staging;
  const known = new Set<string>(sub ? Object.values(sub) : []);
  const names = new Set<string>(STAGING_SUBFOLDERS);
  for (const child of tree.children(stagingId)) {
    // 作業用フォルダーの ID を記録する前に停止した場合は、名前ごとに一つの空フォルダーだけを認める
    const expected = sub
      ? known.has(child.id)
      : isFolder(child) && names.delete(child.title) && !child.children?.length;
    if (!expected) throw new StagingError(`一時フォルダーに想定外の項目${q(child)}があります`);
  }
}

function walkNodes(nodes: BNode[], visit: (n: BNode) => void): void {
  for (const n of nodes) {
    visit(n);
    walkNodes(n.children ?? [], visit);
  }
}

/** 退避した既存項目が、復元直前のバックアップに記録した内容だけであることを確認する */
function checkOldContents(tree: TreeIndex, journal: RestoreJournal, backup: Backup): void {
  const saved = new Map<string, BackupNode>();
  const collect = (nodes: BackupNode[]) => {
    for (const n of nodes) {
      saved.set(n.key, n);
      if (n.type === 'folder') collect(n.children);
    }
  };
  collect(backup.bookmarkBarChildren);
  collect(backup.workspacesFolderChildren);
  for (const id of [journal.staging?.oldBar, journal.staging?.oldFolder]) {
    walkNodes(id ? tree.children(id) : [], (n) => {
      const s = saved.get(n.id);
      const url = s?.type === 'bookmark' ? s.url : undefined;
      if (!s || s.title !== n.title || url !== n.url) {
        throw new StagingError(
          `一時フォルダーに、復元後に追加または変更された項目${q(n)}があります`,
        );
      }
    });
  }
}

/** Chrome はタイトルの改行などを空白に置き換えて保存する */
const normalizeTitle = (s: string) => s.replace(/[\n\r\t\u2028\u2029]/g, ' ');

/** 復元元の項目から作成したままの内容か（子は含まない） */
function isUnedited(n: BNode, s: BackupNode | undefined): boolean {
  if (!s || normalizeTitle(s.title) !== normalizeTitle(n.title)) return false;
  return s.type === 'folder'
    ? isFolder(n)
    : n.url !== undefined && normalizeUrl(s.url) === normalizeUrl(n.url);
}

/** 復元元を先頭から順に作成した途中の状態と異なるノード（なければ undefined） */
function firstForeign(nodes: BNode[], source: BackupNode[]): BNode | undefined {
  for (const [i, n] of nodes.entries()) {
    const s = source[i];
    if (!isUnedited(n, s)) return n;
    const nested = firstForeign(n.children ?? [], s?.type === 'folder' ? s.children : []);
    if (nested) return nested;
  }
  return undefined;
}

/** 復元元のノードを作成順（親、子、次の兄弟）に並べる。RestoreJournal.createdIds と同じ順序 */
function inCreationOrder(nodes: BackupNode[]): BackupNode[] {
  return nodes.flatMap((n) => (n.type === 'folder' ? [n, ...inCreationOrder(n.children)] : [n]));
}

/** 新規側の一時フォルダーが、この復元で作成した項目だけで、編集もされていないことを確認する */
async function checkNewContents(
  tree: TreeIndex,
  repo: Repository,
  journal: RestoreJournal,
): Promise<void> {
  const sub = journal.staging;
  if (!sub) return;
  const newBar = tree.children(sub.newBar);
  const newFolder = tree.children(sub.newFolder);
  if (newBar.length === 0 && newFolder.length === 0) return;
  const source = await repo.getRestoreSource(journal);
  const barSource = source?.bookmarkBarChildren ?? [];
  const folderSource = source?.workspacesFolderChildren ?? [];
  let foreign: BNode | undefined;
  if (journal.createdIds) {
    const nodes = [...inCreationOrder(barSource), ...inCreationOrder(folderSource)];
    const created = new Map(journal.createdIds.map((id, i) => [id, nodes[i]]));
    walkNodes([...newBar, ...newFolder], (n) => {
      if (!isUnedited(n, created.get(n.id))) foreign ??= n;
    });
  } else {
    // 作成中に停止した場合は ID の記録がないため、復元元の内容と順に照合する
    foreign = firstForeign(newBar, barSource) ?? firstForeign(newFolder, folderSource);
  }
  if (foreign) {
    throw new StagingError(
      `一時フォルダーに、復元の開始後に追加または変更された項目${q(foreign)}があります`,
    );
  }
}

/** コミット後：退避領域を削除する。内容がすべて記録と一致する場合にだけ削除する */
export async function cleanupStaging(
  bookmarks: BookmarksPort,
  repo: Repository,
  journal: RestoreJournal,
): Promise<void> {
  const backup = journal.backupId ? await repo.getBackup(journal.backupId) : undefined;
  const tree = await loadTree(bookmarks);
  const [stagingId] = findStaging(tree, journal);
  if (!stagingId) return;
  checkStagingFrame(tree, journal, stagingId);
  for (const id of [journal.staging?.newBar, journal.staging?.newFolder]) {
    const child = id ? tree.children(id)[0] : undefined;
    if (child) throw new StagingError(`一時フォルダーに想定外の項目${q(child)}があります`);
  }
  if (!backup) throw new StagingError('退避した項目を照合するためのバックアップが見つかりません');
  checkOldContents(tree, journal, backup);
  await bookmarks.removeTree(stagingId);
}

const unrecoverable = (detail: string) =>
  new UserError(
    'RECOVERY_FAILED',
    `中断された復元処理を安全に元へ戻せませんでした（${detail}）。データの消失を避けるため処理を停止しています。格納フォルダー内の「${STAGING_PREFIX}…」フォルダーに退避された項目が残っている場合があります。バックアップファイルを保存したうえで、自動バックアップからの復元などを行ってください。`,
  );

/** コミット前に中断・失敗した復元を元に戻す */
export async function rollbackRestore(
  bookmarks: BookmarksPort,
  repo: Repository,
  journal: RestoreJournal,
): Promise<void> {
  let tree = await loadTree(bookmarks);
  const { barId, folderId } = journal;
  const excludeIds = stagingIds(tree, journal);
  const matchesOriginal = () =>
    sameIds(
      tree.children(barId).map((n) => n.id),
      journal.originalBar,
    ) &&
    sameIds(
      tree
        .children(folderId)
        .filter((n) => !isStagingFolder(n, excludeIds))
        .map((n) => n.id),
      journal.originalFolder,
    );
  const [stagingId, ...others] = findStaging(tree, journal);
  if (!stagingId) {
    // 一時フォルダーの作成前、または削除後に停止した。既存データは元のままのはず
    if (!matchesOriginal()) throw unrecoverable('ブックマークの内容が記録と一致しません');
    return;
  }
  if (others.length > 0) throw unrecoverable('一時フォルダーを特定できません');
  const sub = journal.staging;
  if (sub) {
    const newIds = new Set([...(journal.newBarIds ?? []), ...(journal.newFolderIds ?? [])]);
    const origBar = new Set(journal.originalBar);
    const origFolder = new Set(journal.originalFolder);
    // 1. 本来の位置に移動済みの新規ノードを一時フォルダーへ戻す
    const barAdded = tree.children(barId).filter((n) => !origBar.has(n.id));
    const folderAdded = tree
      .children(folderId)
      .filter((n) => !origFolder.has(n.id) && !isStagingFolder(n, excludeIds));
    if (barAdded.some((n) => !newIds.has(n.id))) {
      throw unrecoverable('バーに想定外の項目があります');
    }
    if (folderAdded.some((n) => !newIds.has(n.id))) {
      throw unrecoverable('格納フォルダーに想定外の項目があります');
    }
    for (const n of barAdded) await bookmarks.move(n.id, { parentId: sub.newBar });
    for (const n of folderAdded) await bookmarks.move(n.id, { parentId: sub.newFolder });
    // 2. 退避した既存ノードを元の順序で戻す
    tree = await loadTree(bookmarks);
    const restoreOriginals = async (ids: string[], parentId: string, holdId: string) => {
      for (const [i, id] of ids.entries()) {
        if (!tree.has(id)) throw unrecoverable('既存の項目が見つかりません');
        const parent = tree.parentIdOf(id);
        if (parent === parentId) continue;
        if (parent !== holdId) throw unrecoverable('既存の項目の位置が記録と一致しません');
        await bookmarks.move(id, { parentId, index: i });
      }
    };
    await restoreOriginals(journal.originalBar, barId, sub.oldBar);
    await restoreOriginals(journal.originalFolder, folderId, sub.oldFolder);
  }
  // 3. 検証してから一時フォルダー（この復元で作成したもののみ）を削除
  tree = await loadTree(bookmarks);
  if (!matchesOriginal()) throw unrecoverable('元に戻した後の並びが記録と一致しません');
  if (sub && [sub.oldBar, sub.oldFolder].some((id) => tree.children(id).length > 0)) {
    throw unrecoverable('退避フォルダーに項目が残っています');
  }
  try {
    checkStagingFrame(tree, journal, stagingId);
    await checkNewContents(tree, repo, journal);
  } catch (e) {
    throw unrecoverable(errorMessage(e));
  }
  try {
    await bookmarks.removeTree(stagingId);
  } catch (e) {
    throw unrecoverable(`一時フォルダーの削除に失敗しました: ${errorMessage(e)}`);
  }
}

export type RestoreRecovery = 'rolled-back' | 'cleaned-up';

export async function recoverRestore(
  bookmarks: BookmarksPort,
  repo: Repository,
  journal: RestoreJournal,
): Promise<RestoreRecovery> {
  if (journal.stage === 'committed') {
    try {
      await cleanupStaging(bookmarks, repo, journal);
    } catch (e) {
      throw new UserError(
        'RECOVERY_FAILED',
        `復元は完了していますが、一時フォルダーの後処理に失敗しました（${errorMessage(e)}）。`,
      );
    }
    await repo.finishRestore(journal);
    return 'cleaned-up';
  }
  await rollbackRestore(bookmarks, repo, journal);
  await repo.abandonRestore(journal);
  return 'rolled-back';
}
