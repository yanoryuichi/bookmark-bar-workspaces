// Chrome API から独立したブックマークツリーの表現と索引。

export interface BNode {
  id: string;
  parentId?: string;
  index?: number;
  title: string;
  url?: string;
  children?: BNode[];
  folderType?: string;
  syncing?: boolean;
  unmodifiable?: string;
}

export const isFolder = (n: BNode): boolean => n.url === undefined;

/** 復元処理で使う一時フォルダーの名前の接頭辞 */
export const STAGING_PREFIX = '__bookmark-bar-workspaces-restore-';
/** 一時フォルダーの直下に作成するフォルダー */
export const STAGING_SUBFOLDERS = ['new-bar', 'new-folder', 'old-bar', 'old-folder'] as const;

export class TreeIndex {
  private readonly byId = new Map<string, BNode>();
  private readonly parentOf = new Map<string, string>();
  readonly roots: BNode[];

  /** `nodes` は chrome.bookmarks.getTree() の戻り値（[ルート]） */
  constructor(nodes: BNode[]) {
    const top = nodes.length === 1 && nodes[0] && !nodes[0].parentId ? nodes[0] : undefined;
    this.roots = top ? (top.children ?? []) : nodes;
    const walk = (n: BNode, parent?: string) => {
      this.byId.set(n.id, n);
      if (parent !== undefined) this.parentOf.set(n.id, parent);
      for (const c of n.children ?? []) walk(c, n.id);
    };
    if (top) walk(top);
    else for (const r of nodes) walk(r);
  }

  get(id: string | undefined): BNode | undefined {
    return id === undefined ? undefined : this.byId.get(id);
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  parentIdOf(id: string): string | undefined {
    return this.parentOf.get(id);
  }

  children(id: string): BNode[] {
    return this.byId.get(id)?.children ?? [];
  }

  isRoot(id: string): boolean {
    return this.roots.some((r) => r.id === id);
  }

  /** ブラウザーが作成したルート（バー、Other bookmarks など） */
  rootOf(id: string): BNode | undefined {
    let cur: string | undefined = id;
    let last: BNode | undefined;
    while (cur !== undefined) {
      const node = this.byId.get(cur);
      if (!node) return undefined;
      if (this.isRoot(cur)) return node;
      last = node;
      cur = this.parentOf.get(cur);
    }
    return last && this.isRoot(last.id) ? last : undefined;
  }

  /** `ancestorId` が `id` の祖先（自身は含まない）か */
  isAncestor(ancestorId: string, id: string): boolean {
    let cur = this.parentOf.get(id);
    while (cur !== undefined) {
      if (cur === ancestorId) return true;
      cur = this.parentOf.get(cur);
    }
    return false;
  }

  /** 自身または祖先が変更不可であるか */
  isUnmodifiable(id: string): boolean {
    let cur: string | undefined = id;
    while (cur !== undefined) {
      const n = this.byId.get(cur);
      if (n?.unmodifiable) return true;
      cur = this.parentOf.get(cur);
    }
    return false;
  }

  /** サブツリー内に変更不可のノードがあるか */
  subtreeHasUnmodifiable(id: string): boolean {
    const n = this.byId.get(id);
    if (!n) return false;
    if (n.unmodifiable) return true;
    return (n.children ?? []).some((c) => this.subtreeHasUnmodifiable(c.id));
  }

  path(id: string): string {
    const parts: string[] = [];
    let cur: string | undefined = id;
    while (cur !== undefined) {
      const n = this.byId.get(cur);
      if (!n) break;
      parts.unshift(n.title || '(無題)');
      if (this.isRoot(cur)) break;
      cur = this.parentOf.get(cur);
    }
    return parts.join(' / ');
  }

  countDescendants(id: string): number {
    let total = 0;
    for (const c of this.children(id)) total += 1 + this.countDescendants(c.id);
    return total;
  }
}

export function findRoots(tree: TreeIndex, folderType: string): BNode[] {
  return tree.roots.filter((r) => r.folderType === folderType);
}

/** folderType を取得できる環境か（Chrome 134 以降） */
export function supportsFolderType(tree: TreeIndex): boolean {
  return tree.roots.length > 0 && tree.roots.every((r) => typeof r.folderType === 'string');
}
