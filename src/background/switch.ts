// 切り替えの実行・ロールバック・中断からの復旧（SPEC.md §6.2, §9.2, §9.3）。
import type { SwitchPlan } from '../domain/plan';
import { TreeIndex } from '../domain/tree';
import type { BookmarksPort } from '../infrastructure/ports';
import type { Repository, SwitchJournal } from '../infrastructure/repository';
import { UserError, errorMessage } from '../shared/errors';

const sameIds = (a: string[], b: string[]) =>
  a.length === b.length && a.every((v, i) => v === b[i]);
const childIds = (tree: TreeIndex, id: string) => tree.children(id).map((n) => n.id);

export async function loadTree(bookmarks: BookmarksPort): Promise<TreeIndex> {
  return new TreeIndex(await bookmarks.getTree());
}

/** 完了後の状態が計画どおりか */
export function matchesExpected(tree: TreeIndex, plan: SwitchPlan): boolean {
  return (
    sameIds(childIds(tree, plan.barId), plan.expected.bar) &&
    sameIds(childIds(tree, plan.fromId), plan.expected.from) &&
    sameIds(childIds(tree, plan.toId), plan.expected.to)
  );
}

export function matchesOriginal(tree: TreeIndex, plan: SwitchPlan): boolean {
  return (
    sameIds(childIds(tree, plan.barId), plan.original.bar) &&
    sameIds(childIds(tree, plan.fromId), plan.original.from) &&
    sameIds(childIds(tree, plan.toId), plan.original.to)
  );
}

/** 計画に従って逐次 move する。位置が想定と異なれば例外を投げる */
export async function executePlan(bookmarks: BookmarksPort, plan: SwitchPlan): Promise<void> {
  for (const step of plan.steps) {
    const moved = await bookmarks.move(step.id, { parentId: step.toParentId, index: step.toIndex });
    if (
      moved.parentId !== step.toParentId ||
      (moved.index !== undefined && moved.index !== step.toIndex)
    ) {
      throw new Error(
        '移動後の位置が想定と異なります（処理中に外部から変更された可能性があります）',
      );
    }
  }
}

const unrecoverable = (detail: string) =>
  new UserError(
    'RECOVERY_FAILED',
    `中断された切り替えを安全に復旧できませんでした（${detail}）。ブックマークを推測で変更することは避け、処理を停止しています。設定画面で状況を確認し、自動バックアップからの復元などを行ってください。`,
  );

/**
 * 実際のツリーとジャーナルを照合して進捗を求める。
 * 各ノードは切り替え中に一度だけ移動するため、移動先の親にあれば完了とみなす。
 * 完了済みの手順は先頭からの連続（prefix）でなければならない。
 */
export function progressOf(tree: TreeIndex, plan: SwitchPlan): number {
  let done = 0;
  for (const step of plan.steps) {
    if (!tree.has(step.id)) throw unrecoverable('移動対象のブックマークが見つかりません');
    if (tree.parentIdOf(step.id) === step.toParentId) done++;
    else break;
  }
  for (const step of plan.steps.slice(done)) {
    const parent = tree.parentIdOf(step.id);
    if (!tree.has(step.id)) throw unrecoverable('移動対象のブックマークが見つかりません');
    if (parent !== step.fromParentId) throw unrecoverable('移動対象の位置が記録と一致しません');
  }
  return done;
}

/** 完了済みの移動を逆順に取り消す */
export async function rollback(
  bookmarks: BookmarksPort,
  plan: SwitchPlan,
  done: number,
): Promise<void> {
  for (let i = done - 1; i >= 0; i--) {
    const step = plan.steps[i];
    if (!step) continue;
    await bookmarks.move(step.id, { parentId: step.fromParentId, index: step.fromIndex });
  }
}

export type SwitchRecovery = 'rolled-back' | 'rolled-forward' | 'cleared';

/**
 * 未完了の切り替えジャーナルを解決する。
 * - コミット済み: ジャーナルを解消するだけ
 * - 全移動完了かつ計画どおり: ロールフォワード（コミット）
 * - それ以外: ロールバックして元の状態を検証
 * 安全に判断できない場合は UserError（RECOVERY_FAILED）を投げ、ジャーナルを残す。
 */
export async function recoverSwitch(
  bookmarks: BookmarksPort,
  repo: Repository,
  journal: SwitchJournal,
): Promise<SwitchRecovery> {
  if (journal.stage === 'committed') {
    await repo.clearJournal();
    return 'cleared';
  }
  const settings = await repo.getSettings();
  const tree = await loadTree(bookmarks);
  const { plan } = journal;
  const done = progressOf(tree, plan);

  if (done === plan.steps.length) {
    if (!matchesExpected(tree, plan)) throw unrecoverable('移動後の並び順が計画と一致しません');
    if (settings?.activeWorkspaceId !== journal.newSettings.activeWorkspaceId) {
      await repo.commit(journal.newSettings, { ...journal, stage: 'committed' });
    }
    await repo.clearJournal();
    return 'rolled-forward';
  }

  try {
    await rollback(bookmarks, plan, done);
  } catch (e) {
    throw unrecoverable(`元に戻す移動に失敗しました: ${errorMessage(e)}`);
  }
  const after = await loadTree(bookmarks);
  if (!matchesOriginal(after, plan))
    throw unrecoverable('元に戻した後の並び順が記録と一致しません');
  await repo.clearJournal();
  return 'rolled-back';
}
