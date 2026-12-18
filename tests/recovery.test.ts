import { describe, expect, it } from 'vitest';
import type { Backup } from '../src/shared/types';
import { configuredScenario, expectUserError, settingsOf, tick } from './helpers';

const WORK_BAR = [
  'Start Page',
  'Reference',
  'Utilities',
  'Tools',
  'Guides',
  'Archive',
  'Task Board',
  'Issue List',
  'Team Chat',
];
const PROJECTS_BAR = [
  'Start Page',
  'Reference',
  'Utilities',
  'Tools',
  'Reading',
  'Archive',
  'Project Tracker',
  'Team Chat',
  'Design Notes',
];

describe('T24 切り替え途中の move 失敗', () => {
  it.each([1, 3, 6, 9, 11])('%i 回目の move で失敗しても元の構成へ復旧する', async (nth) => {
    const s = await configuredScenario();
    const original = s.fake.snapshot();
    s.fake.failAt('move', nth);
    const e = await expectUserError(s.service.switchWorkspace(s.ids.projects), 'SWITCH_FAILED');
    expect(e.message).toContain('元の状態に戻しました');
    expect(s.fake.snapshot()).toEqual(original);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
    expect(s.storage.read('journal')).toBeUndefined();
    expect((await s.service.getStatus()).state).toBe('ready');
    // 再試行できる
    s.fake.clearFaults();
    await s.service.switchWorkspace(s.ids.projects);
    expect(s.fake.titles(s.BAR)).toEqual(PROJECTS_BAR);
  });

  it('元に戻す処理も失敗した場合は復旧必須状態で停止し、通常操作を禁止する', async () => {
    const s = await configuredScenario();
    s.fake.failAt('move', 5); // 切り替え中の失敗
    s.fake.failAt('move', 7); // ロールバック中の失敗（5 回目の後、ロールバック 2 回目）
    const e = await expectUserError(s.service.switchWorkspace(s.ids.projects), 'SWITCH_FAILED');
    expect(e.message).toContain('戻せませんでした');
    expect(s.storage.read('journal')).toBeDefined();
    const status = await s.service.getStatus();
    expect(status.state).toBe('recoveryRequired');
    s.fake.clearFaults();
    // 次の操作時に自動で復旧を試み、成功すれば通常操作に戻る
    await s.service.retryRecovery();
    expect(s.fake.titles(s.BAR)).toEqual(WORK_BAR);
    expect((await s.service.getStatus()).state).toBe('ready');
  });

  it('処理中に外部から変更され復旧できない場合は推測で変更せず停止する', async () => {
    const s = await configuredScenario();
    s.fake.failAt('move', 3);
    s.fake.failAt('move', 4); // ロールバックの最初の move も失敗
    await expectUserError(s.service.switchWorkspace(s.ids.projects), 'SWITCH_FAILED');
    s.fake.clearFaults();
    // ユーザーが移動済みの項目を管理範囲外へ動かしてしまった
    s.fake.userMove(s.ids.taskBoard, s.OTHER);
    await expectUserError(s.service.retryRecovery(), 'RECOVERY_FAILED');
    expect(s.storage.read('journal')).toBeDefined();
    expect(s.fake.parentOf(s.ids.taskBoard)).toBe(s.OTHER);
    await expectUserError(s.service.switchWorkspace(s.ids.personal), 'RECOVERY_REQUIRED');
    await expectUserError(s.service.reassign(s.ids.home), 'RECOVERY_REQUIRED');
    // 手動で整理済みとして解除すると、ジャーナルを履歴に退避し再指定を必須にする
    await s.service.dismissJournal(true);
    expect(s.storage.read('journal')).toBeUndefined();
    expect(s.storage.read<unknown[]>('journalArchive')).toHaveLength(1);
    expect(settingsOf(s).requiresReassign).toBe(true);
  });
});

describe('T25 操作中断（Service Worker 停止）', () => {
  it.each([1, 4, 8])('%i 回目の move で停止 → 再起動後に照合して元に戻す', async (nth) => {
    const s = await configuredScenario();
    const original = s.fake.snapshot();
    s.fake.haltAt('move', nth);
    void s.service.switchWorkspace(s.ids.projects); // 永久に完了しない
    await tick();
    expect(s.storage.read('journal')).toBeDefined();

    s.fake.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    expect(s.fake.snapshot()).toEqual(original);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);
    expect(s.storage.read('journal')).toBeUndefined();
    expect((await restarted.getStatus()).lastResult?.message).toContain('元の状態に戻しました');
  });

  it('全 move 成功直後（設定保存直前）に停止 → 再起動後に完了状態を確定する', async () => {
    const s = await configuredScenario();
    s.storage.haltSet((items) => 'settings' in items && 'journal' in items);
    void s.service.switchWorkspace(s.ids.projects);
    await tick();
    expect(s.fake.titles(s.BAR)).toEqual(PROJECTS_BAR);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.work);

    s.storage.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.projects);
    expect(s.storage.read('journal')).toBeUndefined();
    expect((await restarted.getStatus()).state).toBe('ready');
  });

  it('コミット後のジャーナル解消前に停止 → 再起動後はジャーナルを解消するだけ', async () => {
    const s = await configuredScenario();
    let committed = false;
    s.storage.haltSet((items) => {
      // コミット（settings+journal）の次の書き込みで停止する
      if (committed) return true;
      if ('settings' in items && 'journal' in items) committed = true;
      return false;
    });
    void s.service.switchWorkspace(s.ids.projects);
    await tick();
    s.storage.clearFaults();
    // clearJournal は remove なので halt しない。ここでは journal が committed のまま残る状況を直接作る
    const journal = s.storage.read<{ stage: string }>('journal');
    if (!journal) {
      s.storage.data.set(
        'journal',
        JSON.stringify({ id: 'x', type: 'switch', stage: 'committed' }),
      );
    }
    s.fake.resetCalls();
    const restarted = s.makeService();
    await restarted.init();
    expect(s.storage.read('journal')).toBeUndefined();
    expect(s.fake.writeCalls()).toEqual([]);
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.projects);
  });

  it('未完了ジャーナルがある間は次の操作の前に復旧を優先する', async () => {
    const s = await configuredScenario();
    s.fake.haltAt('move', 2);
    void s.service.switchWorkspace(s.ids.projects);
    await tick();
    s.fake.clearFaults();
    const restarted = s.makeService();
    // init を呼ばずに操作しても、先に復旧してから切り替える
    await restarted.switchWorkspace(s.ids.personal);
    expect(s.fake.titles(s.BAR)).toEqual([
      'Start Page',
      'Reference',
      'Utilities',
      'Reading',
      'Reading List',
    ]);
  });
});

describe('T26 リストア途中の作成・移動・保存・後処理失敗', () => {
  async function prepared() {
    const s = await configuredScenario();
    const backup = JSON.parse(JSON.stringify(await s.service.exportBackup())) as Backup;
    await s.service.switchWorkspace(s.ids.projects); // 現在の状態をバックアップ時点と変える
    s.fake.resetCalls();
    return { s, backup, current: s.fake.snapshot() };
  }

  const noStaging = (s: Awaited<ReturnType<typeof configuredScenario>>) =>
    expect(s.fake.titles(s.ids.container).some((t) => t.startsWith('__'))).toBe(false);

  it.each([1, 3, 6, 12])('%i 回目の create で失敗 → 元データを保護して元に戻す', async (nth) => {
    const { s, backup, current } = await prepared();
    s.fake.failAt('create', nth);
    const e = await expectUserError(
      s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true),
      'RESTORE_FAILED',
    );
    expect(e.message).toContain('元の状態に戻しました');
    expect(s.fake.snapshot()).toEqual(current);
    noStaging(s);
    expect(s.storage.read('journal')).toBeUndefined();
    expect(settingsOf(s).activeWorkspaceId).toBe(s.ids.projects);
  });

  it.each([1, 5, 10, 16])('差し替え中の %i 回目の move で失敗 → 元に戻す', async (nth) => {
    const { s, backup, current } = await prepared();
    s.fake.failAt('move', nth);
    await expectUserError(
      s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true),
      'RESTORE_FAILED',
    );
    expect(s.fake.snapshot()).toEqual(current);
    noStaging(s);
  });

  it('設定の保存（コミット）に失敗 → 元に戻す', async () => {
    const { s, backup, current } = await prepared();
    s.storage.failSet((items) => {
      const j = items.journal as { stage?: string } | undefined;
      return j?.stage === 'committed';
    }, 'write failed');
    await expectUserError(
      s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true),
      'RESTORE_FAILED',
    );
    expect(s.fake.snapshot()).toEqual(current);
    noStaging(s);
  });

  it('後処理（一時フォルダー削除）に失敗 → 復元済みデータを保護し、再試行で完了する', async () => {
    const { s, backup } = await prepared();
    s.fake.failAt('removeTree', 1);
    await expectUserError(
      s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true),
      'RESTORE_CLEANUP_FAILED',
    );
    expect(s.fake.titles(s.BAR)).toEqual(WORK_BAR);
    expect(s.storage.read<{ stage: string }>('journal')?.stage).toBe('committed');
    expect((await s.service.getStatus()).state).toBe('recoveryRequired');
    // 一時フォルダーはワークスペースとして列挙されない
    expect((await s.service.getStatus()).workspaces.map((w) => w.title)).toEqual([
      'Home',
      'Personal',
      'Work',
      'Projects',
    ]);
    await s.service.retryRecovery();
    noStaging(s);
    expect((await s.service.getStatus()).state).toBe('ready');
  });

  it.each([2, 9, 20])('差し替え中の %i 回目の move で停止 → 再起動後に元に戻す', async (nth) => {
    const { s, backup, current } = await prepared();
    s.fake.haltAt('move', nth);
    void s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    expect(s.fake.snapshot()).toEqual(current);
    noStaging(s);
    expect(s.storage.read('journal')).toBeUndefined();
  });

  it('一時フォルダー作成直後（ジャーナル記録前）に停止 → 名前から特定して片付ける', async () => {
    const { s, backup, current } = await prepared();
    s.fake.haltAt('create', 2);
    void s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    expect(s.fake.snapshot()).toEqual(current);
    noStaging(s);
  });

  it('未解決ジャーナルがある状態での復旧用リストアは、旧ジャーナルを履歴に残す', async () => {
    const { s, backup } = await prepared();
    s.fake.failAt('move', 3);
    s.fake.failAt('move', 4);
    await expectUserError(s.service.switchWorkspace(s.ids.personal), 'SWITCH_FAILED');
    s.fake.clearFaults();
    s.fake.userMove(s.fake.findChild(s.ids.projects, 'Reading'), s.OTHER); // 移動済みの項目を動かして復旧不能にする
    expect((await s.service.getStatus()).state).toBe('recoveryRequired');
    await s.service.restore({ kind: 'file', data: backup }, s.BAR, s.ids.container, true);
    expect(s.storage.read<unknown[]>('journalArchive')).toHaveLength(1);
    expect(s.storage.read('journal')).toBeUndefined();
    expect(s.fake.titles(s.BAR)).toEqual(WORK_BAR);
  });
});
