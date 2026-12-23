// 実ブラウザー用のアダプター。Service Worker からのみ使用する。
import type { BNode } from '../domain/tree';
import type { BookmarksPort, StoragePort } from './ports';

export const chromeBookmarks: BookmarksPort = {
  getTree: () => chrome.bookmarks.getTree() as Promise<BNode[]>,
  move: (id, destination) => chrome.bookmarks.move(id, destination) as Promise<BNode>,
  create: (details) => chrome.bookmarks.create(details) as Promise<BNode>,
  removeTree: (id) => chrome.bookmarks.removeTree(id),
};

export const chromeStorage: StoragePort = {
  get: (keys) => chrome.storage.local.get(keys),
  set: (items) => chrome.storage.local.set(items),
  remove: (keys) => chrome.storage.local.remove(keys),
  keys: () => chrome.storage.local.getKeys(),
};
