// chrome.bookmarks の挙動を再現するインメモリ実装。
// - 親子関係とインデックス
// - 同一親内の移動では「取り除く前」のインデックスとして解釈される（Chrome の BookmarkModel::Move と同じ）
// - ID の新規発行、URL の正規化、ルート・変更不可ノードの保護
// - 障害注入（N 回目の呼び出しで失敗 / 停止）
import type { BNode } from '../../src/domain/tree';
import type { BookmarksPort } from '../../src/infrastructure/ports';

interface Node {
  id: string;
  parentId?: string;
  title: string;
  url?: string;
  children?: string[];
  folderType?: string;
  syncing?: boolean;
  unmodifiable?: string;
}

type Method = 'move' | 'create' | 'removeTree' | 'getTree';

interface Fault {
  method: Method;
  /** このメソッドの何回目の呼び出しで発動するか（1 始まり、登録以降の回数） */
  nth: number;
  mode: 'fail' | 'halt';
  count: number;
}

export interface RootSpec {
  id: string;
  title: string;
  folderType?: string;
  syncing?: boolean;
  unmodifiable?: string;
}

export class FakeBookmarks implements BookmarksPort {
  private nodes = new Map<string, Node>();
  private seq: number;
  private faults: Fault[] = [];
  readonly calls: { method: Method; args: unknown[] }[] = [];

  constructor(roots: RootSpec[], firstId = 100) {
    this.seq = firstId;
    this.nodes.set('0', { id: '0', title: '', children: [] });
    for (const r of roots) {
      const node: Node = { id: r.id, parentId: '0', title: r.title, children: [] };
      if (r.folderType !== undefined) node.folderType = r.folderType;
      if (r.syncing !== undefined) node.syncing = r.syncing;
      if (r.unmodifiable) node.unmodifiable = r.unmodifiable;
      this.nodes.set(r.id, node);
      this.nodes.get('0')!.children!.push(r.id);
    }
  }

  /** ローカル側のみの標準的な構成（バー=1, その他=2, モバイル=3） */
  static standard(firstId = 100): FakeBookmarks {
    return new FakeBookmarks(
      [
        { id: '1', title: 'ブックマーク バー', folderType: 'bookmarks-bar', syncing: false },
        { id: '2', title: 'その他のブックマーク', folderType: 'other', syncing: false },
        { id: '3', title: 'モバイルのブックマーク', folderType: 'mobile', syncing: false },
      ],
      firstId,
    );
  }

  // ------------------------------------------------------------ test helpers

  folder(parentId: string, title: string): string {
    return this.insert(parentId, title);
  }

  bookmark(
    parentId: string,
    title: string,
    url = `https://example.com/${encodeURIComponent(title)}`,
  ): string {
    return this.insert(parentId, title, url);
  }

  rename(id: string, title: string): void {
    this.mustGet(id).title = title;
  }

  userEdit(id: string, changes: { title?: string; url?: string }): void {
    Object.assign(this.mustGet(id), changes);
  }

  setUnmodifiable(id: string): void {
    this.mustGet(id).unmodifiable = 'managed';
  }

  /** ユーザー操作の模擬（呼び出し記録に含めない） */
  userMove(id: string, parentId: string, index?: number): void {
    this.doMove(id, parentId, index);
  }

  userRemove(id: string): void {
    this.doRemove(id);
  }

  titles(parentId: string): string[] {
    return this.mustGet(parentId).children!.map((c) => this.mustGet(c).title);
  }

  titlesOf(id: string): string {
    return this.mustGet(id).title;
  }

  childIds(parentId: string): string[] {
    return [...this.mustGet(parentId).children!];
  }

  findChild(parentId: string, title: string): string {
    const id = this.mustGet(parentId).children!.find((c) => this.mustGet(c).title === title);
    if (!id) throw new Error(`child ${title} not found in ${parentId}`);
    return id;
  }

  parentOf(id: string): string | undefined {
    return this.nodes.get(id)?.parentId;
  }

  exists(id: string): boolean {
    return this.nodes.has(id);
  }

  /** ID を含む完全なスナップショット（比較用） */
  snapshot(id = '0'): unknown {
    const n = this.mustGet(id);
    return {
      id: n.id,
      title: n.title,
      url: n.url,
      children: n.children?.map((c) => this.snapshot(c)),
    };
  }

  /** ID を除いた構造（比較用） */
  shape(id: string): unknown {
    const n = this.mustGet(id);
    return n.children
      ? { t: n.title, c: n.children.map((c) => this.shape(c)) }
      : { t: n.title, u: n.url };
  }

  writeCalls(): { method: Method; args: unknown[] }[] {
    return this.calls.filter((c) => c.method !== 'getTree');
  }

  resetCalls(): void {
    this.calls.length = 0;
  }

  /** 登録以降の N 回目の呼び出しで例外を投げる */
  failAt(method: Method, nth: number): void {
    this.faults.push({ method, nth, mode: 'fail', count: 0 });
  }

  /** 登録以降の N 回目の呼び出しで永久に応答しない（Service Worker の停止を模擬） */
  haltAt(method: Method, nth: number): void {
    this.faults.push({ method, nth, mode: 'halt', count: 0 });
  }

  clearFaults(): void {
    this.faults = [];
  }

  // ------------------------------------------------------------ BookmarksPort

  async getTree(): Promise<BNode[]> {
    await this.hook('getTree', []);
    return [this.toBNode('0', 0)];
  }

  async move(id: string, destination: { parentId: string; index?: number }): Promise<BNode> {
    await this.hook('move', [id, destination]);
    this.doMove(id, destination.parentId, destination.index);
    const n = this.mustGet(id);
    return this.toBNode(id, this.mustGet(n.parentId!).children!.indexOf(id));
  }

  async create(details: {
    parentId: string;
    title: string;
    url?: string;
    index?: number;
  }): Promise<BNode> {
    await this.hook('create', [details]);
    const parent = this.nodes.get(details.parentId);
    if (!parent || !parent.children) throw new Error("Can't find parent bookmark for id.");
    if (details.parentId === '0') throw new Error("Can't modify the root bookmark folders.");
    if (this.isUnmodifiable(details.parentId)) throw new Error("Can't modify managed bookmarks.");
    if (
      details.index !== undefined &&
      (details.index < 0 || details.index > parent.children.length)
    ) {
      throw new Error('Index out of bounds.');
    }
    let url: string | undefined;
    if (details.url !== undefined) {
      try {
        url = new URL(details.url).href; // Chrome も URL を正規化して保存する
      } catch {
        throw new Error('Invalid URL.');
      }
    }
    const id = this.insert(details.parentId, details.title, url, details.index);
    return this.toBNode(id, this.mustGet(details.parentId).children!.indexOf(id));
  }

  async removeTree(id: string): Promise<void> {
    await this.hook('removeTree', [id]);
    this.doRemove(id);
  }

  // ------------------------------------------------------------ internals

  private async hook(method: Method, args: unknown[]): Promise<void> {
    this.calls.push({ method, args });
    let triggered: Fault | undefined;
    for (const f of this.faults) {
      if (f.method !== method) continue;
      f.count++;
      if (f.count === f.nth) triggered ??= f;
    }
    if (triggered) {
      if (triggered.mode === 'halt') await new Promise<never>(() => {});
      throw new Error(`injected ${method} failure`);
    }
  }

  private mustGet(id: string): Node {
    const n = this.nodes.get(id);
    if (!n) throw new Error(`Can't find bookmark for id. (${id})`);
    return n;
  }

  private isUnmodifiable(id: string | undefined): boolean {
    let cur = id;
    while (cur !== undefined) {
      const n = this.nodes.get(cur);
      if (n?.unmodifiable) return true;
      cur = n?.parentId;
    }
    return false;
  }

  private insert(parentId: string, title: string, url?: string, index?: number): string {
    const parent = this.mustGet(parentId);
    if (!parent.children) throw new Error('Parent is not a folder.');
    const id = String(this.seq++);
    const node: Node = { id, parentId, title };
    if (url !== undefined) node.url = url;
    else node.children = [];
    this.nodes.set(id, node);
    parent.children.splice(index ?? parent.children.length, 0, id);
    return id;
  }

  private doMove(id: string, parentId: string, index?: number): void {
    const node = this.mustGet(id);
    if (node.parentId === '0' || id === '0')
      throw new Error("Can't modify the root bookmark folders.");
    if (this.isUnmodifiable(id) || this.isUnmodifiable(parentId))
      throw new Error("Can't modify managed bookmarks.");
    const newParent = this.nodes.get(parentId);
    if (!newParent || !newParent.children) throw new Error("Can't find parent bookmark for id.");
    if (parentId === '0') throw new Error("Can't modify the root bookmark folders.");
    for (
      let cur: string | undefined = parentId;
      cur !== undefined;
      cur = this.nodes.get(cur)?.parentId
    ) {
      if (cur === id) throw new Error("Can't move a folder to a child.");
    }
    const oldParent = this.mustGet(node.parentId!);
    const oldIndex = oldParent.children!.indexOf(id);
    let target = index ?? newParent.children.length;
    if (target < 0 || target > newParent.children.length) throw new Error('Index out of bounds.');
    if (oldParent === newParent) {
      if (target === oldIndex || target === oldIndex + 1) return; // no-op
      if (target > oldIndex) target--; // 取り除く前のインデックスとして解釈
    }
    oldParent.children!.splice(oldIndex, 1);
    newParent.children.splice(target, 0, id);
    node.parentId = parentId;
  }

  private doRemove(id: string): void {
    const node = this.mustGet(id);
    if (node.parentId === '0' || id === '0')
      throw new Error("Can't modify the root bookmark folders.");
    if (this.isUnmodifiable(id)) throw new Error("Can't modify managed bookmarks.");
    const parent = this.mustGet(node.parentId!);
    parent.children!.splice(parent.children!.indexOf(id), 1);
    const drop = (nid: string) => {
      const n = this.nodes.get(nid);
      for (const c of n?.children ?? []) drop(c);
      this.nodes.delete(nid);
    };
    drop(id);
  }

  private toBNode(id: string, index: number): BNode {
    const n = this.mustGet(id);
    const out: BNode = { id: n.id, title: n.title, index };
    if (n.parentId !== undefined) out.parentId = n.parentId;
    if (n.url !== undefined) out.url = n.url;
    if (n.folderType !== undefined) out.folderType = n.folderType;
    if (n.syncing !== undefined) out.syncing = n.syncing;
    if (n.unmodifiable !== undefined) out.unmodifiable = n.unmodifiable;
    if (n.children) out.children = n.children.map((c, i) => this.toBNode(c, i));
    return out;
  }
}
