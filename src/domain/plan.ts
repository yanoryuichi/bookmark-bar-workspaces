// 切り替えの移動計画（SPEC.md §6.2）。検証済みの状態を前提とする純粋関数。
import type { Settings } from '../shared/types';
import { classifyChildren } from './classify';
import type { TreeIndex } from './tree';

export interface MoveStep {
  id: string;
  fromParentId: string;
  /** 移動直前の（シミュレーション上の）位置 */
  fromIndex: number;
  toParentId: string;
  toIndex: number;
}

export interface SwitchPlan {
  barId: string;
  fromId: string;
  toId: string;
  steps: MoveStep[];
  /** 完了後に期待される各フォルダーの子 ID の並び */
  expected: { bar: string[]; from: string[]; to: string[] };
  /** 切り替え前の各フォルダーの子 ID の並び */
  original: { bar: string[]; from: string[]; to: string[] };
}

export function planSwitch(tree: TreeIndex, settings: Settings, targetId: string): SwitchPlan {
  const barId = settings.bookmarkBarId;
  const fromId = settings.activeWorkspaceId;
  const barChildren = tree.children(barId);
  const targetChildren = tree.children(targetId);

  const bar = barChildren.map((n) => n.id);
  const from = tree.children(fromId).map((n) => n.id);
  const to = targetChildren.map((n) => n.id);
  const original = { bar: [...bar], from: [...from], to: [...to] };
  const steps: MoveStep[] = [];

  const move = (
    id: string,
    src: string[],
    srcId: string,
    dst: string[],
    dstId: string,
    at: number,
  ) => {
    const fromIndex = src.indexOf(id);
    if (fromIndex < 0) throw new Error(`plan: node ${id} not found in source`);
    src.splice(fromIndex, 1);
    dst.splice(at, 0, id);
    steps.push({ id, fromParentId: srcId, fromIndex, toParentId: dstId, toIndex: at });
  };

  // 1. バーの非共通項目を、元の相対順で現在のワークスペースへ
  const barClass = classifyChildren(barChildren, settings.layout);
  for (const child of barChildren) {
    if (barClass.kindOf.get(child.id) === 'common') continue;
    move(child.id, bar, barId, from, fromId, from.length);
  }

  // 2. 固定レイアウトを順に走査し、存在する可変フォルダーを所定の位置へ
  const targetClass = classifyChildren(targetChildren, settings.layout, false);
  let position = 0;
  for (const item of settings.layout) {
    if (item.type === 'common') {
      if (bar.includes(item.id)) position++;
      continue;
    }
    const node = targetClass.slots.get(item.name)?.[0];
    if (!node) continue; // 欠落スロットはスキップ
    move(node.id, to, targetId, bar, barId, position);
    position++;
  }

  // 3. 切り替え先の自由領域を元の相対順でバー末尾へ
  for (const node of targetClass.free) {
    move(node.id, to, targetId, bar, barId, bar.length);
  }

  return { barId, fromId, toId: targetId, steps, expected: { bar, from, to }, original };
}
