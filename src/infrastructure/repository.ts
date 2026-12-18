// chrome.storage.local 上の永続化（設定・ジャーナル・自動バックアップ）。
import type { SwitchPlan } from '../domain/plan';
import { UserError, errorMessage } from '../shared/errors';
import type { Backup, BackupMeta, LastResult, Settings } from '../shared/types';
import type { StoragePort } from './ports';

export const MAX_AUTO_BACKUPS = 5;
const MAX_ARCHIVED_JOURNALS = 5;

const K = {
  settings: 'settings',
  journal: 'journal',
  backupIndex: 'backupIndex',
  restoreSource: 'restoreSource',
  journalArchive: 'journalArchive',
  lastResult: 'lastResult',
} as const;
const backupKey = (id: string) => `backup:${id}`;

interface JournalBase {
  id: string;
  startedAt: string;
  settingsAtStart: Settings | null;
  /** 変更直前の自動バックアップ */
  backupId?: string;
}

export interface SwitchJournal extends JournalBase {
  type: 'switch';
  stage: 'moving' | 'committed';
  plan: SwitchPlan;
  newSettings: Settings;
}

export interface RestoreJournal extends JournalBase {
  type: 'restore';
  stage: 'building' | 'swapping' | 'committed';
  barId: string;
  folderId: string;
  stagingTitle: string;
  stagingId?: string;
  staging?: { newBar: string; newFolder: string; oldBar: string; oldFolder: string };
  /** 復元開始時のバー・格納フォルダーの子 ID の並び */
  originalBar: string[];
  originalFolder: string[];
  /** 復元で作成したバー・格納フォルダー直下のノード ID（作成順） */
  newBarIds?: string[];
  newFolderIds?: string[];
  newSettings?: Settings | null;
}

export type Journal = SwitchJournal | RestoreJournal;

export function storageError(e: unknown): UserError {
  const msg = errorMessage(e);
  if (/quota/i.test(msg)) {
    return new UserError(
      'STORAGE_QUOTA',
      '拡張機能のローカルストレージの容量が不足しているため、処理を中止しました。設定画面でバックアップファイルを保存し、不要な自動バックアップを削除してから再試行してください。',
    );
  }
  return new UserError(
    'STORAGE_FAILED',
    `ローカルストレージへの保存に失敗したため、処理を中止しました（${msg}）。`,
  );
}

export class Repository {
  constructor(private readonly storage: StoragePort) {}

  private async getOne<T>(key: string): Promise<T | undefined> {
    const res = await this.storage.get([key]);
    return res[key] as T | undefined;
  }

  private async put(items: Record<string, unknown>): Promise<void> {
    try {
      await this.storage.set(items);
    } catch (e) {
      throw storageError(e);
    }
  }

  async getSettings(): Promise<Settings | null> {
    return (await this.getOne<Settings>(K.settings)) ?? null;
  }

  async saveSettings(settings: Settings | null): Promise<void> {
    if (settings === null) await this.storage.remove([K.settings]);
    else await this.put({ [K.settings]: settings });
  }

  async getJournal(): Promise<Journal | null> {
    return (await this.getOne<Journal>(K.journal)) ?? null;
  }

  async saveJournal(journal: Journal): Promise<void> {
    await this.put({ [K.journal]: journal });
  }

  /** 設定とジャーナルの段階を一度の書き込みで保存する（コミット） */
  async commit(settings: Settings | null, journal: Journal): Promise<void> {
    if (settings === null) {
      await this.put({ [K.journal]: journal });
      await this.storage.remove([K.settings]);
    } else {
      await this.put({ [K.settings]: settings, [K.journal]: journal });
    }
  }

  async clearJournal(): Promise<void> {
    await this.storage.remove([K.journal, K.restoreSource]);
  }

  /** 未解決のジャーナルを消去せずに履歴へ退避する */
  async archiveJournal(journal: Journal): Promise<void> {
    const archive = (await this.getOne<Journal[]>(K.journalArchive)) ?? [];
    await this.put({ [K.journalArchive]: [journal, ...archive].slice(0, MAX_ARCHIVED_JOURNALS) });
    await this.storage.remove([K.journal]);
  }

  async listBackups(): Promise<BackupMeta[]> {
    return (await this.getOne<BackupMeta[]>(K.backupIndex)) ?? [];
  }

  async getBackup(id: string): Promise<Backup | undefined> {
    return this.getOne<Backup>(backupKey(id));
  }

  /**
   * 自動バックアップを保存し、成功を確認してから古い世代を整理する。
   * 失敗した場合は UserError を投げる（呼び出し側は変更処理を開始しない）。
   */
  async saveAutoBackup(backup: Backup, nodeCount: number): Promise<string> {
    const id = `${Date.parse(backup.createdAt) || Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const meta: BackupMeta = {
      id,
      createdAt: backup.createdAt,
      reason: backup.reason,
      operation: backup.operation,
      nodeCount,
      configurationStatus: backup.configurationStatus,
    };
    const index = await this.listBackups();
    await this.put({ [backupKey(id)]: backup, [K.backupIndex]: [meta, ...index] });
    // 永続化の確認
    const check = await this.getBackup(id);
    if (!check) throw storageError(new Error('verification failed'));
    await this.prune();
    return id;
  }

  private async protectedBackupIds(): Promise<Set<string>> {
    const journal = await this.getJournal();
    return new Set(journal?.backupId ? [journal.backupId] : []);
  }

  private async prune(): Promise<void> {
    const index = await this.listBackups();
    const protectedIds = await this.protectedBackupIds();
    const keep: BackupMeta[] = [];
    const drop: BackupMeta[] = [];
    index.forEach((m, i) => (i < MAX_AUTO_BACKUPS || protectedIds.has(m.id) ? keep : drop).push(m));
    if (drop.length === 0) return;
    await this.put({ [K.backupIndex]: keep });
    await this.storage.remove(drop.map((m) => backupKey(m.id)));
  }

  async deleteBackup(id: string): Promise<boolean> {
    const protectedIds = await this.protectedBackupIds();
    if (protectedIds.has(id)) {
      throw new UserError(
        'BACKUP_PROTECTED',
        'このバックアップは未完了の処理の復旧に使用されるため削除できません。',
      );
    }
    const index = await this.listBackups();
    if (!index.some((m) => m.id === id)) return false;
    await this.put({ [K.backupIndex]: index.filter((m) => m.id !== id) });
    await this.storage.remove([backupKey(id)]);
    return true;
  }

  /** 復元元データを世代整理の対象外として確保する */
  async saveRestoreSource(backup: Backup): Promise<void> {
    await this.put({ [K.restoreSource]: backup });
  }

  async getRestoreSource(): Promise<Backup | undefined> {
    return this.getOne<Backup>(K.restoreSource);
  }

  async getLastResult(): Promise<LastResult | null> {
    return (await this.getOne<LastResult>(K.lastResult)) ?? null;
  }

  async setLastResult(result: LastResult): Promise<void> {
    try {
      await this.storage.set({ [K.lastResult]: result });
    } catch {
      // 表示用のみ。失敗しても処理結果には影響しない
    }
  }
}
