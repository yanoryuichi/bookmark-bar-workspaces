import type { BNode } from '../domain/tree';

/** chrome.bookmarks の必要最小限の抽象 */
export interface BookmarksPort {
  getTree(): Promise<BNode[]>;
  move(id: string, destination: { parentId: string; index?: number }): Promise<BNode>;
  create(details: {
    parentId: string;
    title: string;
    url?: string;
    index?: number;
  }): Promise<BNode>;
  removeTree(id: string): Promise<void>;
}

/** chrome.storage.local の必要最小限の抽象 */
export interface StoragePort {
  get(keys: string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
  /** 値を読み込まずに、保存されているすべてのキーを返す */
  keys(): Promise<string[]>;
}
