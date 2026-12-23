// 公開前点検（Issue #5）で見つかった問題の回帰テスト。
import { describe, expect, it } from 'vitest';
import { buildBackup, MAX_BACKUP_DEPTH, MAX_BACKUP_FILE_BYTES } from '../src/backup/format';
import { serializeBackup } from '../src/backup/format';
import { STAGING_PREFIX, TreeIndex } from '../src/domain/tree';
import type { Backup } from '../src/shared/types';
import {
  buildScenario,
  configuredScenario,
  expectUserError,
  settingsOf,
  tick,
  type Scenario,
} from './helpers';

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const file = (data: unknown) => ({ kind: 'file' as const, data });
const stageOf = (items: Record<string, unknown>) =>
  (items.journal as { stage?: string } | null | undefined)?.stage;
const stagingOf = (s: Scenario) =>
  s.fake
    .childIds(s.ids.container)
    .find((id) => s.fake.titlesOf(id).startsWith(STAGING_PREFIX)) as string;

describe('A 自身が生成した不整合バックアップの復元', () => {
  async function roundTrip(s: Scenario, backup: Backup) {
    const bar = s.fake.shape(s.BAR);
    const container = s.fake.shape(s.ids.container);
    const unrelated = s.fake.snapshot(s.ids.unrelated);
    s.fake.bookmark(s.BAR, 'あとで追加');
    s.fake.resetCalls();
    const preview = await s.service.previewRestore(file(backup), s.BAR, s.ids.container);
    expect(s.fake.writeCalls()).toEqual([]);
    const res = await s.service.restore(file(backup), s.BAR, s.ids.container, true);
    expect(res.settingsPlan).toBe(preview.settingsPlan);
    expect(s.fake.shape(s.BAR)).toEqual(bar);
    expect(s.fake.shape(s.ids.container)).toEqual(container);
    expect(s.fake.snapshot(s.ids.unrelated)).toEqual(unrelated);
    return preview;
  }

  it('共通項目を削除した後のバックアップは、設定なしとして復元できる', async () => {
    const s = await configuredScenario();
    s.fake.userRemove(s.ids.startPage);
    const backup = copy(await s.service.exportBackup());
    expect(backup.configurationStatus).toBe('invalid');
    const preview = await roundTrip(s, backup);
    expect(preview.settingsPlan).toBe('unconfigured');
    expect(preview.warnings.join('\n')).toContain('参照先が失われている');
    expect((await s.service.getStatus()).state).toBe('unconfigured');
  });

  it('所属ワークスペースを削除した後のバックアップは、設定なしとして復元できる', async () => {
    const s = await configuredScenario();
    s.fake.userRemove(s.ids.work);
    const preview = await roundTrip(s, copy(await s.service.exportBackup()));
    expect(preview.settingsPlan).toBe('unconfigured');
  });

  it('格納フォルダー消失後の再設定で作られる自動バックアップも復元できる', async () => {
    const s = await configuredScenario();
    s.fake.userRemove(s.ids.container);
    const folder = s.fake.folder(s.OTHER, 'New Workspaces');
    const active = s.fake.folder(folder, 'Work');
    await s.service.saveSettings({
      bookmarkBarId: s.BAR,
      workspacesFolderId: folder,
      layout: s.layout,
      activeWorkspaceId: active,
      acknowledgeWarnings: true,
    });
    const [meta] = await s.service.listBackups();
    expect(meta?.reason).toBe('settings-change');
    // 別の対象のスナップショットに旧設定を組み合わせない
    expect((await s.service.getAutoBackup(meta!.id)).settings).toBeNull();
    const source = { kind: 'auto' as const, id: meta!.id };
    const preview = await s.service.previewRestore(source, s.BAR, folder);
    expect(preview.settingsPlan).toBe('unconfigured');
    await s.service.restore(source, s.BAR, folder, true);
  });

  it('旧版が保存した、対象と設定の参照が食い違うバックアップも復元できる', async () => {
    const s = await configuredScenario();
    const backup = copy(await s.service.exportBackup());
    backup.configurationStatus = 'invalid';
    backup.settings!.workspacesFolderId = '9999';
    expect((await roundTrip(s, backup)).settingsPlan).toBe('unconfigured');
  });

  it('設定が有効と記録されているのに参照が切れているファイルは、改変とみなして拒否する', async () => {
    const s = await configuredScenario();
    const backup = copy(await s.service.exportBackup());
    backup.bookmarkBarChildren.shift();
    await expectUserError(
      s.service.previewRestore(file(backup), s.BAR, s.ids.container),
      'BACKUP_INVALID',
    );
  });

  it('不整合なバックアップでも、ツリー自体が壊れていれば拒否する', async () => {
    const s = await configuredScenario();
    s.fake.userRemove(s.ids.startPage);
    const backup = copy(await s.service.exportBackup());
    backup.bookmarkBarChildren[1]!.key = backup.bookmarkBarChildren[0]!.key;
    await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'BACKUP_INVALID',
    );
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('格納フォルダーがバーの中にある場合は、復元できないファイルを作らず理由を示す', async () => {
    const s = await configuredScenario();
    s.fake.userMove(s.ids.container, s.BAR);
    const e = await expectUserError(s.service.exportBackup(), 'BACKUP_SCOPE');
    expect(e.message).toContain('ブックマークバーの中');
    // 別の格納フォルダーへの再設定は妨げない
    const folder = s.fake.folder(s.OTHER, 'New Workspaces');
    const active = s.fake.folder(folder, 'Work');
    await s.service.saveSettings({
      bookmarkBarId: s.BAR,
      workspacesFolderId: folder,
      layout: s.layout,
      activeWorkspaceId: active,
      acknowledgeWarnings: true,
    });
  });

  it('復元の上限を超える階層はバックアップ時に知らせ、切り替えも開始しない', async () => {
    const s = await configuredScenario();
    let parent = s.ids.projects;
    for (let i = 0; i <= MAX_BACKUP_DEPTH; i++) parent = s.fake.folder(parent, `d${i}`);
    const e = await expectUserError(s.service.exportBackup(), 'BACKUP_LIMIT');
    expect(e.message).toContain('階層');
    await expectUserError(s.service.switchWorkspace(s.ids.personal), 'BACKUP_LIMIT');
    expect(s.fake.writeCalls()).toEqual([]);
  });

  it('読み込み上限を超えるファイルは保存時に知らせる', async () => {
    const s = await configuredScenario();
    const backup = await s.service.exportBackup();
    expect(JSON.parse(serializeBackup(backup))).toEqual(copy(backup));
    backup.bookmarkBarChildren[0]!.title = 'あ'.repeat(MAX_BACKUP_FILE_BYTES / 3);
    expect(() => serializeBackup(backup)).toThrow('MiB');
  });
});

describe('B 設定なしの復元のコミット', () => {
  async function prepared() {
    const s = await configuredScenario();
    const other = buildScenario();
    const backup = copy(await other.service.exportBackup(other.BAR, other.ids.container));
    expect(backup.settings).toBeNull();
    s.fake.bookmark(s.BAR, 'Changed');
    return { s, backup, before: s.fake.snapshot(), settings: settingsOf(s) };
  }

  it('コミット直前の停止 → 旧ツリーと旧設定に戻る', async () => {
    const { s, backup, before, settings } = await prepared();
    s.storage.haltSet((items) => stageOf(items) === 'committed');
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.storage.clearFaults();
    await s.makeService().init();
    expect(s.fake.snapshot()).toEqual(before);
    expect(settingsOf(s)).toEqual(settings);
  });

  it('コミットの保存失敗 → 旧ツリーと旧設定に戻る', async () => {
    const { s, backup, before, settings } = await prepared();
    s.storage.failSet((items) => stageOf(items) === 'committed', 'write failed');
    await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'RESTORE_FAILED',
    );
    expect(s.fake.snapshot()).toEqual(before);
    expect(settingsOf(s)).toEqual(settings);
  });

  it('コミット直後の停止 → 新ツリーと未設定状態で完了する', async () => {
    const { s, backup } = await prepared();
    s.storage.haltAfterSet((items) => stageOf(items) === 'committed');
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.storage.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    const status = await restarted.getStatus();
    expect(status.state).toBe('unconfigured');
    expect(status.settings).toBeNull();
    expect(s.fake.titles(s.BAR)).not.toContain('Changed');
    expect(s.storage.read('journal')).toBeUndefined();
  });
});

describe('C 復旧用リストアの準備失敗', () => {
  async function broken() {
    const s = await configuredScenario();
    const backup = copy(await s.service.exportBackup());
    s.fake.failAt('move', 3);
    s.fake.failAt('move', 4);
    await expectUserError(s.service.switchWorkspace(s.ids.projects), 'SWITCH_FAILED');
    s.fake.clearFaults();
    s.fake.userMove(s.ids.taskBoard, s.OTHER); // 自動では復旧できない状態にする
    const journal = s.storage.read<{ id: string; backupId: string }>('journal')!;
    return { s, backup, journal, tree: s.fake.snapshot() };
  }

  const steps: [string, (i: Record<string, unknown>) => boolean][] = [
    ['復元元の保存', (i) => Object.keys(i).some((k) => k.startsWith('restoreSource'))],
    ['直前バックアップの保存', (i) => Object.keys(i).some((k) => k.startsWith('backup:'))],
    ['新しいジャーナルの保存', (i) => stageOf(i) === 'building'],
  ];

  it.each(steps)('%sに失敗しても旧ジャーナルとバックアップの保護を維持する', async (_n, pred) => {
    const { s, backup, journal, tree } = await broken();
    s.storage.failSet(pred);
    await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'STORAGE_QUOTA',
    );
    s.storage.clearFaults();
    expect(s.storage.read('journal')).toEqual(journal);
    expect((await s.service.getStatus()).state).toBe('recoveryRequired');
    expect(await s.service.getAutoBackup(journal.backupId)).toBeDefined();
    await expectUserError(s.service.deleteBackup(journal.backupId), 'BACKUP_PROTECTED');
    await expectUserError(s.service.switchWorkspace(s.ids.personal), 'RECOVERY_REQUIRED');
    expect(s.fake.snapshot()).toEqual(tree);
    expect([...s.storage.data.keys()].filter((k) => k.startsWith('restoreSource'))).toEqual([]);
  });

  it.each(steps)('%sで停止しても、再起動後に復旧必須状態が残る', async (_n, pred) => {
    const { s, backup, journal, tree } = await broken();
    s.storage.haltSet(pred);
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.storage.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    expect(s.storage.read('journal')).toEqual(journal);
    expect((await restarted.getStatus()).state).toBe('recoveryRequired');
    await expectUserError(restarted.deleteBackup(journal.backupId), 'BACKUP_PROTECTED');
    expect(s.fake.snapshot()).toEqual(tree);
    expect([...s.storage.data.keys()].filter((k) => k.startsWith('restoreSource'))).toEqual([]);
  });

  it('開始後に失敗して元に戻した場合も、旧ジャーナルを復帰させる', async () => {
    const { s, backup, journal, tree } = await broken();
    s.fake.failAt('create', 8);
    const e = await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'RESTORE_FAILED',
    );
    expect(e.message).toContain('以前の未完了の処理');
    expect(s.fake.snapshot()).toEqual(tree);
    expect(s.storage.read('journal')).toEqual(journal);
    // 改めて復元すれば完了し、旧ジャーナルは履歴に残る
    s.fake.clearFaults();
    await s.service.restore(file(backup), s.BAR, s.ids.container, true);
    expect(s.storage.read('journal')).toBeUndefined();
    expect(s.storage.read<unknown[]>('journalArchive')).toEqual([journal]);
    expect((await s.service.getStatus()).state).toBe('ready');
  });

  it('開始後に停止した場合も、再起動後に旧ジャーナルを復帰させる', async () => {
    const { s, backup, journal, tree } = await broken();
    s.fake.haltAt('move', 4);
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    const restarted = s.makeService();
    await restarted.init();
    expect(s.fake.snapshot()).toEqual(tree);
    expect(s.storage.read('journal')).toEqual(journal);
  });
});

describe('復元元の一時保存の後始末', () => {
  const sources = (s: Scenario) =>
    [...s.storage.data.keys()].filter((k) => k.startsWith('restoreSource')).sort();

  /** 復元が差し替え中に止まり、自動では戻せない状態 */
  async function brokenRestore() {
    const s = await configuredScenario();
    const backup = copy(await s.service.exportBackup());
    s.fake.haltAt('move', 12);
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    s.fake.bookmark(s.BAR, 'Added later');
    const service = s.makeService();
    await service.init();
    expect((await service.getStatus()).state).toBe('recoveryRequired');
    expect(sources(s)).toEqual(['restoreSource']);
    return { s, backup, service };
  }

  it('旧ジャーナルを履歴へ退避した直後に停止しても、再起動後に残さない', async () => {
    const { s, backup, service } = await brokenRestore();
    s.storage.haltAfterSet((i) => 'journalArchive' in i);
    void service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.storage.clearFaults();
    expect(sources(s)).toContain('restoreSource:1');
    const restarted = s.makeService();
    await restarted.init();
    expect(sources(s)).toEqual([]);
    expect((await restarted.getStatus()).state).toBe('ready');
  });

  it('完了時と解除時に残さない', async () => {
    const a = await brokenRestore();
    await a.service.restore(file(a.backup), a.s.BAR, a.s.ids.container, true);
    expect(sources(a.s)).toEqual([]);
    const b = await brokenRestore();
    await b.service.dismissJournal(true);
    expect(sources(b.s)).toEqual([]);
  });

  it('取り消し時は、復帰した旧ジャーナルの復元元だけを残す', async () => {
    const { s, backup, service } = await brokenRestore();
    s.fake.failAt('create', 8);
    await expectUserError(
      service.restore(file(backup), s.BAR, s.ids.container, true),
      'RESTORE_FAILED',
    );
    expect(sources(s)).toEqual(['restoreSource']);
  });

  it('未完了の処理が参照する復元元は、再起動しても削除しない', async () => {
    const { s, backup, service } = await brokenRestore();
    s.fake.haltAt('move', 3);
    void service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    s.fake.bookmark(s.BAR, 'Added again'); // 新しい復元も自動では戻せない
    s.storage.data.set('restoreSource:7', '{}'); // どの処理からも参照されない残骸
    await s.makeService().init();
    expect(sources(s)).toEqual(['restoreSource', 'restoreSource:1']);
  });
});

describe('D 一時退避領域への外部からの変更', () => {
  async function prepared() {
    const s = await configuredScenario();
    const backup = copy(await s.service.exportBackup());
    await s.service.switchWorkspace(s.ids.projects);
    return { s, backup, current: s.fake.snapshot() };
  }

  /** 一時フォルダー内の追加先 */
  const places: [string, (s: Scenario, staging: string) => string][] = [
    ['一時フォルダー直下', (_s, st) => st],
    ['old-bar', (s, st) => s.fake.findChild(st, 'old-bar')],
    ['old-folder', (s, st) => s.fake.findChild(st, 'old-folder')],
    ['old-bar 内の既存フォルダー', (s) => s.ids.reference],
    ['new-bar', (s, st) => s.fake.findChild(st, 'new-bar')],
  ];

  it.each(places)('コミット後の再試行で、%sへの追加項目を削除しない', async (_n, place) => {
    const { s, backup } = await prepared();
    s.fake.failAt('removeTree', 1);
    await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'RESTORE_CLEANUP_FAILED',
    );
    s.fake.clearFaults();
    const added = s.fake.bookmark(place(s, stagingOf(s)), 'Added later');
    s.fake.resetCalls();
    const e = await expectUserError(s.service.retryRecovery(), 'RECOVERY_FAILED');
    expect(e.message).toContain('Added later');
    expect(s.fake.exists(added)).toBe(true);
    expect(s.fake.writeCalls()).toEqual([]);
    expect((await s.service.getStatus()).state).toBe('recoveryRequired');
    // 項目を移してから再試行すると完了する
    s.fake.userMove(added, s.OTHER);
    await s.service.retryRecovery();
    expect(s.fake.exists(added)).toBe(true);
    expect((await s.service.getStatus()).state).toBe('ready');
  });

  it('退避した既存項目が編集されていた場合も削除しない', async () => {
    const { s, backup } = await prepared();
    s.fake.failAt('removeTree', 1);
    await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'RESTORE_CLEANUP_FAILED',
    );
    s.fake.clearFaults();
    s.fake.rename(s.ids.startPage, 'Edited');
    await expectUserError(s.service.retryRecovery(), 'RECOVERY_FAILED');
    expect(s.fake.exists(s.ids.startPage)).toBe(true);
  });

  it.each([
    ['作成中', 'create' as const, 10],
    ['差し替え中', 'move' as const, 12],
  ])('%sに停止した復元のロールバックでも、追加項目を削除しない', async (_n, method, nth) => {
    const { s, backup, current } = await prepared();
    s.fake.haltAt(method, nth);
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    const newBar = s.fake.findChild(stagingOf(s), 'new-bar');
    const folder = s.fake.childIds(newBar).find((id) => s.fake.titlesOf(id) === 'Reference')!;
    const added = s.fake.bookmark(folder, 'Added later');
    const restarted = s.makeService();
    await restarted.init();
    expect((await restarted.getStatus()).state).toBe('recoveryRequired');
    expect(s.fake.exists(added)).toBe(true);
    s.fake.userRemove(added);
    await restarted.retryRecovery();
    expect(s.fake.snapshot()).toEqual(current);
  });

  it.each([
    ['new-bar に残っている項目の名前', 12, 'Start Page', { title: 'User edited' }],
    ['new-bar に残っている項目の URL', 12, 'Start Page', { url: 'https://example.com/edited' }],
    ['new-bar のフォルダーの名前', 12, 'Reference', { title: 'User edited' }],
    ['バーへ移動済みの項目の名前', 16, 'Start Page', { title: 'User edited' }],
  ])(
    '差し替え中の停止後に編集された %s は、ロールバックで削除しない',
    async (_n, nth, name, edit) => {
      const { s, backup, current } = await prepared();
      s.fake.haltAt('move', nth);
      void s.service.restore(file(backup), s.BAR, s.ids.container, true);
      await tick();
      s.fake.clearFaults();
      const newBar = s.fake.findChild(stagingOf(s), 'new-bar');
      const edited = [...s.fake.childIds(newBar), ...s.fake.childIds(s.BAR)].find(
        (id) => s.fake.titlesOf(id) === name && !Object.values(s.ids).includes(id),
      )!;
      s.fake.userEdit(edited, edit);
      const restarted = s.makeService();
      await restarted.init();
      expect(s.fake.exists(edited)).toBe(true);
      const status = await restarted.getStatus();
      expect(status.state).toBe('recoveryRequired');
      expect(status.issues[0]?.message).toContain(s.fake.titlesOf(edited));
      // 復元の対象外へ移してから再試行すると、元の状態に戻る
      s.fake.userMove(edited, '3');
      await restarted.retryRecovery();
      expect(s.fake.exists(edited)).toBe(true);
      s.fake.userRemove(edited);
      expect(s.fake.snapshot()).toEqual(current);
    },
  );

  it('一時フォルダーの記録前に停止した場合、同名フォルダーに内容があれば削除しない', async () => {
    const { s, backup } = await prepared();
    s.fake.haltAt('create', 2);
    void s.service.restore(file(backup), s.BAR, s.ids.container, true);
    await tick();
    s.fake.clearFaults();
    const added = s.fake.bookmark(stagingOf(s), 'Added later');
    const restarted = s.makeService();
    await restarted.init();
    expect(s.fake.exists(added)).toBe(true);
    expect((await restarted.getStatus()).state).toBe('recoveryRequired');
  });

  it('同じ接頭辞を持つユーザーのフォルダーは、通常のワークスペースとして扱う', async () => {
    const s = await configuredScenario();
    const title = `${STAGING_PREFIX}memo`;
    const mine = s.fake.folder(s.ids.container, title);
    s.fake.bookmark(mine, 'My bookmark');
    expect((await s.service.getStatus()).workspaces.map((w) => w.id)).toContain(mine);
    const backup = copy(await s.service.exportBackup());
    expect(backup.workspacesFolderChildren.map((n) => n.title)).toContain(title);
    const shape = s.fake.shape(s.ids.container);
    await s.service.restore(file(backup), s.BAR, s.ids.container, true);
    expect(s.fake.shape(s.ids.container)).toEqual(shape);
  });

  it('解除後に残った退避領域は、ワークスペースにもバックアップにも含めない', async () => {
    const { s, backup } = await prepared();
    s.fake.failAt('removeTree', 1);
    await expectUserError(
      s.service.restore(file(backup), s.BAR, s.ids.container, true),
      'RESTORE_CLEANUP_FAILED',
    );
    s.fake.clearFaults();
    const staging = stagingOf(s);
    s.fake.bookmark(staging, 'Added later');
    await s.service.dismissJournal(true);
    expect((await s.service.getStatus()).workspaces.map((w) => w.id)).not.toContain(staging);
    const next = copy(await s.service.exportBackup());
    expect(next.workspacesFolderChildren.map((n) => n.key)).not.toContain(staging);
    await s.service.restore(file(next), s.BAR, s.ids.container, true);
    expect(s.fake.exists(staging)).toBe(true);
  });
});

describe('データ利用への同意', () => {
  async function unconsented(configured: boolean) {
    const s = configured ? await configuredScenario() : buildScenario();
    s.storage.data.delete('dataUseConsent');
    s.fake.resetCalls();
    return { s, service: s.makeService(), stored: new Map(s.storage.data) };
  }

  it.each([false, true])(
    '同意前はどの経路でもブックマークを読み書きしない（設定済み: %s）',
    async (configured) => {
      const { s, service, stored } = await unconsented(configured);
      await service.init();
      const status = await service.getStatus();
      expect(status).toMatchObject({ state: 'consentRequired', settings: null, workspaces: [] });
      const requests: (() => Promise<unknown>)[] = [
        () => service.getSetupInfo(),
        () => service.switchWorkspace(s.ids.projects),
        () => service.reassign(s.ids.home),
        () =>
          service.saveSettings({
            bookmarkBarId: s.BAR,
            workspacesFolderId: s.ids.container,
            layout: s.layout,
            activeWorkspaceId: s.ids.work,
          }),
        () => service.exportBackup(s.BAR, s.ids.container),
        () => service.listBackups(),
        () => service.getAutoBackup('x'),
        () => service.deleteBackup('x'),
        () => service.previewRestore({ kind: 'auto', id: 'x' }, s.BAR, s.ids.container),
        () => service.restore({ kind: 'auto', id: 'x' }, s.BAR, s.ids.container, true),
        () => service.retryRecovery(),
        () => service.dismissJournal(true),
      ];
      for (const request of requests) await expectUserError(request(), 'CONSENT_REQUIRED');
      expect(s.fake.calls).toEqual([]);
      expect(s.storage.data).toEqual(stored);
    },
  );

  it('表示した説明の版と異なる同意は受け付けない', async () => {
    const { service } = await unconsented(false);
    await expectUserError(service.acceptDataUse(0), 'CONSENT_REQUIRED');
    expect((await service.getStatus()).state).toBe('consentRequired');
  });

  it('既存の設定は保持され、同意後にそのまま使える', async () => {
    const { s, service } = await unconsented(true);
    const settings = settingsOf(s);
    await service.acceptDataUse(1);
    expect(settingsOf(s)).toEqual(settings);
    expect((await service.getStatus()).state).toBe('ready');
    // Service Worker の再起動後も維持される
    expect((await s.makeService().getStatus()).state).toBe('ready');
  });

  it('未完了の処理は同意まで保持し、同意後に復旧する', async () => {
    const s = await configuredScenario();
    const original = s.fake.snapshot();
    s.fake.haltAt('move', 4);
    void s.service.switchWorkspace(s.ids.projects);
    await tick();
    s.fake.clearFaults();
    s.storage.data.delete('dataUseConsent');
    const service = s.makeService();
    await service.init();
    expect(s.storage.read('journal')).toBeDefined();
    await service.acceptDataUse(1);
    expect(s.fake.snapshot()).toEqual(original);
    expect((await service.getStatus()).state).toBe('ready');
  });
});

it('生成するバックアップは常に復元用の検証を通る', async () => {
  const s = buildScenario();
  const tree = new TreeIndex(await s.fake.getTree());
  expect(() =>
    buildBackup({
      tree,
      barId: s.BAR,
      folderId: s.ids.container,
      settings: null,
      reason: 'manual',
      configurationStatus: 'unverified',
      now: new Date(),
    }),
  ).not.toThrow();
});
