import { describe, expect, it } from 'vitest';
import { buildScenario, configuredScenario, expectUserError, settingsOf } from './helpers';
import type { BackupMeta } from '../src/shared/types';

describe('T01 初期設定', () => {
  it('既存のバーを変更せず、空の所属先とレイアウトを登録できる', async () => {
    const s = buildScenario();
    const before = s.fake.snapshot();
    const res = await s.service.saveSettings({
      bookmarkBarId: s.BAR,
      workspacesFolderId: s.ids.container,
      layout: s.layout,
      activeWorkspaceId: s.ids.work,
    });
    expect(res.saved).toBe(true);
    expect(s.fake.writeCalls()).toEqual([]);
    expect(s.fake.snapshot()).toEqual(before);
    const st = settingsOf(s);
    expect(st.activeWorkspaceId).toBe(s.ids.work);
    expect(st.layout).toEqual(s.layout);
    // 初回設定は自動バックアップの対象外
    expect(s.storage.read<BackupMeta[]>('backupIndex') ?? []).toEqual([]);
    expect((await s.service.getStatus()).state).toBe('ready');
  });

  it('所属先が空でなければ保存できない', async () => {
    const s = buildScenario();
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout: s.layout,
        activeWorkspaceId: s.ids.projects,
      }),
      'SETTINGS_INVALID',
    );
    expect(s.storage.read('settings')).toBeUndefined();
  });

  it('所属先を指定しなければ保存できない', async () => {
    const s = buildScenario();
    await expectUserError(
      s.service.saveSettings({
        bookmarkBarId: s.BAR,
        workspacesFolderId: s.ids.container,
        layout: s.layout,
      }),
      'ACTIVE_REQUIRED',
    );
  });
});

describe('T02 A → B → A', () => {
  it('設定した順序どおりに入れ替わり、戻すと ID と階層が完全に元どおりになる', async () => {
    const s = await configuredScenario();
    const original = s.fake.snapshot();

    expect(await s.service.switchWorkspace(s.ids.projects)).toEqual({ switched: true });
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Reading',
      'Archive',
      'Project Tracker',
      'Team Chat',
      'Design Notes',
    ]);
    expect(s.fake.titles(s.ids.work)).toEqual([
      'Tools',
      'Guides',
      'Archive',
      'Task Board',
      'Issue List',
      'Team Chat',
    ]);
    expect(s.fake.titles(s.ids.projects)).toEqual([]);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.projects);
    // 共通項目は同じノードのまま
    expect(s.fake.childIds(s.BAR).slice(0, 3)).toEqual([
      s.ids.startPage,
      s.ids.reference,
      s.ids.utilities,
    ]);
    // 可変フォルダーはフォルダー単位で移動（子孫も同じ ID）
    expect(s.fake.parentOf(s.ids.tools)).toBe(s.ids.work);

    await s.service.switchWorkspace(s.ids.work);
    expect(s.fake.snapshot()).toEqual(original);
    // move のみを使用し、作成・削除をしない
    expect(s.fake.writeCalls().every((c) => c.method === 'move')).toBe(true);
    expect((await s.service.getStatus()).state).toBe('ready');
  });
});

describe('T03 可変フォルダーの欠落', () => {
  it('該当位置をスキップし、別ワークスペースで元の位置に復帰する', async () => {
    const s = await configuredScenario();
    await s.service.switchWorkspace(s.ids.personal);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Reading',
      'Reading List',
    ]);
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Reading',
      'Archive',
      'Project Tracker',
      'Team Chat',
      'Design Notes',
    ]);
    await s.service.switchWorkspace(s.ids.work);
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
    // 存在しないフォルダーの論理位置は設定に保持されている
    expect(settingsOf(s).layout).toEqual(s.layout);
  });
});

describe('T04 可変フォルダーがすべて欠落、自由領域も空', () => {
  it('共通項目だけを表示し、選択中ワークスペースは維持する', async () => {
    const s = await configuredScenario();
    await s.service.switchWorkspace(s.ids.home);
    expect(s.fake.titles(s.BAR)).toEqual(['Start Page', 'Reference', 'Utilities']);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.home);
    const status = await s.service.getStatus();
    expect(status.state).toBe('ready');
    expect(status.activeName).toBe('Home');
  });
});

describe('T05 自由領域のフォルダー・深い階層・空フォルダー', () => {
  it('フォルダーを丸ごと保持する', async () => {
    const s = await configuredScenario();
    const proj = s.fake.folder(s.BAR, 'Project');
    const deep = s.fake.folder(s.fake.folder(s.fake.folder(proj, 'L1'), 'L2'), 'L3');
    s.fake.bookmark(deep, 'Deep link');
    const empty = s.fake.folder(s.BAR, 'Empty');
    const before = s.fake.snapshot(proj);
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.parentOf(proj)).toBe(s.ids.work);
    expect(s.fake.parentOf(empty)).toBe(s.ids.work);
    await s.service.switchWorkspace(s.ids.work);
    expect(s.fake.snapshot(proj)).toEqual(before);
    expect(s.fake.titles(s.BAR).slice(-2)).toEqual(['Project', 'Empty']);
  });
});

describe('T06 共通項目の改名', () => {
  it('同じ ID で共通として維持される', async () => {
    const s = await configuredScenario();
    s.fake.rename(s.ids.reference, '🔐 Secure');
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.childIds(s.BAR)[1]).toBe(s.ids.reference);
    expect(s.fake.titles(s.BAR)[1]).toBe('🔐 Secure');
  });
});

describe('T07 共通項目の消失', () => {
  it('切り替え前に失敗し、move を呼び出さない', async () => {
    const s = await configuredScenario();
    s.fake.userMove(s.ids.utilities, s.OTHER);
    await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    expect(s.fake.writeCalls()).toEqual([]);
    s.fake.userRemove(s.ids.reference);
    const e = await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    expect(e.message).toContain('共通項目');
    expect(s.fake.writeCalls()).toEqual([]);
    expect((await s.service.getStatus()).state).toBe('inconsistent');
  });
});

describe('T08 バーの途中に新規ブックマークを追加', () => {
  it('元ワークスペースに格納され、再選択時は自由領域（右側）に配置される', async () => {
    const s = await configuredScenario();
    const added = s.fake.bookmark(s.BAR, 'New in middle');
    s.fake.userMove(added, s.BAR, 1);
    expect(s.fake.titles(s.BAR)[1]).toBe('New in middle');
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.parentOf(added)).toBe(s.ids.work);
    await s.service.switchWorkspace(s.ids.work);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Guides',
      'Archive',
      'New in middle',
      'Task Board',
      'Issue List',
      'Team Chat',
    ]);
  });

  it('スロット名と一致する新規フォルダーは可変フォルダーとして所定位置に配置される', async () => {
    const s = await configuredScenario();
    const reading = s.fake.folder(s.BAR, 'Reading'); // 末尾（自由領域の後ろ）に作成
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.parentOf(reading)).toBe(s.ids.work);
    await s.service.switchWorkspace(s.ids.work);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Reading',
      'Guides',
      'Archive',
      'Task Board',
      'Issue List',
      'Team Chat',
    ]);
  });
});

describe('T09 同名の可変フォルダーが二つ', () => {
  it('切り替え先に重複があれば切り替え前に失敗する', async () => {
    const s = await configuredScenario();
    s.fake.folder(s.ids.projects, 'Archive');
    const e = await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    expect(e.message).toContain('Projects');
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('現在のバーに重複があれば切り替え前に失敗する', async () => {
    const s = await configuredScenario();
    s.fake.folder(s.BAR, 'Guides');
    await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    expect(s.fake.writeCalls()).toEqual([]);
  });
});

describe('T10 同名の個別ブックマーク', () => {
  it('スロットではなく自由領域として扱う', async () => {
    const s = await configuredScenario();
    s.fake.bookmark(s.ids.projects, 'Guides', 'https://example.com/book');
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Reading',
      'Archive',
      'Project Tracker',
      'Team Chat',
      'Design Notes',
      'Guides',
    ]);
  });
});

describe('T11 ワークスペースの追加・改名・並び替え', () => {
  it('一覧にフォルダーの最新状態を反映する', async () => {
    const s = await configuredScenario();
    s.fake.folder(s.ids.container, 'New WS');
    s.fake.rename(s.ids.personal, 'Study');
    s.fake.userMove(s.ids.projects, s.ids.container, 0);
    s.fake.bookmark(s.ids.container, 'loose bookmark');
    const status = await s.service.getStatus();
    expect(status.workspaces.map((w) => w.title)).toEqual([
      'Projects',
      'Home',
      'Study',
      'Work',
      'New WS',
    ]);
    s.fake.rename(s.ids.work, 'Work 2');
    expect((await s.service.getStatus()).activeName).toBe('Work 2');
  });
});

describe('T12 選択中フォルダーへの直接追加・選択中フォルダー削除', () => {
  it('選択中フォルダーに直接追加されていれば切り替えを中止する', async () => {
    const s = await configuredScenario();
    s.fake.bookmark(s.ids.work, 'Direct');
    const e = await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    expect(e.message).toContain('空ではありません');
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('選択中フォルダーが削除されていれば中止し、勝手に別のワークスペースを割り当てない', async () => {
    const s = await configuredScenario();
    s.fake.userRemove(s.ids.work);
    await expectUserError(s.service.switchWorkspace(s.ids.projects), 'INCONSISTENT');
    const status = await s.service.getStatus();
    expect(status.state).toBe('inconsistent');
    expect(status.activeName).toBe('Work'); // 最後に設定された名前
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
  });
});

describe('T13 同じワークスペースを再選択', () => {
  it('move も自動バックアップも実行しない', async () => {
    const s = await configuredScenario();
    expect(await s.service.switchWorkspace(s.ids.work)).toEqual({ switched: false });
    expect(s.fake.writeCalls()).toEqual([]);
    expect(await s.service.listBackups()).toEqual([]);
  });
});

describe('T14 所属先の再指定', () => {
  it('ローカル設定だけ変更し、ブックマーク書き込みを行わない', async () => {
    const s = await configuredScenario();
    const before = s.fake.snapshot();
    expect(await s.service.reassign(s.ids.home)).toEqual({ changed: true });
    expect(s.fake.writeCalls()).toEqual([]);
    expect(s.fake.snapshot()).toEqual(before);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.home);
    const backups = await s.service.listBackups();
    expect(backups.map((b) => b.reason)).toEqual(['reassign']);
  });

  it('空でないワークスペースには再指定できない', async () => {
    const s = await configuredScenario();
    await expectUserError(s.service.reassign(s.ids.projects), 'REASSIGN_INVALID');
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
  });

  it('同じワークスペースへの再指定は何もしない', async () => {
    const s = await configuredScenario();
    expect(await s.service.reassign(s.ids.work)).toEqual({ changed: false });
    expect(await s.service.listBackups()).toEqual([]);
  });
});

describe('T15 別 PC での切り替えを模擬した不整合', () => {
  it('現在のワークスペースフォルダーが空でなければ中止し、再指定後は切り替え可能', async () => {
    const s = await configuredScenario();
    // PC-B（別のローカル設定）で Work → Projects に切り替え、同期で反映されたとみなす
    const { FakeStorage } = await import('./fakes/fakeStorage');
    const storageB = FakeStorage.consented();
    storageB.data.set('settings', JSON.stringify(settingsOf(s)));
    const pcB = s.makeService(storageB);
    await pcB.switchWorkspace(s.ids.projects);

    // PC-A は Work が選択中だと認識しているが、フォルダーは空ではない
    const status = await s.service.getStatus();
    expect(status.state).toBe('inconsistent');
    s.fake.resetCalls();
    await expectUserError(s.service.switchWorkspace(s.ids.personal), 'INCONSISTENT');
    expect(s.fake.writeCalls()).toEqual([]);

    await s.service.reassign(s.ids.projects);
    expect((await s.service.getStatus()).state).toBe('ready');
    await s.service.switchWorkspace(s.ids.personal);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Reading',
      'Reading List',
    ]);
  });
});

describe('T16 複数の空ワークスペース', () => {
  it('所属先を自動決定しない', async () => {
    const s = await configuredScenario();
    s.fake.userRemove(s.ids.work);
    // 空のワークスペースは Home だけになるが、自動で割り当てない
    await s.service.getStatus();
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
    expect((await s.service.getStatus()).state).toBe('inconsistent');
    await s.service.reassign(s.ids.home);
    expect((await s.service.getStatus()).state).toBe('ready');
  });
});

describe('T23 管理範囲外のブックマーク', () => {
  it('切り替えの前後で内容・所属・順序を維持する', async () => {
    const s = await configuredScenario();
    const other = () => s.fake.titles(s.OTHER);
    const before = {
      unrelated: s.fake.snapshot(s.ids.unrelated),
      mobile: s.fake.snapshot('3'),
      other: other(),
    };
    await s.service.switchWorkspace(s.ids.projects);
    await s.service.switchWorkspace(s.ids.personal);
    expect(s.fake.snapshot(s.ids.unrelated)).toEqual(before.unrelated);
    expect(s.fake.snapshot('3')).toEqual(before.mobile);
    expect(other()).toEqual(before.other);
  });
});

describe('T27 同時操作の要求', () => {
  it('一つだけ実行し、重複処理を拒否する', async () => {
    const s = await configuredScenario();
    const first = s.service.switchWorkspace(s.ids.projects);
    const second = s.service.switchWorkspace(s.ids.personal);
    await expectUserError(second, 'BUSY');
    await first;
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.projects);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Tools',
      'Reading',
      'Archive',
      'Project Tracker',
      'Team Chat',
      'Design Notes',
    ]);
  });
});
