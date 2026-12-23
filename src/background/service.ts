// すべての変更要求を集約するサービス（SPEC.md §9.1）。
// Chrome API には依存せず、ポート経由で操作するため実ブラウザーなしでテストできる。
import { buildBackup, countNodes, parseBackup } from '../backup/format';
import {
  buildPreview,
  checkRestoreTarget,
  cleanupStaging,
  performRestore,
  recoverRestore,
  rollbackRestore,
  stagingIds,
  stagingTitle,
} from '../backup/restore';
import {
  classifyChildren,
  commonIds,
  duplicateSlotNames,
  isStagingFolder,
  listWorkspaces,
  slotNames,
  workspaceNodes,
} from '../domain/classify';
import { checkLayoutShape, checkRoots, checkTarget, inspect } from '../domain/inspect';
import { planSwitch } from '../domain/plan';
import { findRoots, isFolder, supportsFolderType, type TreeIndex } from '../domain/tree';
import type { BookmarksPort, StoragePort } from '../infrastructure/ports';
import {
  Repository,
  type Journal,
  type RestoreJournal,
  type SwitchJournal,
} from '../infrastructure/repository';
import { UserError, errorMessage } from '../shared/errors';
import type { RestoreSource, SaveSettingsInput, SaveSettingsResult } from '../shared/messages';
import { DATA_USE_VERSION } from '../shared/types';
import type {
  Backup,
  BackupMeta,
  BackupReason,
  ConfigurationStatus,
  FolderChoice,
  Issue,
  RestorePreview,
  Settings,
  SetupInfo,
  Status,
} from '../shared/types';
import { executePlan, loadTree, matchesExpected, recoverSwitch } from './switch';

export interface ServiceDeps {
  bookmarks: BookmarksPort;
  storage: StoragePort;
  now?: () => Date;
  newId?: () => string;
  /** 状態が変わった可能性があるときに呼ばれる（バッジ更新など） */
  onChange?: () => void;
}

const q = (s: string) => `「${s || '(無題)'}」`;

function matchesScope(settings: Settings | null, barId: string, folderId: string): boolean {
  return settings?.bookmarkBarId === barId && settings.workspacesFolderId === folderId;
}

const UNSUPPORTED_REASON =
  'このブラウザーではブックマークの種別（folderType）を取得できないため、対象のブックマークバーを安全に特定できません。Chrome 134 以降で使用してください。';

export class WorkspaceService {
  readonly repo: Repository;
  private readonly bookmarks: BookmarksPort;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly onChange: () => void;
  private busy = false;
  private recoveryError: string | null = null;
  private consented = false;

  constructor(deps: ServiceDeps) {
    this.bookmarks = deps.bookmarks;
    this.repo = new Repository(deps.storage);
    this.now = deps.now ?? (() => new Date());
    this.newId =
      deps.newId ?? (() => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
    this.onChange = deps.onChange ?? (() => {});
  }

  get isBusy(): boolean {
    return this.busy;
  }

  // ------------------------------------------------------------ infrastructure

  private async exclusive<T>(fn: () => Promise<T>): Promise<T> {
    if (this.busy) {
      throw new UserError('BUSY', '別の変更処理が進行中です。完了してから再度操作してください。');
    }
    this.busy = true;
    this.onChange();
    try {
      await this.requireConsent();
      return await fn();
    } finally {
      this.busy = false;
      this.onChange();
    }
  }

  private async hasConsent(): Promise<boolean> {
    this.consented ||= (await this.repo.getConsent())?.version === DATA_USE_VERSION;
    return this.consented;
  }

  /** データの取り扱いに同意するまで、ブックマークの読み取りと変更を一切行わない */
  private async requireConsent(): Promise<void> {
    if (await this.hasConsent()) return;
    throw new UserError(
      'CONSENT_REQUIRED',
      'データの取り扱いへの同意が必要です。設定画面で内容を確認してください。',
    );
  }

  private async tree(): Promise<TreeIndex> {
    await this.requireConsent();
    return loadTree(this.bookmarks);
  }

  private async requireSupported(tree: TreeIndex): Promise<void> {
    if (!supportsFolderType(tree)) throw new UserError('UNSUPPORTED', UNSUPPORTED_REASON);
  }

  private async requireSettings(): Promise<Settings> {
    const s = await this.repo.getSettings();
    if (!s) {
      throw new UserError(
        'UNCONFIGURED',
        '初期設定が完了していません。設定画面で初期設定を行ってください。',
      );
    }
    return s;
  }

  /** 未完了ジャーナルがあれば復旧を試み、残っていれば例外を投げる */
  private async requireNoJournal(): Promise<void> {
    const journal = await this.repo.getJournal();
    if (!journal) return;
    await this.recoverJournal(journal);
    if (await this.repo.getJournal()) {
      throw new UserError(
        'RECOVERY_REQUIRED',
        `未完了の処理があるため操作できません。${this.recoveryError ?? '設定画面で復旧を行ってください。'}`,
      );
    }
  }

  private async recoverJournal(journal: Journal): Promise<string | null> {
    try {
      const result =
        journal.type === 'switch'
          ? await recoverSwitch(this.bookmarks, this.repo, journal)
          : await recoverRestore(this.bookmarks, this.repo, journal);
      this.recoveryError = null;
      if (result === 'rolled-back' && journal.type === 'restore' && journal.previous) {
        // 復旧用リストアを取り消したので、それ以前の未完了の処理の復旧に戻る
        return await this.recoverJournal(journal.previous);
      }
      const messages: Record<string, string> = {
        'rolled-back': '中断された処理を検出したため、元の状態に戻しました。',
        'rolled-forward': '中断された切り替えを検出し、完了状態を確定しました。',
        'cleaned-up': '中断された復元の後処理を完了しました。',
        cleared: '',
      };
      const message = messages[result] ?? '';
      if (message) await this.result(true, message);
      return message;
    } catch (e) {
      this.recoveryError = errorMessage(e);
      await this.result(false, this.recoveryError);
      return null;
    }
  }

  private async result(ok: boolean, message: string): Promise<void> {
    await this.repo.setLastResult({ ok, message, at: this.now().toISOString() });
  }

  private configurationStatus(tree: TreeIndex, settings: Settings | null): ConfigurationStatus {
    if (!settings) return 'unverified';
    return inspect(tree, settings).issues.length === 0 ? 'valid' : 'invalid';
  }

  private async autoBackup(
    tree: TreeIndex,
    barId: string,
    folderId: string,
    settings: Settings | null,
    reason: BackupReason,
    operation?: { from?: string; to?: string },
    excludeIds?: ReadonlySet<string>,
  ): Promise<string> {
    const backup = buildBackup({
      tree,
      barId,
      folderId,
      settings,
      reason,
      operation,
      excludeIds,
      configurationStatus: this.configurationStatus(tree, settings),
      now: this.now(),
    });
    return this.repo.saveAutoBackup(
      backup,
      countNodes(backup.bookmarkBarChildren) + countNodes(backup.workspacesFolderChildren),
    );
  }

  // ------------------------------------------------------------ lifecycle

  /** 起動時：未完了の処理を検出して復旧する */
  async init(): Promise<void> {
    if (!(await this.hasConsent())) return;
    const journal = await this.repo.getJournal();
    // 中断した復元の復元元が残っていれば片付ける。準備中の復元のものを消さないよう排他で行う
    const unused = await this.repo.unusedRestoreSources();
    if (this.busy || (!journal && unused.length === 0)) return;
    await this.exclusive(async () => {
      const current = await this.repo.getJournal();
      if (current) await this.recoverJournal(current);
      await this.repo.removeUnusedRestoreSources();
    });
  }

  /** 表示した説明への同意を記録し、保留していた復旧があれば実行する */
  async acceptDataUse(version: number): Promise<{ accepted: boolean }> {
    if (version !== DATA_USE_VERSION) {
      throw new UserError(
        'CONSENT_REQUIRED',
        'データの取り扱いの説明が更新されています。画面を開き直して内容を確認してください。',
      );
    }
    await this.repo.saveConsent({ version, acceptedAt: this.now().toISOString() });
    await this.init();
    this.onChange();
    return { accepted: true };
  }

  async retryRecovery(): Promise<{ recovered: boolean }> {
    return this.exclusive(async () => {
      const journal = await this.repo.getJournal();
      if (!journal) return { recovered: true };
      await this.recoverJournal(journal);
      const remaining = await this.repo.getJournal();
      if (remaining)
        throw new UserError('RECOVERY_FAILED', this.recoveryError ?? '復旧に失敗しました。');
      return { recovered: true };
    });
  }

  /**
   * 手動で整理済みであることをユーザーが確認した場合に、未完了ジャーナルを履歴へ退避して解除する。
   * ブックマークには変更を加えない。所属先は未確認として再指定を必須にする。
   */
  async dismissJournal(confirmed: boolean): Promise<{ dismissed: boolean }> {
    if (!confirmed) throw new UserError('NOT_CONFIRMED', '確認が必要です。');
    return this.exclusive(async () => {
      const journal = await this.repo.getJournal();
      if (!journal) return { dismissed: false };
      const settings = await this.repo.getSettings();
      await this.repo.archiveJournal(journal, settings && { ...settings, requiresReassign: true });
      this.recoveryError = null;
      await this.result(true, '未完了の処理を解除しました。所属先を「再指定」で確認してください。');
      return { dismissed: true };
    });
  }

  // ------------------------------------------------------------ status

  async getStatus(): Promise<Status> {
    if (!(await this.hasConsent())) {
      return {
        state: 'consentRequired',
        settings: null,
        workspaces: [],
        activeName: null,
        issues: [],
        journal: null,
        lastResult: null,
      };
    }
    const [settings, journal, lastResult] = await Promise.all([
      this.repo.getSettings(),
      this.repo.getJournal(),
      this.repo.getLastResult(),
    ]);
    const tree = await this.tree();
    const excludeIds = stagingIds(tree, journal);
    const status: Status = {
      state: 'ready',
      settings,
      workspaces: [],
      activeName: settings?.lastKnownActiveName ?? null,
      issues: [],
      journal: journal
        ? { id: journal.id, type: journal.type, startedAt: journal.startedAt, stage: journal.stage }
        : null,
      lastResult,
    };
    if (settings && tree.has(settings.workspacesFolderId)) {
      status.workspaces = listWorkspaces(tree, settings.workspacesFolderId, excludeIds);
      const active = status.workspaces.find((w) => w.id === settings.activeWorkspaceId);
      if (active) status.activeName = active.title;
    }
    if (!supportsFolderType(tree)) {
      status.state = 'unsupported';
      status.issues.push({ code: 'UNSUPPORTED', message: UNSUPPORTED_REASON });
      return status;
    }
    if (this.busy) {
      status.state = 'busy';
      return status;
    }
    if (journal) {
      status.state = 'recoveryRequired';
      status.issues.push({
        code: 'RECOVERY_REQUIRED',
        message:
          this.recoveryError ??
          '未完了の処理があります。設定画面の「復旧を再試行」を実行してください。',
      });
      return status;
    }
    if (!settings) {
      status.state = 'unconfigured';
      return status;
    }
    status.issues = inspect(tree, settings, { excludeIds }).issues;
    status.state = status.issues.length > 0 ? 'inconsistent' : 'ready';
    return status;
  }

  async getSetupInfo(barId?: string, folderId?: string): Promise<SetupInfo> {
    const tree = await this.tree();
    const settings = await this.repo.getSettings();
    const excludeIds = stagingIds(tree, await this.repo.getJournal());
    const info: SetupInfo = {
      supported: supportsFolderType(tree),
      bars: [],
      containerCandidates: {},
      barItems: [],
      workspaces: [],
      settings,
    };
    if (!info.supported) {
      info.unsupportedReason = UNSUPPORTED_REASON;
      return info;
    }
    const bars = findRoots(tree, 'bookmarks-bar').filter((b) => !tree.isUnmodifiable(b.id));
    info.bars = bars.map((b) => ({
      id: b.id,
      title: b.title,
      folderType: b.folderType ?? '',
      syncing: b.syncing,
    }));
    const others = findRoots(tree, 'other').filter((r) => !tree.isUnmodifiable(r.id));
    for (const bar of bars) {
      const list: FolderChoice[] = [];
      const currentFolder =
        settings?.bookmarkBarId === bar.id ? tree.get(settings.workspacesFolderId) : undefined;
      for (const root of others.filter((r) => r.syncing === bar.syncing)) {
        const folders = [...tree.children(root.id)];
        // 直下以外を選択できたバージョンで保存した設定も引き続き表示する。
        if (
          currentFolder &&
          tree.isAncestor(root.id, currentFolder.id) &&
          tree.parentIdOf(currentFolder.id) !== root.id
        ) {
          folders.push(currentFolder);
        }
        for (const child of folders) {
          if (!isFolder(child) || tree.isUnmodifiable(child.id)) continue;
          if (isStagingFolder(child, excludeIds)) continue;
          list.push({
            id: child.id,
            path: tree.path(child.id),
            rootId: root.id,
            syncing: root.syncing,
          });
        }
      }
      info.containerCandidates[bar.id] = list;
    }
    const chosenBar =
      barId ?? settings?.bookmarkBarId ?? (bars.length === 1 ? bars[0]?.id : undefined);
    if (chosenBar && tree.has(chosenBar)) {
      info.barItems = tree.children(chosenBar).map((n) => ({
        id: n.id,
        title: n.title,
        isFolder: isFolder(n),
      }));
    }
    const chosenFolder = folderId ?? settings?.workspacesFolderId;
    if (chosenFolder && tree.has(chosenFolder)) {
      info.workspaces = listWorkspaces(tree, chosenFolder, excludeIds);
    }
    return info;
  }

  // ------------------------------------------------------------ switch

  async switchWorkspace(targetId: string): Promise<{ switched: boolean }> {
    return this.exclusive(async () => {
      await this.requireNoJournal();
      const settings = await this.requireSettings();
      // 同一ワークスペースの再選択は何もしない（バックアップも取らない）
      if (targetId === settings.activeWorkspaceId) return { switched: false };

      const tree = await this.tree();
      await this.requireSupported(tree);
      const current = inspect(tree, settings);
      const target = checkTarget(tree, settings, targetId);
      const issues = [...current.issues, ...target.issues];
      if (issues.length > 0) {
        throw UserError.fromIssues(
          'INCONSISTENT',
          '切り替えを中止しました（ブックマークは変更していません）。',
          issues,
        );
      }
      const fromName = current.active?.title ?? '';
      const toName = tree.get(targetId)?.title ?? '';
      const plan = planSwitch(tree, settings, targetId);

      const backupId = await this.autoBackup(
        tree,
        settings.bookmarkBarId,
        settings.workspacesFolderId,
        settings,
        'switch',
        { from: fromName, to: toName },
      );
      const newSettings: Settings = {
        ...settings,
        activeWorkspaceId: targetId,
        lastKnownActiveName: toName,
      };
      const journal: SwitchJournal = {
        id: this.newId(),
        type: 'switch',
        stage: 'moving',
        startedAt: this.now().toISOString(),
        settingsAtStart: settings,
        backupId,
        plan,
        newSettings,
      };
      await this.repo.saveJournal(journal);

      try {
        await executePlan(this.bookmarks, plan);
        const after = await this.tree();
        if (!matchesExpected(after, plan)) {
          throw new Error('切り替え後の並び順が計画と一致しません');
        }
      } catch (e) {
        const detail = errorMessage(e);
        await this.recoverJournal(journal);
        const remaining = await this.repo.getJournal();
        const message = remaining
          ? `切り替え中にエラーが発生し、元の状態に戻せませんでした（${detail}）。${this.recoveryError ?? ''}`
          : `切り替え中にエラーが発生したため、元の状態に戻しました（${detail}）。`;
        await this.result(false, message);
        throw new UserError('SWITCH_FAILED', message);
      }

      try {
        await this.repo.commit(newSettings, { ...journal, stage: 'committed' });
        await this.repo.clearJournal();
      } catch (e) {
        const message = `ブックマークの移動は完了しましたが、設定の保存に失敗しました（${errorMessage(e)}）。次回の操作時に状態を確定します。`;
        await this.result(false, message);
        throw new UserError('COMMIT_FAILED', message);
      }
      await this.result(true, `${q(toName)}に切り替えました。`);
      return { switched: true };
    });
  }

  // ------------------------------------------------------------ reassign

  async reassign(targetId: string): Promise<{ changed: boolean }> {
    return this.exclusive(async () => {
      await this.requireNoJournal();
      const settings = await this.requireSettings();
      if (targetId === settings.activeWorkspaceId && !settings.requiresReassign) {
        return { changed: false };
      }
      const tree = await this.tree();
      await this.requireSupported(tree);
      const result = inspect(tree, settings, { activeId: targetId, ignoreReassignFlag: true });
      if (result.issues.length > 0) {
        throw UserError.fromIssues(
          'REASSIGN_INVALID',
          '再指定できませんでした（設定は変更していません）。',
          result.issues,
        );
      }
      const toName = result.active?.title ?? '';
      await this.autoBackup(
        tree,
        settings.bookmarkBarId,
        settings.workspacesFolderId,
        settings,
        'reassign',
        { from: settings.lastKnownActiveName, to: toName },
      );
      const next: Settings = {
        ...settings,
        activeWorkspaceId: targetId,
        lastKnownActiveName: toName,
      };
      delete next.requiresReassign;
      await this.repo.saveSettings(next);
      await this.result(
        true,
        `現在のブックマークバーの所属ワークスペースを${q(toName)}に再指定しました（ブックマークは移動していません）。`,
      );
      return { changed: true };
    });
  }

  // ------------------------------------------------------------ settings

  async saveSettings(input: SaveSettingsInput): Promise<SaveSettingsResult> {
    return this.exclusive(async () => {
      await this.requireNoJournal();
      const tree = await this.tree();
      await this.requireSupported(tree);
      const old = await this.repo.getSettings();
      const rootsChanged =
        !old || !matchesScope(old, input.bookmarkBarId, input.workspacesFolderId);
      const roots = checkRoots(tree, input.bookmarkBarId, input.workspacesFolderId, {
        requireDirectContainer: rootsChanged,
      });
      if (roots.issues.length > 0 || !roots.bar) {
        throw UserError.fromIssues(
          'SETTINGS_INVALID',
          '設定を保存できませんでした。',
          roots.issues,
        );
      }
      const activeId = rootsChanged ? input.activeWorkspaceId : old.activeWorkspaceId;
      if (!activeId) {
        throw new UserError(
          'ACTIVE_REQUIRED',
          '現在のブックマークバーの所属ワークスペース（空のフォルダー）を選択してください。',
        );
      }
      const activeNode = tree.get(activeId);
      const missingCommonIds = new Set<string>();
      // 新しい構成の確認時だけ、旧設定のうちバーから消えた共通項目を除いた案を検証する。
      // 確認後は、画面が提示したレイアウトをそのまま再検証する。
      if (rootsChanged && old && !input.acknowledgeWarnings) {
        const previousCommonIds = new Set(commonIds(old.layout));
        for (const id of commonIds(input.layout)) {
          if (previousCommonIds.has(id) && tree.parentIdOf(id) !== input.bookmarkBarId) {
            missingCommonIds.add(id);
          }
        }
      }
      const candidate: Settings = {
        schemaVersion: 1,
        bookmarkBarId: input.bookmarkBarId,
        workspacesFolderId: input.workspacesFolderId,
        activeWorkspaceId: activeId,
        layout: input.layout
          .filter((item) => item.type !== 'common' || !missingCommonIds.has(item.id))
          .map((item) => ({ ...item })),
        lastKnownActiveName: activeNode?.title ?? old?.lastKnownActiveName,
        barSyncing: roots.bar.syncing,
      };
      if (!rootsChanged && old.requiresReassign) candidate.requiresReassign = true;

      const issues: Issue[] = [
        ...checkLayoutShape(candidate.layout),
        ...inspect(tree, candidate, { ignoreReassignFlag: true }).issues,
        ...this.layoutConflicts(tree, candidate, rootsChanged ? null : old),
      ];
      if (issues.length > 0) {
        throw UserError.fromIssues(
          'SETTINGS_INVALID',
          '設定を保存できませんでした（ブックマークは変更していません）。',
          dedupe(issues),
        );
      }

      const warnings = rootsChanged
        ? old
          ? [
              old.workspacesFolderId !== input.workspacesFolderId
                ? '格納フォルダーを変更します。既存のワークスペースの設定は引き継がれません。'
                : '対象のブックマークバーを変更します。既存のワークスペースの設定は引き継がれません。',
            ]
          : []
        : this.layoutWarnings(tree, candidate, old);
      if (missingCommonIds.size > 0) {
        warnings.push(
          `現在のブックマークバーに見つからない共通項目 ${missingCommonIds.size} 件を、新しい設定の基本項目から外します。`,
        );
        return { saved: false, warnings, missingCommonIds: [...missingCommonIds] };
      }
      if (warnings.length > 0 && !input.acknowledgeWarnings) return { saved: false, warnings };

      if (old) {
        // 設定変更前の自動バックアップ（初回設定は対象外）
        // 旧対象を特定できなければ新しい対象を保存する。その場合、参照先の異なる旧設定は組み合わせない
        const oldScopeOk =
          tree.has(old.bookmarkBarId) &&
          tree.has(old.workspacesFolderId) &&
          !tree.isAncestor(old.bookmarkBarId, old.workspacesFolderId);
        await this.autoBackup(
          tree,
          oldScopeOk ? old.bookmarkBarId : candidate.bookmarkBarId,
          oldScopeOk ? old.workspacesFolderId : candidate.workspacesFolderId,
          oldScopeOk ? old : null,
          'settings-change',
        );
      }
      await this.repo.saveSettings(candidate);
      await this.result(
        true,
        old
          ? '設定を保存しました。'
          : '初期設定を保存しました。バックアップファイルの保存をおすすめします。',
      );
      return { saved: true, warnings };
    });
  }

  /** 共通とスロットの同名、各ワークスペースでの重複スロット、可変→共通の衝突（SPEC.md §5.3, §7.2） */
  private layoutConflicts(tree: TreeIndex, s: Settings, old: Settings | null): Issue[] {
    const issues: Issue[] = [];
    const slots = new Set(slotNames(s.layout));
    for (const id of commonIds(s.layout)) {
      const node = tree.get(id);
      if (node && isFolder(node) && slots.has(node.title)) {
        issues.push({
          code: 'COMMON_SLOT_NAME',
          message: `ワークスペース共通のフォルダー${q(node.title)}と同じ名前は、切り替え対象に追加できません。`,
        });
      }
    }
    const workspaces = workspaceNodes(tree, s.workspacesFolderId);
    for (const ws of workspaces) {
      const c = classifyChildren(ws.children ?? [], s.layout, false);
      for (const name of duplicateSlotNames(c)) {
        issues.push({
          code: 'SLOT_DUPLICATE',
          message: `ワークスペース${q(ws.title)}に、表示位置を指定したフォルダー${q(name)}が複数あります。`,
        });
      }
    }
    if (old) {
      const oldSlots = new Set(slotNames(old.layout));
      const oldCommons = new Set(commonIds(old.layout));
      for (const id of commonIds(s.layout)) {
        if (oldCommons.has(id)) continue;
        const node = tree.get(id);
        if (!node || !isFolder(node) || !oldSlots.has(node.title)) continue;
        const holders = workspaces.filter((ws) =>
          (ws.children ?? []).some((c) => isFolder(c) && c.title === node.title),
        );
        if (holders.length > 0) {
          issues.push({
            code: 'SLOT_TO_COMMON_CONFLICT',
            message: `フォルダー${q(node.title)}を「ワークスペース共通」に変更すると、${holders
              .map((w) => q(w.title))
              .join(
                '、',
              )}にある同名フォルダーと重複します。先に標準のブックマークマネージャーで整理してください。`,
          });
        }
      }
    }
    return issues;
  }

  private layoutWarnings(tree: TreeIndex, s: Settings, old: Settings): string[] {
    const warnings: string[] = [];
    const newCommons = new Set(commonIds(s.layout));
    const activeName = tree.get(s.activeWorkspaceId)?.title ?? '';
    for (const id of commonIds(old.layout)) {
      if (newCommons.has(id)) continue;
      const node = tree.get(id);
      if (!node || tree.parentIdOf(id) !== s.bookmarkBarId) continue;
      warnings.push(
        `${q(node.title)}は共通項目ではなくなり、現在のワークスペース${q(activeName)}固有の項目になります。他のワークスペースでは表示されなくなります。`,
      );
    }
    const newSlots = new Set(slotNames(s.layout));
    for (const name of slotNames(old.layout)) {
      if (newSlots.has(name)) continue;
      warnings.push(
        `フォルダー${q(name)}を同名フォルダーでの切り替え対象から外します。各ワークスペースの同名フォルダーは、追加項目として表示されるようになります。`,
      );
    }
    return warnings;
  }

  // ------------------------------------------------------------ backups

  async exportBackup(barId?: string, folderId?: string): Promise<Backup> {
    const tree = await this.tree();
    const settings = await this.repo.getSettings();
    const journal = await this.repo.getJournal();
    const bar = barId ?? settings?.bookmarkBarId;
    const folder = folderId ?? settings?.workspacesFolderId;
    if (!bar || !folder) {
      throw new UserError(
        'BACKUP_SCOPE',
        'バックアップ対象を特定できません。設定画面でブックマークバーと格納フォルダーを選択してください。',
      );
    }
    const sameScope = settings?.bookmarkBarId === bar && settings.workspacesFolderId === folder;
    const scopeSettings = sameScope ? settings : null;
    const status: ConfigurationStatus =
      journal && scopeSettings ? 'unverified' : this.configurationStatus(tree, scopeSettings);
    return buildBackup({
      tree,
      barId: bar,
      folderId: folder,
      settings: scopeSettings,
      reason: 'manual',
      configurationStatus: status,
      excludeIds: stagingIds(tree, journal),
      now: this.now(),
    });
  }

  async listBackups(): Promise<BackupMeta[]> {
    await this.requireConsent();
    return this.repo.listBackups();
  }

  async getAutoBackup(id: string): Promise<Backup> {
    await this.requireConsent();
    const b = await this.repo.getBackup(id);
    if (!b) throw new UserError('BACKUP_NOT_FOUND', '指定された自動バックアップが見つかりません。');
    return b;
  }

  async deleteBackup(id: string): Promise<{ deleted: boolean }> {
    return this.exclusive(async () => ({ deleted: await this.repo.deleteBackup(id) }));
  }

  private async resolveSource(source: RestoreSource): Promise<Backup> {
    if (source.kind === 'auto') return parseBackup(await this.getAutoBackup(source.id));
    return parseBackup(source.data);
  }

  async previewRestore(
    source: RestoreSource,
    barId: string,
    folderId: string,
  ): Promise<RestorePreview> {
    await this.requireConsent();
    const backup = await this.resolveSource(source);
    const tree = await this.tree();
    await this.requireSupported(tree);
    const current = await this.repo.getSettings();
    return buildPreview(
      tree,
      backup,
      barId,
      folderId,
      !matchesScope(current, barId, folderId),
      stagingIds(tree, await this.repo.getJournal()),
    );
  }

  async restore(
    source: RestoreSource,
    barId: string,
    folderId: string,
    confirmed: boolean,
  ): Promise<{ restored: boolean; settingsPlan: RestorePreview['settingsPlan'] }> {
    if (!confirmed) {
      throw new UserError(
        'NOT_CONFIRMED',
        '復元の確認が行われていないため、何も変更していません。',
      );
    }
    return this.exclusive(async () => {
      const backup = await this.resolveSource(source);
      const tree = await this.tree();
      await this.requireSupported(tree);
      const current = await this.repo.getSettings();
      const sameScope = matchesScope(current, barId, folderId);
      checkRestoreTarget(tree, barId, folderId, !sameScope);

      // 復旧用リストア：新しいジャーナルを保存するまで、旧ジャーナルとそのバックアップの保護を維持する。
      // 旧ジャーナルは新しいジャーナルに引き継ぎ、取り消した場合は復帰、完了した場合は履歴へ退避する
      const previous = await this.repo.getJournal();
      const excludeIds = stagingIds(tree, previous);
      const opId = this.newId();
      let journal: RestoreJournal;
      try {
        // 復元元を世代整理から保護してから直前バックアップを作成する
        await this.repo.saveRestoreSource(backup, previous);
        const backupId = await this.autoBackup(
          tree,
          barId,
          folderId,
          sameScope ? current : null,
          'pre-restore',
          undefined,
          excludeIds,
        );
        journal = {
          id: opId,
          type: 'restore',
          stage: 'building',
          startedAt: this.now().toISOString(),
          settingsAtStart: current,
          backupId,
          barId,
          folderId,
          stagingTitle: stagingTitle(opId),
          originalBar: tree.children(barId).map((n) => n.id),
          originalFolder: tree
            .children(folderId)
            .filter((n) => !isStagingFolder(n, excludeIds))
            .map((n) => n.id),
          ...(previous ? { previous } : {}),
        };
        await this.repo.saveJournal(journal);
      } catch (e) {
        // ブックマークは未変更。後始末の失敗で本来の原因を隠さない
        await this.repo.removeUnusedRestoreSources().catch(() => {});
        throw e;
      }
      this.recoveryError = null;
      const undone = previous
        ? '元の状態に戻しました。以前の未完了の処理が残っています。'
        : '元の状態に戻しました。';

      let done: RestoreJournal;
      try {
        done = await performRestore(
          { bookmarks: this.bookmarks, repo: this.repo },
          journal,
          backup,
        );
      } catch (e) {
        const detail = errorMessage(e);
        const latest = ((await this.repo.getJournal()) as RestoreJournal | null) ?? journal;
        let message: string;
        try {
          await rollbackRestore(this.bookmarks, this.repo, latest);
          await this.repo.abandonRestore(latest);
          message = `復元中にエラーが発生しました（${detail}）。${undone}`;
        } catch (re) {
          this.recoveryError = errorMessage(re);
          message = `復元中にエラーが発生し、元の状態に戻せませんでした（${detail}）。${this.recoveryError}`;
        }
        await this.result(false, message);
        throw new UserError('RESTORE_FAILED', message);
      }

      // 復元後の設定。有効な設定でも、実際の構成で検証できなければ再指定必須にする
      let newSettings = done.newSettings ?? null;
      if (newSettings && !newSettings.requiresReassign) {
        const after = await this.tree();
        if (
          inspect(after, newSettings, { excludeIds: stagingIds(after, done) }).issues.length > 0
        ) {
          newSettings = { ...newSettings, requiresReassign: true };
        }
      }
      try {
        await this.repo.commit(newSettings, { ...done, newSettings, stage: 'committed' });
      } catch (e) {
        // コミットできなければ元に戻す
        const message = `復元結果を確定できませんでした（${errorMessage(e)}）。`;
        try {
          await rollbackRestore(this.bookmarks, this.repo, done);
          await this.repo.abandonRestore(done);
          await this.result(false, `${message}${undone}`);
        } catch (re) {
          this.recoveryError = errorMessage(re);
          await this.result(false, `${message}${this.recoveryError}`);
        }
        throw new UserError('RESTORE_FAILED', message);
      }
      try {
        await cleanupStaging(this.bookmarks, this.repo, done);
        await this.repo.finishRestore(done);
      } catch (e) {
        this.recoveryError = `復元は完了しましたが、一時フォルダーの後処理に失敗しました（${errorMessage(e)}）。「復旧を再試行」を実行してください。`;
        await this.result(false, this.recoveryError);
        throw new UserError('RESTORE_CLEANUP_FAILED', this.recoveryError);
      }
      const plan: RestorePreview['settingsPlan'] = !newSettings
        ? 'unconfigured'
        : newSettings.requiresReassign
          ? 'requires-reassign'
          : 'apply';
      const tail =
        plan === 'apply'
          ? ''
          : plan === 'requires-reassign'
            ? '所属先を「再指定」で確認してください。'
            : '初期設定を行ってください。';
      await this.result(true, `バックアップから復元しました。${tail}`);
      return { restored: true, settingsPlan: plan };
    });
  }
}

function dedupe(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => (seen.has(i.message) ? false : (seen.add(i.message), true)));
}
