// Extension Service Worker。すべての変更要求をここで受け付ける。
import { chromeBookmarks, chromeStorage } from '../infrastructure/chrome';
import { UserError, errorMessage } from '../shared/errors';
import { WORKSPACE_STATE_CHANGED, type Request, type Response } from '../shared/messages';
import type { Status } from '../shared/types';
import { WorkspaceService } from './service';

const APP = 'Bookmark Bar Workspaces';

let refreshTimer: ReturnType<typeof setTimeout> | undefined;
function scheduleActionRefresh(delay = 300): void {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refreshAction(), delay);
}

const service = new WorkspaceService({
  bookmarks: chromeBookmarks,
  storage: chromeStorage,
  onChange: () => {
    scheduleActionRefresh(0);
    if (!service.isBusy) {
      // 設定画面を開いていない場合は通知の受信先がない。
      void chrome.runtime.sendMessage({ type: WORKSPACE_STATE_CHANGED }).catch(() => {});
    }
  },
});

async function refreshAction(): Promise<void> {
  let status: Status;
  try {
    status = await service.getStatus();
  } catch (e) {
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.action.setTitle({ title: `${APP}\n状態を取得できません: ${errorMessage(e)}` });
    return;
  }
  const name = status.activeName ?? '（未設定）';
  const lines: Record<Status['state'], [string, string]> = {
    ready: ['', `現在: ${name}`],
    busy: ['…', `処理中…（現在: ${name}）`],
    consentRequired: ['?', 'データの取り扱いの確認が必要です'],
    unconfigured: ['?', '初期設定が必要です'],
    unsupported: ['!', 'このブラウザーには対応していません'],
    inconsistent: ['!', `現在: ${name}（未確認）\n不整合があります。クリックして確認してください`],
    recoveryRequired: ['!', '未完了の処理があります。設定画面で復旧してください'],
  };
  const [badge, detail] = lines[status.state];
  await chrome.action.setBadgeText({ text: badge });
  if (badge) {
    await chrome.action.setBadgeBackgroundColor({
      color: status.state === 'busy' ? '#2563eb' : '#d97706',
    });
  }
  await chrome.action.setTitle({ title: `${APP}\n${detail}` });
}

async function handle(req: Request): Promise<unknown> {
  switch (req.type) {
    case 'getStatus':
      return service.getStatus();
    case 'acceptDataUse':
      return service.acceptDataUse(req.payload.version);
    case 'getSetupInfo':
      return service.getSetupInfo(req.payload.barId, req.payload.folderId);
    case 'switchWorkspace':
      return service.switchWorkspace(req.payload.targetId);
    case 'reassign':
      return service.reassign(req.payload.targetId);
    case 'saveSettings':
      return service.saveSettings(req.payload);
    case 'exportBackup':
      return service.exportBackup(req.payload.barId, req.payload.folderId);
    case 'listBackups':
      return service.listBackups();
    case 'getAutoBackup':
      return service.getAutoBackup(req.payload.id);
    case 'deleteBackup':
      return service.deleteBackup(req.payload.id);
    case 'previewRestore':
      return service.previewRestore(req.payload.source, req.payload.barId, req.payload.folderId);
    case 'restore':
      return service.restore(
        req.payload.source,
        req.payload.barId,
        req.payload.folderId,
        req.payload.confirmed,
      );
    case 'retryRecovery':
      return service.retryRecovery();
    case 'dismissJournal':
      return service.dismissJournal(req.payload.confirmed);
  }
}

chrome.runtime.onMessage.addListener((message: Request, sender, sendResponse) => {
  // 自拡張機能のページからの要求のみ受け付ける
  if (sender.id !== chrome.runtime.id) return false;
  handle(message)
    .then((data) => sendResponse({ ok: true, data } satisfies Response<unknown>))
    .catch((e: unknown) => {
      const error =
        e instanceof UserError
          ? { code: e.code, message: e.message }
          : { code: 'INTERNAL', message: `予期しないエラーが発生しました: ${errorMessage(e)}` };
      if (!(e instanceof UserError)) console.error('[bbw]', error.message);
      sendResponse({ ok: false, error } satisfies Response<unknown>);
    })
    .finally(() => scheduleActionRefresh(0));
  return true;
});

// 標準機能による編集（名称変更・追加・移動など）をツールチップと警告バッジへ反映する。
// 自身の処理中のイベントは無視し、完了後にまとめて更新する。
const onBookmarkEvent = () => {
  if (!service.isBusy) scheduleActionRefresh();
};
chrome.bookmarks.onCreated.addListener(onBookmarkEvent);
chrome.bookmarks.onRemoved.addListener(onBookmarkEvent);
chrome.bookmarks.onChanged.addListener(onBookmarkEvent);
chrome.bookmarks.onMoved.addListener(onBookmarkEvent);
chrome.bookmarks.onChildrenReordered.addListener(onBookmarkEvent);
chrome.bookmarks.onImportEnded.addListener(onBookmarkEvent);
chrome.storage.onChanged.addListener((_changes, area) => {
  if (area === 'local' && !service.isBusy) scheduleActionRefresh();
});

chrome.runtime.onInstalled.addListener(() => scheduleActionRefresh(0));
chrome.runtime.onStartup.addListener(() => scheduleActionRefresh(0));

// 起動時（ブラウザー起動・拡張機能更新・Service Worker 再起動）に未完了の処理を検出する
void service
  .init()
  .catch((e: unknown) => console.error('[bbw] init failed', errorMessage(e)))
  .finally(() => scheduleActionRefresh(0));
