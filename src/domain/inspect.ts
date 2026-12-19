// 設定と実際のブックマーク構造の検証（SPEC.md §5.2, §6.1）。
import type { Issue, LayoutItem, Settings } from '../shared/types';
import {
  classifyChildren,
  commonIds,
  duplicateSlotNames,
  isStagingFolder,
  slotNames,
  type Classification,
} from './classify';
import { isFolder, type BNode, type TreeIndex } from './tree';

const q = (s: string) => `「${s || '(無題)'}」`;

export interface RootsCheck {
  issues: Issue[];
  bar?: BNode;
  container?: BNode;
}

/** 対象バーと格納フォルダーの組み合わせを検証する */
export function checkRoots(
  tree: TreeIndex,
  barId: string,
  containerId: string,
  {
    expectedBarSyncing,
    requireDirectContainer = false,
  }: {
    expectedBarSyncing?: boolean;
    requireDirectContainer?: boolean;
  } = {},
): RootsCheck {
  const issues: Issue[] = [];
  const bar = tree.get(barId);
  if (!bar || !tree.isRoot(barId) || bar.folderType !== 'bookmarks-bar') {
    issues.push({
      code: 'BAR_MISSING',
      message: '対象のブックマークバーが見つかりません。設定画面で再設定してください。',
    });
    return { issues };
  }
  if (expectedBarSyncing !== undefined && bar.syncing !== expectedBarSyncing) {
    issues.push({
      code: 'SYNC_MISMATCH',
      message:
        'ブックマークバーの同期区分（アカウント側／ローカル側）が設定時と異なります。設定画面で再設定してください。',
    });
  }
  if (tree.isUnmodifiable(barId)) {
    issues.push({ code: 'UNMODIFIABLE', message: '対象のブックマークバーは変更できません。' });
  }
  const container = tree.get(containerId);
  if (!container || !isFolder(container)) {
    issues.push({
      code: 'CONTAINER_MISSING',
      message: '格納フォルダーが見つかりません。設定画面で格納フォルダーを指定し直してください。',
    });
    return { issues, bar };
  }
  const root = tree.rootOf(containerId);
  if (tree.isRoot(containerId) || !root || root.folderType !== 'other') {
    issues.push({
      code: 'CONTAINER_INVALID',
      message: `格納フォルダー${q(container.title)}は「その他のブックマーク（Other bookmarks）」配下の通常フォルダーである必要があります。`,
    });
  } else if (root.syncing !== bar.syncing) {
    issues.push({
      code: 'SYNC_MISMATCH',
      message: `格納フォルダー${q(container.title)}とブックマークバーの同期区分（アカウント側／ローカル側）が異なります。`,
    });
  } else if (requireDirectContainer && tree.parentIdOf(containerId) !== root.id) {
    issues.push({
      code: 'CONTAINER_INVALID',
      message: `格納フォルダー${q(container.title)}は「その他のブックマーク」の直下に置いてください。`,
    });
  }
  if (tree.isAncestor(barId, containerId)) {
    issues.push({
      code: 'CONTAINER_INVALID',
      message: '格納フォルダーをブックマークバーの中に置くことはできません。',
    });
  }
  if (tree.isUnmodifiable(containerId)) {
    issues.push({ code: 'UNMODIFIABLE', message: '格納フォルダーは変更できません。' });
  }
  return { issues, bar, container };
}

/** レイアウト定義そのものの妥当性 */
export function checkLayoutShape(layout: LayoutItem[]): Issue[] {
  const issues: Issue[] = [];
  const ids = commonIds(layout);
  const names = slotNames(layout);
  if (new Set(ids).size !== ids.length) {
    issues.push({ code: 'LAYOUT_INVALID', message: '同じ共通項目がレイアウトに重複しています。' });
  }
  if (new Set(names).size !== names.length) {
    issues.push({
      code: 'LAYOUT_INVALID',
      message: '同じフォルダー名に複数の表示位置が指定されています。',
    });
  }
  if (names.some((n) => n.length === 0)) {
    issues.push({ code: 'LAYOUT_INVALID', message: '表示位置を指定するフォルダー名が空です。' });
  }
  return issues;
}

/**
 * 自由領域に新しく作られた可変フォルダー：最後の共通項目より後ろで、
 * かつ自由領域の項目より後ろにあるもの。次回の切り替えで所定の位置に移るため順序検証の対象外とする。
 */
function trailingSlotIds(children: BNode[], c: Classification): Set<string> {
  let lastCommon = -1;
  children.forEach((n, i) => {
    if (c.kindOf.get(n.id) === 'common') lastCommon = i;
  });
  const exempt = new Set<string>();
  let seenFree = false;
  for (const n of children.slice(lastCommon + 1)) {
    const kind = c.kindOf.get(n.id);
    if (kind === 'free') seenFree = true;
    else if (kind === 'slot' && seenFree) exempt.add(n.id);
  }
  return exempt;
}

/**
 * 固定レイアウト領域の実在項目が設定された相対順に並んでいるか。
 * 自由領域の項目が途中に挟まっていてもエラーにしない。
 */
export function checkFixedOrder(
  children: BNode[],
  layout: LayoutItem[],
  c: Classification,
): Issue[] {
  const position = new Map<string, number>();
  layout.forEach((l, i) => position.set(l.type === 'common' ? `c:${l.id}` : `s:${l.name}`, i));
  const exempt = trailingSlotIds(children, c);
  let last = -1;
  for (const child of children) {
    if (exempt.has(child.id)) continue;
    const kind = c.kindOf.get(child.id);
    const key =
      kind === 'common' ? `c:${child.id}` : kind === 'slot' ? `s:${child.title}` : undefined;
    if (key === undefined) continue;
    const pos = position.get(key);
    if (pos === undefined) continue;
    if (pos < last) {
      return [
        {
          code: 'ORDER_MISMATCH',
          message: `ブックマークバーの${q(child.title)}の位置が基本レイアウトの順序と一致しません。標準のブックマークマネージャーで並べ直すか、設定画面で基本レイアウトを再設定してください。`,
        },
      ];
    }
    last = pos;
  }
  return [];
}

export interface BarCheck {
  issues: Issue[];
  classification: Classification;
}

/** バー直下の構造（共通項目、重複スロット、順序、変更可能性） */
export function checkBar(tree: TreeIndex, barId: string, layout: LayoutItem[]): BarCheck {
  const issues: Issue[] = [];
  const children = tree.children(barId);
  const c = classifyChildren(children, layout);
  const present = new Set(c.common.map((n) => n.id));
  for (const id of commonIds(layout)) {
    if (present.has(id)) continue;
    const node = tree.get(id);
    issues.push({
      code: 'COMMON_MISSING',
      message: node
        ? `共通項目${q(node.title)}がブックマークバーの直下にありません。元に戻すか、「ブックマークバー」タブで基本項目から外してください。`
        : '共通項目の一つが削除されています。「ブックマークバー」タブで基本項目から外してください。',
    });
  }
  for (const name of duplicateSlotNames(c)) {
    issues.push({
      code: 'SLOT_DUPLICATE',
      message: `ブックマークバーに、表示位置を指定したフォルダー${q(name)}が複数あります。どちらか一方の名前を変更するか移動してください。`,
    });
  }
  issues.push(...checkFixedOrder(children, layout, c));
  for (const child of children) {
    if (c.kindOf.get(child.id) !== 'common' && tree.isUnmodifiable(child.id)) {
      issues.push({
        code: 'UNMODIFIABLE',
        message: `${q(child.title)}は管理ポリシーなどにより移動できません。`,
      });
    }
  }
  return { issues, classification: c };
}

export interface InspectOptions {
  /** 所属先として検証するワークスペース（再指定時）。省略時は設定値 */
  activeId?: string;
  excludeIds?: ReadonlySet<string>;
  /** requiresReassign フラグを無視する（再指定の検証用） */
  ignoreReassignFlag?: boolean;
}

export interface Inspection {
  issues: Issue[];
  bar?: BNode;
  container?: BNode;
  active?: BNode;
  classification?: Classification;
}

/** 現在の構成全体を検証する。issues が空なら通常操作が可能 */
export function inspect(
  tree: TreeIndex,
  settings: Settings,
  opts: InspectOptions = {},
): Inspection {
  const roots = checkRoots(tree, settings.bookmarkBarId, settings.workspacesFolderId, {
    expectedBarSyncing: settings.barSyncing,
  });
  const issues = [...roots.issues];
  const result: Inspection = { issues, bar: roots.bar, container: roots.container };
  if (!roots.bar || !roots.container) return result;

  issues.push(...checkLayoutShape(settings.layout));

  const activeId = opts.activeId ?? settings.activeWorkspaceId;
  const active = tree.get(activeId);
  const name = settings.lastKnownActiveName ?? '';
  if (
    !active ||
    !isFolder(active) ||
    tree.parentIdOf(activeId) !== roots.container.id ||
    isStagingFolder(active, opts.excludeIds)
  ) {
    issues.push({
      code: 'ACTIVE_MISSING',
      message: `選択中のワークスペース${name ? q(name) : ''}が格納フォルダー内に見つかりません。現在のブックマークバーの所属ワークスペースを「再指定」で確認してください。`,
    });
  } else {
    result.active = active;
    if ((active.children ?? []).length > 0) {
      issues.push({
        code: 'ACTIVE_NOT_EMPTY',
        message: `選択中のワークスペースフォルダー${q(active.title)}が空ではありません。別の PC での切り替えが同期された、またはフォルダーに直接項目が追加された可能性があります。実際のバーの所属先を確認して「再指定」するか、手動で整理してください。`,
      });
    }
  }

  const bar = checkBar(tree, roots.bar.id, settings.layout);
  issues.push(...bar.issues);
  result.classification = bar.classification;

  if (settings.requiresReassign && !opts.ignoreReassignFlag) {
    issues.push({
      code: 'REQUIRES_REASSIGN',
      message:
        '復元などにより所属先が未確認です。設定画面の「ワークスペース」タブで「ワークスペースを指定しなおす」を開いてください。',
    });
  }
  return result;
}

/** 切り替え先ワークスペースの検証 */
export function checkTarget(
  tree: TreeIndex,
  settings: Settings,
  targetId: string,
  excludeIds?: ReadonlySet<string>,
): { issues: Issue[]; classification?: Classification } {
  const target = tree.get(targetId);
  if (
    !target ||
    !isFolder(target) ||
    tree.parentIdOf(targetId) !== settings.workspacesFolderId ||
    isStagingFolder(target, excludeIds)
  ) {
    return {
      issues: [
        {
          code: 'TARGET_MISSING',
          message: '切り替え先のワークスペースが見つかりません。一覧を開き直してください。',
        },
      ],
    };
  }
  const issues: Issue[] = [];
  const c = classifyChildren(target.children ?? [], settings.layout, false);
  for (const name of duplicateSlotNames(c)) {
    issues.push({
      code: 'SLOT_DUPLICATE',
      message: `ワークスペース${q(target.title)}に、表示位置を指定したフォルダー${q(name)}が複数あります。どちらか一方の名前を変更するか移動してください。`,
    });
  }
  for (const child of target.children ?? []) {
    if (tree.isUnmodifiable(child.id)) {
      issues.push({ code: 'UNMODIFIABLE', message: `${q(child.title)}は移動できません。` });
    }
  }
  return { issues, classification: c };
}
