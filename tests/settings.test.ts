import { describe, expect, it } from 'vitest';
import { WorkspaceService } from '../src/background/service';
import type { LayoutItem } from '../src/shared/types';
import { FakeBookmarks } from './fakes/fakeBookmarks';
import { FakeStorage } from './fakes/fakeStorage';
import { configuredScenario, expectUserError, settingsOf } from './helpers';

describe('T17 固定レイアウトの再設定・他ワークスペースとの衝突', () => {
  it('可変フォルダーを共通に変更する際、他のワークスペースに同名フォルダーがあれば拒否する', async () => {
    const s = await configuredScenario();
    await s.service.switchWorkspace(s.ids.personal); // バーに Personal の Reading が表示される
    const reading = s.fake.findChild(s.BAR, 'Reading');
    const layout: LayoutItem[] = [
      { type: 'common', id: s.ids.startPage },
      { type: 'common', id: s.ids.reference },
      { type: 'common', id: s.ids.utilities },
      { type: 'common', id: reading },
      { type: 'slot', name: 'Tools' },
      { type: 'slot', name: 'Guides' },
      { type: 'slot', name: 'Archive' },
    ];
    s.fake.resetCalls();
    const before = settingsOf(s);
    const e = await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout,
        acknowledgeWarnings: true,
      }),
      'SETTINGS_INVALID',
    );
    expect(e.message).toContain('Projects');
    expect(settingsOf(s)).toEqual(before);
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('新しいスロットを登録する際、ワークスペース内に同名フォルダーが複数あれば拒否する', async () => {
    const s = await configuredScenario();
    s.fake.folder(s.ids.projects, 'Docs');
    s.fake.folder(s.ids.projects, 'Docs');
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout: [...s.layout, { type: 'slot', name: 'Docs' }],
      }),
      'SETTINGS_INVALID',
    );
  });

  it('共通フォルダーと同じ名前のスロットは設定できない', async () => {
    const s = await configuredScenario();
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout: [...s.layout, { type: 'slot', name: 'Reference' }],
      }),
      'SETTINGS_INVALID',
    );
  });

  it('現在のバーと順序が整合しない場合は保存せず、バーも移動しない', async () => {
    const s = await configuredScenario();
    const reordered: LayoutItem[] = [s.layout[1]!, s.layout[0]!, ...s.layout.slice(2)];
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout: reordered,
      }),
      'SETTINGS_INVALID',
    );
    expect(s.fake.writeCalls()).toEqual([]);
    // ユーザーが先にバーを並べ替えれば保存できる
    s.fake.userMove(s.ids.reference, s.BAR, 0);
    const res = await s.service.saveSettings({
      bookmarkBarId: s.BAR,
      workspacesFolderId: s.ids.container,
      layout: reordered,
    });
    expect(res.saved).toBe(true);
  });

  it('スロットの解除・共通の解除は警告し、確認後に保存して自動バックアップを残す', async () => {
    const s = await configuredScenario();
    const layout = s.layout.filter(
      (l) =>
        !(l.type === 'slot' && l.name === 'Guides') &&
        !(l.type === 'common' && l.id === s.ids.utilities),
    );
    const input = { bookmarkBarId: s.BAR, workspacesFolderId: s.ids.container, layout };
    const first = await s.service.saveSettings(input);
    expect(first.saved).toBe(false);
    expect(first.warnings.join('\n')).toContain('Guides');
    expect(first.warnings.join('\n')).toContain('Utilities');
    expect(await s.service.listBackups()).toEqual([]);
    const second = await s.service.saveSettings({ ...input, acknowledgeWarnings: true });
    expect(second.saved).toBe(true);
    expect(settingsOf(s).layout).toEqual(layout);
    expect((await s.service.listBackups()).map((b) => b.reason)).toEqual(['settings-change']);
    // 所属先は暗黙に変わらない
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('再設定の保存で所属先は暗黙に変わらない（activeWorkspaceId を渡しても無視）', async () => {
    const s = await configuredScenario();
    await s.service.saveSettings({
      bookmarkBarId: s.BAR,
      workspacesFolderId: s.ids.container,
      layout: s.layout,
      activeWorkspaceId: s.ids.home,
    });
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
  });

  it('格納フォルダーを変更するときだけ、確認後に見つからない旧共通項目を外せる', async () => {
    const s = await configuredScenario();
    await s.fake.removeTree(s.ids.startPage);
    await s.fake.move(s.ids.reference, { parentId: s.ids.unrelated });
    const folder = s.fake.folder(s.OTHER, '新しい格納フォルダー');
    const active = s.fake.folder(folder, '新しいワークスペース');
    s.fake.resetCalls();

    const unchangedScope = {
      bookmarkBarId: s.BAR,
      workspacesFolderId: s.ids.container,
      layout: s.layout,
    };
    await expectUserError(s.service.saveSettings(unchangedScope), 'SETTINGS_INVALID');

    const input = { ...unchangedScope, workspacesFolderId: folder, activeWorkspaceId: active };
    const preview = await s.service.saveSettings(input);
    expect(preview.saved).toBe(false);
    expect(preview.missingCommonIds).toEqual([s.ids.startPage, s.ids.reference]);
    expect(preview.warnings.join('\n')).toContain('共通項目 2 件');
    expect(settingsOf(s).workspacesFolderId).toBe(s.ids.container);
    expect(await s.service.listBackups()).toEqual([]);

    await expectUserError(
      s.service.saveSettings({ ...input, acknowledgeWarnings: true }),
      'SETTINGS_INVALID',
    );
    const missing = new Set(preview.missingCommonIds);
    const layout = input.layout.filter((item) => item.type !== 'common' || !missing.has(item.id));
    await expect(
      s.service.saveSettings({ ...input, layout, acknowledgeWarnings: true }),
    ).resolves.toMatchObject({ saved: true });
    expect(settingsOf(s)).toMatchObject({
      workspacesFolderId: folder,
      activeWorkspaceId: active,
      layout,
    });
    expect((await s.service.getStatus()).state).toBe('ready');
    expect(s.fake.parentOf(s.ids.reference)).toBe(s.ids.unrelated);
    expect(s.fake.writeCalls()).toEqual([]);
  });
});

function multiRootFake() {
  const fake = new FakeBookmarks([
    { id: '1', title: 'ブックマーク バー', folderType: 'bookmarks-bar', syncing: false },
    { id: '2', title: 'その他のブックマーク', folderType: 'other', syncing: false },
    { id: '4', title: 'ブックマーク バー', folderType: 'bookmarks-bar', syncing: true },
    { id: '5', title: 'その他のブックマーク', folderType: 'other', syncing: true },
  ]);
  const localWs = fake.folder('2', 'Workspaces');
  const localA = fake.folder(localWs, 'A');
  const accountWs = fake.folder('5', 'Workspaces');
  const accountA = fake.folder(accountWs, 'A');
  fake.folder(accountWs, 'B');
  const accountItem = fake.bookmark('4', 'Account item');
  return { fake, localWs, localA, accountWs, accountA, accountItem };
}

describe('T28 複数ルート、同期区分不一致、変更不可ノード', () => {
  it('同期区分の異なるバーと格納フォルダーの組み合わせは拒否する', async () => {
    const m = multiRootFake();
    const service = new WorkspaceService({ bookmarks: m.fake, storage: FakeStorage.consented() });
    await expectUserError(
      service.saveSettings({
        bookmarkBarId: '4',
        workspacesFolderId: m.localWs,
        layout: [],
        activeWorkspaceId: m.localA,
      }),
      'SETTINGS_INVALID',
    );
    const info = await service.getSetupInfo();
    expect(info.bars.map((b) => b.id)).toEqual(['1', '4']);
    expect(info.containerCandidates['4']?.map((c) => c.id)).toContain(m.accountWs);
    expect(info.containerCandidates['4']?.map((c) => c.id)).not.toContain(m.localWs);
  });

  it('明示したアカウント側の対象のみ操作し、ローカル側には触れない', async () => {
    const m = multiRootFake();
    const localBar = m.fake.bookmark('1', 'Local item');
    const service = new WorkspaceService({ bookmarks: m.fake, storage: FakeStorage.consented() });
    await service.saveSettings({
      bookmarkBarId: '4',
      workspacesFolderId: m.accountWs,
      layout: [],
      activeWorkspaceId: m.accountA,
    });
    const b = m.fake.findChild(m.accountWs, 'B');
    await service.switchWorkspace(b);
    expect(m.fake.parentOf(m.accountItem)).toBe(m.accountA);
    expect(m.fake.parentOf(localBar)).toBe('1');
  });

  it('同期区分が設定時と変わった場合は書き込みを中止する', async () => {
    const m = multiRootFake();
    const storage = FakeStorage.consented();
    const service = new WorkspaceService({ bookmarks: m.fake, storage });
    await service.saveSettings({
      bookmarkBarId: '4',
      workspacesFolderId: m.accountWs,
      layout: [],
      activeWorkspaceId: m.accountA,
    });
    const s = storage.read<{ barSyncing: boolean }>('settings')!;
    storage.data.set('settings', JSON.stringify({ ...s, barSyncing: false }));
    m.fake.resetCalls();
    await expectUserError(
      service.switchWorkspace(m.fake.findChild(m.accountWs, 'B')),
      'INCONSISTENT',
    );
    expect(m.fake.writeCalls()).toEqual([]);
  });

  it('変更不可のノードがバーにあれば切り替えない', async () => {
    const s = await configuredScenario();
    s.fake.setUnmodifiable(s.ids.taskBoard);
    await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('folderType を取得できない環境では推測せず停止する', async () => {
    const fake = new FakeBookmarks([
      { id: '1', title: 'Favorites bar' },
      { id: '2', title: 'Other favorites' },
    ]);
    const ws = fake.folder('2', 'WS');
    const a = fake.folder(ws, 'A');
    const service = new WorkspaceService({ bookmarks: fake, storage: FakeStorage.consented() });
    expect((await service.getStatus()).state).toBe('unsupported');
    expect((await service.getSetupInfo()).supported).toBe(false);
    await expectUserError(
      service.saveSettings({
        bookmarkBarId: '1',
        workspacesFolderId: ws,
        layout: [],
        activeWorkspaceId: a,
      }),
      'UNSUPPORTED',
    );
  });

  it('格納フォルダーをバーの中に指定することはできない', async () => {
    const s = await configuredScenario();
    const inBar = s.fake.folder(s.BAR, 'WS in bar');
    const a = s.fake.folder(inBar, 'A');
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: inBar,
        layout: [],
        activeWorkspaceId: a,
      }),
      'SETTINGS_INVALID',
    );
  });

  it('格納フォルダーの新規候補は直下のフォルダーに限定し、下位階層への設定と復元を拒否する', async () => {
    const s = await configuredScenario();
    const nested = s.fake.folder(s.ids.unrelated, 'Nested');
    const workspace = s.fake.folder(nested, 'A');
    s.fake.bookmark(s.OTHER, 'Top-level bookmark');
    const info = await s.service.getSetupInfo();
    expect(info.containerCandidates[s.BAR]?.map((folder) => folder.id)).toEqual([
      s.ids.unrelated,
      s.ids.container,
    ]);

    const source = { kind: 'file' as const, data: await s.service.exportBackup() };
    s.fake.resetCalls();
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: nested,
        layout: s.layout,
        activeWorkspaceId: workspace,
      }),
      'SETTINGS_INVALID',
    );
    await expectUserError(s.service.previewRestore(source, s.BAR, nested), 'RESTORE_TARGET');
    await expectUserError(s.service.restore(source, s.BAR, nested, true), 'RESTORE_TARGET');
    expect(s.fake.writeCalls()).toEqual([]);
    expect(settingsOf(s).workspacesFolderId).toBe(s.ids.container);
  });

  it('設定済みの格納フォルダーが下位階層にあっても、設定・切り替え・復元に引き続き使える', async () => {
    const s = await configuredScenario();
    await s.fake.move(s.ids.container, { parentId: s.ids.unrelated });
    const info = await s.service.getSetupInfo();
    expect(info.containerCandidates[s.BAR]?.map((folder) => folder.id)).toEqual([
      s.ids.unrelated,
      s.ids.container,
    ]);
    await expect(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout: s.layout,
      }),
    ).resolves.toMatchObject({ saved: true });
    await expect(s.service.switchWorkspace(s.ids.home)).resolves.toEqual({ switched: true });

    const source = { kind: 'file' as const, data: await s.service.exportBackup() };
    await expect(s.service.previewRestore(source, s.BAR, s.ids.container)).resolves.toMatchObject({
      target: { folderId: s.ids.container },
    });
    await expect(s.service.restore(source, s.BAR, s.ids.container, true)).resolves.toMatchObject({
      restored: true,
    });
    expect(settingsOf(s).workspacesFolderId).toBe(s.ids.container);
  });
});
