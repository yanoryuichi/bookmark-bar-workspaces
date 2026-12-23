import { expect } from 'vitest';
import { WorkspaceService } from '../src/background/service';
import type { LayoutItem, Settings } from '../src/shared/types';
import { FakeBookmarks } from './fakes/fakeBookmarks';
import { FakeStorage } from './fakes/fakeStorage';

/**
 * 切り替え・バックアップ・復元を検証するためのダミーデータ。
 * バー: [Start Page] [Reference] [Utilities] [Tools] [Guides] [Archive] [Task Board] [Issue List] [Team Chat]（Work が選択中）
 * Workspaces: Home(空) / Personal(Reading, Reading List) / Work(空) / Projects(Tools, Reading, Archive, Project Tracker, Team Chat, Design Notes)
 * 管理範囲外: その他のブックマーク/Unrelated, モバイル/Mobile Bookmark
 */
export function buildScenario(firstId = 100) {
  const fake = FakeBookmarks.standard(firstId);
  const BAR = '1';
  const OTHER = '2';
  const ids = {
    startPage: fake.bookmark(BAR, 'Start Page', 'https://example.com/start'),
    reference: fake.folder(BAR, 'Reference'),
    utilities: fake.folder(BAR, 'Utilities'),
    tools: fake.folder(BAR, 'Tools'),
    guides: fake.folder(BAR, 'Guides'),
    archive: fake.folder(BAR, 'Archive'),
    taskBoard: fake.bookmark(BAR, 'Task Board'),
    issueList: fake.bookmark(BAR, 'Issue List'),
    teamChat: fake.bookmark(BAR, 'Team Chat'),
    container: '',
    home: '',
    personal: '',
    work: '',
    projects: '',
    unrelated: '',
  };
  fake.bookmark(ids.reference, 'Reference Index');
  fake.bookmark(ids.utilities, 'Tool Catalog');
  fake.bookmark(ids.tools, 'Work Tools');
  fake.bookmark(ids.guides, 'User Guide');
  fake.bookmark(ids.archive, 'Archived Note');
  ids.unrelated = fake.folder(OTHER, 'Unrelated');
  fake.bookmark(ids.unrelated, 'Keep me');
  ids.container = fake.folder(OTHER, 'Workspaces');
  ids.home = fake.folder(ids.container, 'Home');
  ids.personal = fake.folder(ids.container, 'Personal');
  const personalReading = fake.folder(ids.personal, 'Reading');
  fake.bookmark(personalReading, 'Personal Article');
  fake.bookmark(ids.personal, 'Reading List', 'https://example.org/reading');
  ids.work = fake.folder(ids.container, 'Work');
  ids.projects = fake.folder(ids.container, 'Projects');
  const projectTools = fake.folder(ids.projects, 'Tools');
  fake.bookmark(projectTools, 'Project Tools');
  const projectReading = fake.folder(ids.projects, 'Reading');
  fake.bookmark(projectReading, 'Project Article');
  const projectArchive = fake.folder(ids.projects, 'Archive');
  fake.bookmark(projectArchive, 'Project Archive');
  fake.bookmark(ids.projects, 'Project Tracker');
  fake.bookmark(ids.projects, 'Team Chat');
  fake.bookmark(ids.projects, 'Design Notes');
  fake.bookmark('3', 'Mobile Bookmark');

  const layout: LayoutItem[] = [
    { type: 'common', id: ids.startPage },
    { type: 'common', id: ids.reference },
    { type: 'common', id: ids.utilities },
    { type: 'slot', name: 'Tools' },
    { type: 'slot', name: 'Reading' },
    { type: 'slot', name: 'Guides' },
    { type: 'slot', name: 'Archive' },
  ];

  const storage = FakeStorage.consented();
  let clock = Date.parse('2026-12-18T10:00:00Z');
  let seq = 0;
  const makeService = (st: FakeStorage = storage) =>
    new WorkspaceService({
      bookmarks: fake,
      storage: st,
      now: () => new Date((clock += 1000)),
      newId: () => `op${++seq}`,
    });
  const service = makeService();

  return { fake, storage, service, makeService, ids, layout, BAR, OTHER };
}

export type Scenario = ReturnType<typeof buildScenario>;

/** 初期設定を保存した状態のシナリオ */
export async function configuredScenario(firstId = 100): Promise<Scenario> {
  const s = buildScenario(firstId);
  const res = await s.service.saveSettings({
    bookmarkBarId: s.BAR,
    workspacesFolderId: s.ids.container,
    layout: s.layout,
    activeWorkspaceId: s.ids.work,
  });
  expect(res.saved).toBe(true);
  s.fake.resetCalls();
  return s;
}

export function settingsOf(s: Scenario): Settings {
  const v = s.storage.read<Settings>('settings');
  if (!v) throw new Error('settings not found');
  return v;
}

export async function expectUserError(p: Promise<unknown>, code: string): Promise<Error> {
  try {
    await p;
  } catch (e) {
    expect((e as { code?: string }).code).toBe(code);
    return e as Error;
  }
  throw new Error(`expected UserError ${code}`);
}

/** 停止した処理を待たずに次へ進むための短い待機 */
export const tick = () => new Promise((r) => setTimeout(r, 0));
