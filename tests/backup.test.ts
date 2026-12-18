import { describe, expect, it } from 'vitest';
import { parseBackup } from '../src/backup/format';
import { WorkspaceService } from '../src/background/service';
import type { Backup } from '../src/shared/types';
import { buildScenario, configuredScenario, expectUserError, settingsOf } from './helpers';

describe('T18 自動バックアップ', () => {
  it('変更前の状態が保存され、最大5世代に整理される', async () => {
    const s = await configuredScenario();
    const order = [
      s.ids.projects,
      s.ids.personal,
      s.ids.home,
      s.ids.work,
      s.ids.projects,
      s.ids.personal,
      s.ids.work,
    ];
    let barBeforeLast: unknown;
    for (const [i, id] of order.entries()) {
      if (i === order.length - 1) barBeforeLast = s.fake.shape(s.BAR);
      await s.service.switchWorkspace(id);
    }
    const list = await s.service.listBackups();
    expect(list).toHaveLength(5);
    expect(list.every((b) => b.reason === 'switch')).toBe(true);
    // 新しい順
    const times = list.map((b) => Date.parse(b.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(list[0]?.operation).toEqual({ from: 'Personal', to: 'Work' });
    // 整理された世代の実データも削除されている
    const keys = [...s.storage.data.keys()].filter((k) => k.startsWith('backup:'));
    expect(keys).toHaveLength(5);
    // 最新のバックアップは直前（Personal 表示中）の状態
    const latest = await s.service.getAutoBackup(list[0]!.id);
    expect(latest.configurationStatus).toBe('valid');
    expect(latest.bookmarkBarChildren.map((n) => n.title)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Reading',
      'Reading List',
    ]);
    expect(barBeforeLast).toBeDefined();
  });

  it('個別削除ができる', async () => {
    const s = await configuredScenario();
    await s.service.switchWorkspace(s.ids.projects);
    const [b] = await s.service.listBackups();
    expect(await s.service.deleteBackup(b!.id)).toEqual({ deleted: true });
    expect(await s.service.listBackups()).toEqual([]);
  });
});

describe('T19 自動バックアップ保存失敗', () => {
  it('ブックマークを書き換えず、容量不足を案内する', async () => {
    const s = await configuredScenario();
    s.storage.failSet((items) => Object.keys(items).some((k) => k.startsWith('backup:')));
    const before = s.fake.snapshot();
    const e = await expectUserError(s.service.switchWorkspace(s.ids.projects), 'STORAGE_QUOTA');
    expect(e.message).toContain('容量');
    expect(s.fake.writeCalls()).toEqual([]);
    expect(s.fake.snapshot()).toEqual(before);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
    expect(s.storage.read('journal')).toBeUndefined();
  });

  it('再指定・設定変更でもバックアップに失敗したら変更しない', async () => {
    const s = await configuredScenario();
    s.storage.failSet((items) => Object.keys(items).some((k) => k.startsWith('backup:')));
    await expectUserError(s.service.reassign(s.ids.home), 'STORAGE_QUOTA');
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
  });
});

describe('T20 JSON のバックアップと復元', () => {
  it('階層・URL・順序・設定・所属先を復元し、新旧 ID を正しく対応付ける', async () => {
    const s = await configuredScenario();
    await s.service.switchWorkspace(s.ids.projects);
    const exported = JSON.parse(JSON.stringify(await s.service.exportBackup())) as Backup;
    expect(exported.reason).toBe('manual');
    expect(exported.configurationStatus).toBe('valid');
    const barShape = s.fake.shape(s.BAR);
    const containerShape = s.fake.shape(s.ids.container);

    // 破壊的な変更を加える
    s.fake.userRemove(s.ids.personal);
    s.fake.userRemove(s.fake.findChild(s.BAR, 'Design Notes'));
    s.fake.rename(s.ids.reference, 'changed');
    s.fake.bookmark(s.ids.projects, 'garbage');

    const preview = await s.service.previewRestore(
      { kind: 'file', data: exported },
      s.BAR,
      s.ids.container,
    );
    expect(preview.settingsPlan).toBe('apply');
    expect(preview.backup.activeName).toBe('Projects');
    await expectUserError(
      s.service.restore({ kind: 'file', data: exported }, s.BAR, s.ids.container, false),
      'NOT_CONFIRMED',
    );

    const res = await s.service.restore(
      { kind: 'file', data: exported },
      s.BAR,
      s.ids.container,
      true,
    );
    expect(res).toEqual({ restored: true, settingsPlan: 'apply' });
    expect(s.fake.shape(s.BAR)).toEqual(barShape);
    expect(s.fake.shape(s.ids.container)).toEqual(containerShape);
    // 一時領域は残らない
    expect(s.fake.titles(s.ids.container).some((t) => t.startsWith('__'))).toBe(false);
    expect(s.storage.read('journal')).toBeUndefined();

    // 設定の ID が復元先の実 ID に更新されている
    const st = settingsOf(s);
    const barIds = s.fake.childIds(s.BAR);
    expect(
      st.layout.filter((l) => l.type === 'common').map((l) => (l as { id: string }).id),
    ).toEqual(barIds.slice(0, 3));
    expect(st.activeWorkspaceId).toBe(s.fake.findChild(s.ids.container, 'Projects'));
    expect(st.activeWorkspaceId).not.toBe(s.ids.projects);
    expect(st.bookmarkBarId).toBe(s.BAR);
    expect(st.workspacesFolderId).toBe(s.ids.container);

    // 直前バックアップが作成されている
    expect((await s.service.listBackups())[0]?.reason).toBe('pre-restore');
    // 復元後も通常どおり切り替えられる
    expect((await s.service.getStatus()).state).toBe('ready');
    await s.service.switchWorkspace(s.fake.findChild(s.ids.container, 'Work'));
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Guides',
      'Archive',
      'Task Board',
      'Issue List',
      'Team Chat',
    ]);
  });

  it('自動バックアップから復元できる', async () => {
    const s = await configuredScenario();
    const shape = s.fake.shape(s.BAR);
    await s.service.switchWorkspace(s.ids.projects);
    const [b] = await s.service.listBackups();
    await s.service.restore({ kind: 'auto', id: b!.id }, s.BAR, s.ids.container, true);
    expect(s.fake.shape(s.BAR)).toEqual(shape);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.fake.findChild(s.ids.container, 'Work'));
  });
});

describe('T21 不正なバックアップ・未知のバージョン', () => {
  const mutate = async (fn: (b: Record<string, unknown>) => void) => {
    const s = await configuredScenario();
    const b = JSON.parse(JSON.stringify(await s.service.exportBackup())) as Record<string, unknown>;
    fn(b);
    return { s, b };
  };

  it.each([
    ['形式識別子', (b: Record<string, unknown>) => (b.format = 'other'), 'BACKUP_INVALID'],
    [
      '未知のバージョン',
      (b: Record<string, unknown>) => (b.schemaVersion = 2),
      'BACKUP_UNSUPPORTED',
    ],
    [
      '参照キーの重複',
      (b: Record<string, unknown>) => {
        const bar = b.bookmarkBarChildren as { key: string }[];
        bar[1]!.key = bar[0]!.key;
      },
      'BACKUP_INVALID',
    ],
    [
      '不正な URL',
      (b: Record<string, unknown>) => {
        (b.bookmarkBarChildren as { url?: string }[])[0]!.url = 'not a url';
      },
      'BACKUP_INVALID',
    ],
    [
      '設定からの参照切れ',
      (b: Record<string, unknown>) => {
        (b.settings as { activeWorkspaceId: string }).activeWorkspaceId = 'nope';
      },
      'BACKUP_INVALID',
    ],
    [
      'ノード種別',
      (b: Record<string, unknown>) => {
        (b.workspacesFolderChildren as { type: string }[])[0]!.type = 'separator';
      },
      'BACKUP_INVALID',
    ],
  ])('%s が不正なら復元前に拒否し、既存データを変更しない', async (_name, fn, code) => {
    const { s, b } = await mutate(fn);
    const before = s.fake.snapshot();
    await expectUserError(
      s.service.previewRestore({ kind: 'file', data: b }, s.BAR, s.ids.container),
      code,
    );
    await expectUserError(
      s.service.restore({ kind: 'file', data: b }, s.BAR, s.ids.container, true),
      code,
    );
    expect(s.fake.writeCalls()).toEqual([]);
    expect(s.fake.snapshot()).toEqual(before);
  });

  it('JSON オブジェクト以外は拒否する', () => {
    expect(() => parseBackup('text')).toThrow();
    expect(() => parseBackup(null)).toThrow();
    expect(() => parseBackup([])).toThrow();
  });
});

describe('T22 別の ID を持つ復元先', () => {
  it('元 ID を直接利用せず、明示した対象に復元する', async () => {
    const a = await configuredScenario();
    await a.service.switchWorkspace(a.ids.personal);
    const backup = JSON.parse(JSON.stringify(await a.service.exportBackup())) as Backup;

    // 別 PC・再インストール後を模擬：ID 体系の異なる環境で、設定なし
    const b = buildScenario(5000);
    const target = b.fake.folder(b.OTHER, 'Restored Workspaces');
    const unrelated = b.fake.snapshot(b.ids.container);
    const preview = await b.service.previewRestore({ kind: 'file', data: backup }, b.BAR, target);
    expect(preview.target.folderPath).toContain('Restored Workspaces');
    await b.service.restore({ kind: 'file', data: backup }, b.BAR, target, true);

    expect(b.fake.titles(b.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Reading',
      'Reading List',
    ]);
    expect(b.fake.titles(target)).toEqual(['Home', 'Personal', 'Work', 'Projects']);
    // 指定外の既存フォルダー（元の Workspaces）は変更しない
    expect(b.fake.snapshot(b.ids.container)).toEqual(unrelated);
    const st = settingsOf(b);
    expect(st.workspacesFolderId).toBe(target);
    expect(st.activeWorkspaceId).toBe(b.fake.findChild(target, 'Personal'));
    expect(Number(st.activeWorkspaceId)).toBeGreaterThanOrEqual(5000);
    expect((await b.service.getStatus()).state).toBe('ready');
  });
});

describe('T23 管理範囲外のブックマーク（復元）', () => {
  it('復元の前後で内容・所属・順序を維持する', async () => {
    const s = await configuredScenario();
    const backup = await s.service.exportBackup();
    const before = { u: s.fake.snapshot(s.ids.unrelated), m: s.fake.snapshot('3') };
    await s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true);
    expect(s.fake.snapshot(s.ids.unrelated)).toEqual(before.u);
    expect(s.fake.snapshot('3')).toEqual(before.m);
  });
});

describe('T29 設定不整合のバックアップを復元', () => {
  it('ツリーを復元できても通常切り替えは再指定まで禁止する', async () => {
    const s = await configuredScenario();
    s.fake.bookmark(s.ids.work, 'Direct add'); // 不整合な状態
    const backup = JSON.parse(JSON.stringify(await s.service.exportBackup())) as Backup;
    expect(backup.configurationStatus).toBe('invalid');
    s.fake.userRemove(s.fake.findChild(s.ids.work, 'Direct add'));

    const preview = await s.service.previewRestore(
      { kind: 'file', data: backup },
      s.BAR,
      s.ids.container,
    );
    expect(preview.settingsPlan).toBe('requires-reassign');
    const res = await s.service.restore(
      { kind: 'file', data: backup },
      s.BAR,
      s.ids.container,
      true,
    );
    expect(res.settingsPlan).toBe('requires-reassign');
    expect(settingsOf(s).requiresReassign).toBe(true);
    const status = await s.service.getStatus();
    expect(status.state).toBe('inconsistent');
    await expectUserError(
      s.service.switchWorkspace(s.fake.findChild(s.ids.container, 'Projects')),
      'INCONSISTENT',
    );

    // 実際の所属先（空のフォルダー）を再指定すると切り替えられる
    s.fake.userRemove(s.fake.findChild(s.fake.findChild(s.ids.container, 'Work'), 'Direct add'));
    await s.service.reassign(s.fake.findChild(s.ids.container, 'Work'));
    expect(settingsOf(s).requiresReassign).toBeUndefined();
    await s.service.switchWorkspace(s.fake.findChild(s.ids.container, 'Projects'));
  });

  it('設定を含まないバックアップは復元後に初期設定が必要になる', async () => {
    const s = buildScenario();
    const backup = await s.service.exportBackup(s.BAR, s.ids.container);
    expect(backup.settings).toBeNull();
    expect(backup.configurationStatus).toBe('unverified');
    const res = await s.service.restore(
      { kind: 'file', data: backup },
      s.BAR,
      s.ids.container,
      true,
    );
    expect(res.settingsPlan).toBe('unconfigured');
    expect((await s.service.getStatus()).state).toBe('unconfigured');
  });
});

describe('T30 復元直前バックアップで世代上限を超える', () => {
  it('選択した復元元を失わずに復元できる', async () => {
    const s = await configuredScenario();
    for (const id of [s.ids.projects, s.ids.personal, s.ids.home, s.ids.work, s.ids.projects]) {
      await s.service.switchWorkspace(id);
    }
    const list = await s.service.listBackups();
    expect(list).toHaveLength(5);
    const oldest = list[4]!; // Work 表示中（最初の切り替え前）の状態
    await s.service.restore({ kind: 'auto', id: oldest.id }, s.BAR, s.ids.container, true);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Guides',
      'Archive',
      'Task Board',
      'Issue List',
      'Team Chat',
    ]);
    const after = await s.service.listBackups();
    expect(after).toHaveLength(5);
    expect(after[0]?.reason).toBe('pre-restore');
    expect(after.some((b) => b.id === oldest.id)).toBe(false); // 通常の保持ポリシーで整理された
  });

  it('未完了処理が参照するバックアップは削除できない', async () => {
    const s = await configuredScenario();
    await s.service.switchWorkspace(s.ids.projects);
    const [b] = await s.service.listBackups();
    s.storage.data.set(
      'journal',
      JSON.stringify({ id: 'x', type: 'switch', stage: 'committed', backupId: b!.id }),
    );
    const service = new WorkspaceService({ bookmarks: s.fake, storage: s.storage });
    await expectUserError(service.deleteBackup(b!.id), 'BACKUP_PROTECTED');
  });
});
