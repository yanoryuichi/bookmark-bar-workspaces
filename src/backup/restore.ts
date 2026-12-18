// リストア（SPEC.md §8.5, §8.6）。
// 既存の内容は直ちに削除せず、格納フォルダー内の一時フォルダーに退避する。
// 新しいツリーも一時フォルダー内に構築し、差し替え・検証・コミットの後にだけ退避分を削除する。
import { isStagingFolder } from '../domain/classify';
import { isFolder, STAGING_PREFIX, type TreeIndex } from '../domain/tree';
import { loadTree } from '../background/switch';
import type { BookmarksPort } from '../infrastructure/ports';
import type { Repository, RestoreJournal } from '../infrastructure/repository';
import { UserError, errorMessage } from '../shared/errors';
import type { Backup, BackupNode, RestorePreview, Settings } from '../shared/types';
import { countNodes, shapeOf, shapeOfTree } from './format';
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
    warnings.push('バックアップに設定が含まれていないため、復元後に初期設定が必要です。');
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
        .filter((n) => !isStagingFolder(n))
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
  j = { ...j, stage: 'swapping', newBarIds, newFolderIds, newSettings };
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
  const folderChildren = after.children(folderId).filter((n) => !isStagingFolder(n));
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

/** コミット後：退避領域を削除する。新規側の一時フォルダーが空であることを確認してから削除する */
export async function cleanupStaging(
  bookmarks: BookmarksPort,
  journal: RestoreJournal,
): Promise<void> {
  const tree = await loadTree(bookmarks);
  const stagingId = journal.stagingId ?? findStaging(tree, journal);
  if (!stagingId || !tree.has(stagingId)) return;
  if (tree.parentIdOf(stagingId) !== journal.folderId) {
    throw new Error('一時フォルダーの位置が記録と異なります');
  }
  const sub = journal.staging;
  if (sub) {
    for (const id of [sub.newBar, sub.newFolder]) {
      if (tree.children(id).length > 0) throw new Error('一時フォルダーに想定外の項目があります');
    }
  }
  await bookmarks.removeTree(stagingId);
}

function findStaging(tree: TreeIndex, journal: RestoreJournal): string | undefined {
  return tree
    .children(journal.folderId)
    .find((n) => isFolder(n) && n.title === journal.stagingTitle)?.id;
}

const unrecoverable = (detail: string) =>
  new UserError(
    'RECOVERY_FAILED',
    `中断された復元処理を安全に元へ戻せませんでした（${detail}）。データの消失を避けるため処理を停止しています。格納フォルダー内の「${STAGING_PREFIX}…」フォルダーに退避された項目が残っている場合があります。バックアップファイルを保存したうえで、自動バックアップからの復元などを行ってください。`,
  );

/** コミット前に中断・失敗した復元を元に戻す */
export async function rollbackRestore(
  bookmarks: BookmarksPort,
  journal: RestoreJournal,
): Promise<void> {
  let tree = await loadTree(bookmarks);
  const { barId, folderId } = journal;
  const stagingId = journal.stagingId ?? findStaging(tree, journal);
  if (!stagingId || !tree.has(stagingId)) {
    // 一時フォルダーの作成前に停止した。既存データは未変更のはず
    const barNow = tree.children(barId).map((n) => n.id);
    if (!sameIds(barNow, journal.originalBar))
      throw unrecoverable('バーの内容が記録と一致しません');
    return;
  }
  const sub = journal.staging;
  if (sub) {
    const newIds = new Set([...(journal.newBarIds ?? []), ...(journal.newFolderIds ?? [])]);
    const origBar = new Set(journal.originalBar);
    const origFolder = new Set(journal.originalFolder);
    // 1. 本来の位置に移動済みの新規ノードを一時フォルダーへ戻す
    for (const child of tree.children(barId)) {
      if (origBar.has(child.id)) continue;
      if (!newIds.has(child.id)) throw unrecoverable('バーに想定外の項目があります');
      await bookmarks.move(child.id, { parentId: sub.newBar });
    }
    for (const child of tree.children(folderId)) {
      if (origFolder.has(child.id) || isStagingFolder(child)) continue;
      if (!newIds.has(child.id)) throw unrecoverable('格納フォルダーに想定外の項目があります');
      await bookmarks.move(child.id, { parentId: sub.newFolder });
    }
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
    tree = await loadTree(bookmarks);
    if (tree.children(sub.oldBar).length > 0 || tree.children(sub.oldFolder).length > 0) {
      throw unrecoverable('退避フォルダーに項目が残っています');
    }
  } else if (
    tree
      .children(stagingId)
      .some(
        (n) =>
          !isFolder(n) || !['new-bar', 'new-folder', 'old-bar', 'old-folder'].includes(n.title),
      )
  ) {
    throw unrecoverable('一時フォルダーの内容が想定と異なります');
  }
  // 3. 検証してから一時フォルダー（新規作成分のみ）を削除
  const barNow = tree.children(barId).map((n) => n.id);
  const folderNow = tree
    .children(folderId)
    .filter((n) => !isStagingFolder(n))
    .map((n) => n.id);
  if (!sameIds(barNow, journal.originalBar) || !sameIds(folderNow, journal.originalFolder)) {
    throw unrecoverable('元に戻した後の並びが記録と一致しません');
  }
  if (sub) {
    const t = await loadTree(bookmarks);
    for (const id of [sub.oldBar, sub.oldFolder]) {
      if (t.children(id).length > 0) throw unrecoverable('退避フォルダーに項目が残っています');
    }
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
      await cleanupStaging(bookmarks, journal);
    } catch (e) {
      throw new UserError(
        'RECOVERY_FAILED',
        `復元は完了していますが、一時フォルダーの後処理に失敗しました（${errorMessage(e)}）。「復旧を再試行」を実行してください。`,
      );
    }
    await repo.clearJournal();
    return 'cleaned-up';
  }
  await rollbackRestore(bookmarks, journal);
  await repo.clearJournal();
  return 'rolled-back';
}
