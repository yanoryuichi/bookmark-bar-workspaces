// 分類規則（SPEC.md §5.3）とワークスペース一覧。
import type { LayoutItem, WorkspaceInfo } from '../shared/types';
import { isFolder, STAGING_PREFIX, STAGING_SUBFOLDERS, type BNode, type TreeIndex } from './tree';

export type Kind = 'common' | 'slot' | 'free';

export interface Classification {
  common: BNode[];
  /** スロット名 → 該当フォルダー（通常は0〜1件。2件以上は曖昧） */
  slots: Map<string, BNode[]>;
  free: BNode[];
  kindOf: Map<string, Kind>;
}

export const commonIds = (layout: LayoutItem[]): string[] =>
  layout.flatMap((l) => (l.type === 'common' ? [l.id] : []));

export const slotNames = (layout: LayoutItem[]): string[] =>
  layout.flatMap((l) => (l.type === 'slot' ? [l.name] : []));

/**
 * 1. 共通項目 ID と一致 → 共通
 * 2. フォルダーかつスロット名と完全一致 → 可変フォルダー
 * 3. それ以外 → 自由領域
 * `allowCommon` が false の場合（ワークスペースフォルダー内）は共通判定を行わない。
 */
export function classifyChildren(
  children: BNode[],
  layout: LayoutItem[],
  allowCommon = true,
): Classification {
  const commons = new Set(allowCommon ? commonIds(layout) : []);
  const slots = new Set(slotNames(layout));
  const result: Classification = {
    common: [],
    slots: new Map(),
    free: [],
    kindOf: new Map(),
  };
  for (const child of children) {
    if (commons.has(child.id)) {
      result.common.push(child);
      result.kindOf.set(child.id, 'common');
    } else if (isFolder(child) && slots.has(child.title)) {
      const list = result.slots.get(child.title) ?? [];
      list.push(child);
      result.slots.set(child.title, list);
      result.kindOf.set(child.id, 'slot');
    } else {
      result.free.push(child);
      result.kindOf.set(child.id, 'free');
    }
  }
  return result;
}

export function duplicateSlotNames(c: Classification): string[] {
  return [...c.slots.entries()].filter(([, nodes]) => nodes.length > 1).map(([name]) => name);
}

/**
 * 復元処理の一時フォルダーか。未完了の処理のものは記録した ID（excludeIds）で判定する。
 * 解除後に残ったものや他の PC から同期されたものは記録がないため、名前と内部構造の両方で判定し、
 * 接頭辞が同じだけのユーザーのフォルダーは対象にしない。
 */
export function isStagingFolder(node: BNode, excludeIds?: ReadonlySet<string>): boolean {
  if (excludeIds?.has(node.id)) return true;
  if (!isFolder(node) || !node.title.startsWith(STAGING_PREFIX)) return false;
  return STAGING_SUBFOLDERS.every((name) =>
    node.children?.some((c) => isFolder(c) && c.title === name),
  );
}

/** 格納フォルダー直下の通常フォルダー（一時退避フォルダーを除く）を並び順のまま返す */
export function workspaceNodes(
  tree: TreeIndex,
  containerId: string,
  excludeIds?: ReadonlySet<string>,
): BNode[] {
  return tree.children(containerId).filter((n) => isFolder(n) && !isStagingFolder(n, excludeIds));
}

export function listWorkspaces(
  tree: TreeIndex,
  containerId: string,
  excludeIds?: ReadonlySet<string>,
): WorkspaceInfo[] {
  const nodes = workspaceNodes(tree, containerId, excludeIds);
  const counts = new Map<string, number>();
  for (const n of nodes) counts.set(n.title, (counts.get(n.title) ?? 0) + 1);
  return nodes.map((n, i) => {
    const title = n.title || '(無題)';
    const dup = (counts.get(n.title) ?? 0) > 1;
    return {
      id: n.id,
      title,
      label: dup ? `${title}（${i + 1}番目）` : title,
      empty: (n.children ?? []).length === 0,
    };
  });
}
