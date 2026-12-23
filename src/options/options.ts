import { backupFileName, MAX_BACKUP_FILE_BYTES, serializeBackup } from '../backup/format';
import { call } from '../shared/client';
import { byId, clear, formatDate, h, multiline } from '../shared/dom';
import { WORKSPACE_STATE_CHANGED, type RestoreSource } from '../shared/messages';
import { DATA_USE_VERSION } from '../shared/types';
import type {
  BackupMeta,
  BackupReason,
  LayoutItem,
  RestorePreview,
  SetupInfo,
  Status,
  WorkspaceInfo,
} from '../shared/types';

const consentEl = byId('consent');
const pageEl = byId('page');
const toast = byId('toast');
const toastMessage = byId('toast-message');
const toastDismiss = byId('toast-dismiss');
const currentWorkspaceEl = byId('current-workspace');
const currentWorkspaceNameEl = byId('current-workspace-name');
const statusEl = byId('status-section');
const setupEl = byId('setup');
const barLayoutEl = byId('bar-layout-editor');
const assignmentEl = byId<HTMLDetailsElement>('assignment');
const reassignEl = byId('reassign');
const backupEl = byId('backup');
const navigation = Array.from(document.querySelectorAll<HTMLAnchorElement>('.navigation a'));

function renderPage(): void {
  const assignmentRequested = location.hash === '#assignment';
  const hash = assignmentRequested ? '#layout' : location.hash;
  const current = navigation.find((link) => link.hash === hash) ?? navigation[0];
  for (const link of navigation) {
    const selected = link === current;
    byId(link.hash.slice(1)).hidden = !selected;
    if (selected) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (assignmentRequested) assignmentEl.open = true;
}

let status: Status | null = null;
let info: SetupInfo | null = null;
let busy = false;
let refreshTask: Promise<void> | undefined;
let refreshRequested = false;

// ---------------------------------------------------------------- helpers

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function sameSettings(a: Status['settings'] | undefined, b: Status['settings']): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
let toastAnimation: Animation | undefined;

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function hideToast(): void {
  toastAnimation?.cancel();
  toastAnimation = undefined;
  delete toast.dataset.kind;
  clear(toastMessage);
  toastDismiss.hidden = true;
}

function dismissToast(): void {
  clearTimeout(toastTimer);
  if (!toast.dataset.kind) return;
  if (reducedMotion()) {
    hideToast();
    return;
  }
  toastAnimation?.cancel();
  const out = toast.animate(
    [
      { opacity: 1, transform: 'translateY(0)' },
      { opacity: 0, transform: 'translateY(-16px)' },
    ],
    { duration: 320, easing: 'ease-in', fill: 'forwards' },
  );
  out.onfinish = hideToast;
  toastAnimation = out;
}

function showToast(kind: 'ok' | 'error' | 'warn' | 'info', text: string): void {
  clearTimeout(toastTimer);
  toastAnimation?.cancel();
  toast.dataset.kind = kind;
  toastMessage.replaceChildren(multiline(text));
  toastDismiss.hidden = false;
  if (!reducedMotion()) {
    toastAnimation = toast.animate(
      [
        { opacity: 0, transform: 'translateY(-32px) scale(0.96)' },
        { opacity: 1, transform: 'translateY(0) scale(1)' },
      ],
      { duration: 480, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    );
  }
  toastTimer = setTimeout(dismissToast, kind === 'error' || kind === 'warn' ? 10000 : 5000);
}

toastDismiss.addEventListener('click', dismissToast);

async function guarded(fn: () => Promise<void> | void): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    await refreshTask;
    await fn();
  } catch (e) {
    showToast('error', errText(e));
  } finally {
    busy = false;
    await refresh();
  }
}

const syncLabel = (syncing: boolean | undefined) =>
  syncing === true ? 'アカウント側（同期）' : syncing === false ? 'ローカル側' : '同期区分不明';

function selectField(
  id: string,
  label: string,
  select: HTMLSelectElement,
  help?: string,
  /** 'info'・'warn' は欄全体にかかる案内で、ほかのメッセージと同じボックスで表示する */
  helpKind: 'help' | 'info' | 'warn' = 'help',
): HTMLElement {
  const labelEl = h('label', {}, label);
  select.id = id;
  labelEl.htmlFor = id;
  const helpEl = help
    ? h('p', { class: helpKind === 'help' ? 'help' : `notice ${helpKind}` }, help)
    : null;
  if (helpEl) {
    helpEl.id = `${select.id}-help`;
    select.setAttribute('aria-describedby', helpEl.id);
  }
  return h('div', { class: 'field' }, labelEl, select, helpEl);
}

const REASON_LABEL: Record<BackupReason, string> = {
  manual: '手動',
  switch: '切り替え',
  'settings-change': '設定変更',
  reassign: '再指定',
  'pre-restore': '復元前',
  recovery: '復旧用',
};

function describeBackup(m: {
  reason: BackupReason;
  operation?: { from?: string; to?: string };
}): string {
  const label = REASON_LABEL[m.reason];
  if (m.operation && (m.operation.from || m.operation.to)) {
    return `${label} ${m.operation.from ?? '?'} → ${m.operation.to ?? '?'}`;
  }
  return label;
}

// ---------------------------------------------------------------- status

function renderStatus(): void {
  currentWorkspaceEl.hidden = !status?.settings;
  const workspaceName = status?.settings ? (status.activeName ?? '（不明）') : '';
  if (currentWorkspaceNameEl.textContent !== workspaceName) {
    currentWorkspaceNameEl.textContent = workspaceName;
  }
  clear(statusEl);
  // 正常時は何も表示しない。異常がある時と、直近の操作が失敗した時だけ表示する
  const failedResult = status?.lastResult && !status.lastResult.ok ? status.lastResult : null;
  const hasAlert = Boolean(status && (status.issues.length > 0 || status.journal || failedResult));
  statusEl.hidden = !hasAlert;
  if (!status || !hasAlert) return;
  const labels: Record<Status['state'], string> = {
    ready: '正常',
    busy: '処理中',
    consentRequired: 'データの取り扱いの確認が必要です',
    unconfigured: '初期設定が必要です',
    unsupported: '対応していない環境です',
    inconsistent: '不整合があります（切り替えを停止中）',
    recoveryRequired: '復旧が必要です（通常操作を停止中）',
  };
  if (status.state !== 'ready') {
    statusEl.append(
      h('span', { class: 'status-state', 'data-state': status.state }, labels[status.state]),
    );
  }
  if (status.issues.length > 0) {
    statusEl.append(
      h(
        'div',
        { class: `notice ${status.state === 'recoveryRequired' ? 'error' : 'warn'}` },
        h('ul', {}, ...status.issues.map((i) => h('li', {}, multiline(i.message)))),
      ),
    );
  }
  if (failedResult) {
    statusEl.append(
      h(
        'div',
        { class: 'notice error' },
        multiline(
          `直近の操作に失敗しました（${formatDate(failedResult.at)}）\n${failedResult.message}`,
        ),
      ),
    );
  }
  if (status.journal) {
    statusEl.append(
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            class: 'primary',
            onclick: () =>
              void guarded(async () => {
                await call('retryRecovery', {});
                showToast('ok', '復旧しました。');
              }),
          },
          '復旧を再試行',
        ),
        h(
          'button',
          {
            class: 'danger',
            onclick: () =>
              void guarded(async () => {
                const ok = confirm(
                  '未完了の処理を解除します。\n\nブックマークは変更しません。標準のブックマークマネージャーで手動で整理済みの場合のみ実行してください。解除後は「ワークスペース」タブで「ワークスペースを指定しなおす」を開いてください。\n\n実行しますか？',
                );
                if (!ok) return;
                await call('dismissJournal', { confirmed: true });
                showToast(
                  'ok',
                  '未完了の処理を解除しました。「ワークスペース」タブで「ワークスペースを指定しなおす」を開いてください。',
                );
              }),
          },
          '手動で整理済みとして解除',
        ),
      ),
      h(
        'p',
        { class: 'help' },
        '復旧できない場合は、',
        Object.assign(h('a', {}, 'バックアップ・復元'), { href: '#backups' }),
        'で現状をファイルに保存したうえで、自動バックアップからの復元を検討してください。',
      ),
    );
  }
}

// ---------------------------------------------------------------- setup

type Row = {
  key: string;
  kind: 'common' | 'slot' | 'free';
  /** バー上のノード ID（欠落行は undefined） */
  nodeId?: string;
  /** 欠落した共通項目の ID */
  commonId?: string;
  title: string;
  isFolder: boolean;
  missing: boolean;
};

const LAYOUT_LABELS = {
  common: 'ワークスペース共通',
  workspace: 'ワークスペース別',
  basic: '基本項目',
  additional: '追加項目',
};

interface SetupForm {
  barId: string | undefined;
  folderId: string | undefined;
  activeId: string | undefined;
  fixed: Row[];
  free: Row[];
}

let form: SetupForm | null = null;
let setupDirty = false;
let setupStale = false;
let rowSeq = 0;
const nextKey = () => `r${++rowSeq}`;

function buildRows(si: SetupInfo, barId: string | undefined): { fixed: Row[]; free: Row[] } {
  const items = si.barItems;
  const s = si.settings;
  const used = new Set<string>();
  const fixed: Row[] = [];
  if (s && s.bookmarkBarId === barId) {
    for (const l of s.layout) {
      if (l.type === 'common') {
        const node = items.find((i) => i.id === l.id);
        if (node) {
          used.add(node.id);
          fixed.push({
            key: nextKey(),
            kind: 'common',
            nodeId: node.id,
            title: node.title,
            isFolder: node.isFolder,
            missing: false,
          });
        } else {
          fixed.push({
            key: nextKey(),
            kind: 'common',
            commonId: l.id,
            title: '（バー上に見つからない共通項目）',
            isFolder: false,
            missing: true,
          });
        }
      } else {
        const node = items.find((i) => i.isFolder && i.title === l.name && !used.has(i.id));
        if (node) {
          used.add(node.id);
          fixed.push({
            key: nextKey(),
            kind: 'slot',
            nodeId: node.id,
            title: node.title,
            isFolder: true,
            missing: false,
          });
        } else {
          fixed.push({
            key: nextKey(),
            kind: 'slot',
            title: l.name,
            isFolder: true,
            missing: true,
          });
        }
      }
    }
    const free = items
      .filter((i) => !used.has(i.id))
      .map((i): Row => ({
        key: nextKey(),
        kind: 'free',
        nodeId: i.id,
        title: i.title,
        isFolder: i.isFolder,
        missing: false,
      }));
    return { fixed, free };
  }
  // 初期設定：現在のバーの並び順を初期値とし、すべて共通として提示する
  return {
    fixed: items.map((i) => ({
      key: nextKey(),
      kind: 'common',
      nodeId: i.id,
      title: i.title,
      isFolder: i.isFolder,
      missing: false,
    })),
    free: [],
  };
}

function applySetup(
  nextInfo: SetupInfo,
  barId?: string,
  folderId?: string,
  keepRows = false,
): void {
  info = nextInfo;
  const s = info.settings;
  const bar = barId ?? s?.bookmarkBarId ?? (info.bars.length === 1 ? info.bars[0]?.id : undefined);
  const folder = folderId ?? (bar === s?.bookmarkBarId ? s?.workspacesFolderId : undefined);
  const rows = keepRows && form ? { fixed: form.fixed, free: form.free } : buildRows(info, bar);
  form = {
    barId: bar,
    folderId: folder,
    activeId: keepRows ? form?.activeId : undefined,
    fixed: rows.fixed,
    free: rows.free,
  };
}

async function changeSetupScope(
  barId?: string,
  folderId?: string,
  keepRows = false,
): Promise<void> {
  applySetup(await call('getSetupInfo', { barId, folderId }), barId, folderId, keepRows);
  setupDirty = true;
}

function resetSetup(): void {
  form = null;
  setupDirty = false;
  setupStale = false;
}

function layoutFromForm(f: SetupForm): LayoutItem[] {
  return f.fixed.map((r): LayoutItem =>
    r.kind === 'slot'
      ? { type: 'slot', name: r.title }
      : { type: 'common', id: r.nodeId ?? r.commonId ?? '' },
  );
}

function rootsChanged(): boolean {
  const s = info?.settings;
  return !s || s.bookmarkBarId !== form?.barId || s.workspacesFolderId !== form?.folderId;
}

function setupRequirement(): string | undefined {
  if (!form?.barId || !form.folderId) {
    return '対象のブックマークバーと格納フォルダーを選択してください。';
  }
  if (rootsChanged() && !info?.workspaces.some((w) => w.id === form?.activeId && w.empty)) {
    return '現在のブックマークバーの所属ワークスペースとして、空のフォルダーを選択してください。';
  }
}

function setupSaveDisabled(): boolean {
  return busy || setupStale || Boolean(setupRequirement());
}

function setupActions() {
  const saveButton = h(
    'button',
    { class: 'primary', disabled: setupSaveDisabled(), onclick: () => void saveSetup() },
    '設定を保存',
  );
  const element = h(
    'div',
    { class: 'form-actions' },
    saveButton,
    h('button', { onclick: () => void guarded(resetSetup) }, '変更を取り消す'),
  );
  return { element, saveButton };
}

function renderSetup(): void {
  clear(setupEl);
  if (!info || !form) return;
  const f = form;
  if (setupStale) {
    setupEl.append(
      h(
        'p',
        { class: 'notice warn' },
        '編集中にワークスペースまたは設定が変更されました。「変更を取り消す」で最新の設定を読み込んでください。',
      ),
    );
  }
  if (!info.supported) {
    setupEl.append(
      h('div', { class: 'notice error' }, info.unsupportedReason ?? '対応していない環境です。'),
    );
    return;
  }
  if (!info.settings) {
    setupEl.append(
      h(
        'div',
        { class: 'notice info' },
        h(
          'ol',
          { class: 'setup-steps' },
          h(
            'li',
            {},
            'ブックマークマネージャーの「その他のブックマーク」の直下に、ワークスペースを格納するフォルダー（以下、格納フォルダー）を作り、その中にワークスペース用のフォルダーを作成します。',
          ),
          h('li', {}, '格納フォルダーと、現在のブックマークバーの所属ワークスペースを選びます。'),
          h(
            'li',
            {},
            '必要に応じて「ブックマークバー」タブで項目を分類し、「設定を保存」を押します。',
          ),
        ),
      ),
    );
  }

  const scopeGroup = h('div', { class: 'panel-group' });
  setupEl.append(scopeGroup);

  // 対象バー
  if (info.bars.length > 1) {
    const sel = h(
      'select',
      {
        onchange: () => void guarded(() => changeSetupScope(sel.value || undefined)),
      },
      h('option', { value: '' }, '選択してください'),
      ...info.bars.map((b) =>
        h(
          'option',
          { value: b.id, selected: b.id === f.barId },
          `${b.title}（${syncLabel(b.syncing)}）`,
        ),
      ),
    );
    scopeGroup.append(selectField('setup-bar', '対象ブックマークバー', sel));
  } else if (info.bars.length === 0) {
    setupEl.append(
      h('div', { class: 'notice error' }, '変更可能なブックマークバーが見つかりません。'),
    );
    return;
  }
  const actions = setupActions();
  setupEl.append(actions.element);

  // 格納フォルダー
  const candidates = f.barId ? (info.containerCandidates[f.barId] ?? []) : [];
  const hasCandidates = f.barId
    ? candidates.length > 0
    : Object.values(info.containerCandidates).some((folders) => folders.length > 0);
  const folderPlaceholder = f.barId ? '選択してください' : '先に対象ブックマークバーを選択';
  const folderSel = h(
    'select',
    {
      disabled: candidates.length === 0,
      onchange: () =>
        void guarded(() => changeSetupScope(f.barId, folderSel.value || undefined, true)),
    },
    h('option', { value: '' }, hasCandidates ? folderPlaceholder : '（候補がありません）'),
    ...candidates.map((c) => h('option', { value: c.id, selected: c.id === f.folderId }, c.path)),
  );
  scopeGroup.append(
    selectField(
      'setup-folder',
      'ワークスペースを格納するフォルダー',
      folderSel,
      hasCandidates ? undefined : '「すべてのブックマーク」の直下にフォルダーを作成してください。',
      'warn',
    ),
  );
  // 現在のワークスペース（初期設定時・対象変更時のみ）
  if (rootsChanged()) {
    const hasWorkspaces = Boolean(f.folderId) && info.workspaces.length > 0;
    const assignmentPlaceholder = f.folderId ? '（候補がありません）' : '先に格納フォルダーを選択';
    if (info.settings) {
      const folderChanged = info.settings.workspacesFolderId !== f.folderId;
      scopeGroup.append(
        h(
          'div',
          { class: 'notice warn' },
          multiline(
            folderChanged
              ? '格納フォルダーを変更すると、既存のワークスペースの設定は引き継がれず、新しい格納フォルダーにワークスペースを設定する必要があります。\n今ブックマークバーにある項目は、新しい格納フォルダーで選ぶ所属ワークスペースのものになります。ほかのワークスペースは旧格納フォルダーにそのまま残るので、必要なものはブックマークマネージャーで新しい格納フォルダーにコピーしてください。'
              : '対象のブックマークバーを変更すると、既存のワークスペースの設定は引き継がれず、新しいブックマークバーに合わせて設定しなおす必要があります。\nブックマークは変更しないので、既存のワークスペースはそのまま残ります。',
          ),
        ),
      );
    }
    const activeSel = h(
      'select',
      {
        disabled: !hasWorkspaces,
        onchange: () => {
          f.activeId = activeSel.value || undefined;
          setupDirty = true;
          actions.saveButton.disabled = setupSaveDisabled();
          renderBarLayout();
        },
      },
      h('option', { value: '' }, hasWorkspaces ? '選択してください' : assignmentPlaceholder),
      ...info.workspaces.map((w: WorkspaceInfo) =>
        h(
          'option',
          { value: w.id, selected: w.id === f.activeId },
          w.empty ? w.label : `${w.label}（空ではありません）`,
        ),
      ),
    );
    scopeGroup.append(
      selectField(
        'setup-assignment',
        '現在のブックマークバーの所属ワークスペース',
        activeSel,
        hasWorkspaces
          ? '現在のブックマークバーにあるワークスペース別の項目が、どのワークスペースのものかを選びます。空のフォルダーを選んでください。'
          : f.folderId
            ? '格納フォルダーの中に、ワークスペース用の空のフォルダーを作成してください。'
            : undefined,
        hasWorkspaces ? 'info' : 'warn',
      ),
    );
  }

  if (f.folderId) {
    const currentSettings = status?.settings;
    const savedScope =
      currentSettings?.bookmarkBarId === f.barId &&
      currentSettings?.workspacesFolderId === f.folderId;
    const workspaces = savedScope ? (status?.workspaces ?? []) : info.workspaces;
    const activeId = savedScope ? currentSettings?.activeWorkspaceId : undefined;
    if (!workspaces.length && rootsChanged()) return;
    // 一覧はその場で切り替える操作用で「設定を保存」の対象ではないため、フォームの外に置く
    setupEl.append(
      h(
        'div',
        { class: 'panel-group workspace-overview' },
        h('h3', {}, 'すべてのワークスペース'),
        workspaces.length
          ? h(
              'ul',
              { class: 'workspace-list', 'aria-label': '格納フォルダー内のワークスペース' },
              ...workspaces.map((workspace) => {
                const active = workspace.id === activeId;
                const name = h('span', {}, workspace.label);
                if (!savedScope || active) {
                  return h(
                    'li',
                    { 'aria-current': active ? 'true' : 'false' },
                    h(
                      'div',
                      { class: 'workspace-entry' },
                      name,
                      active ? h('span', { class: 'muted' }, '選択中') : null,
                    ),
                  );
                }

                const action = h('span', { class: 'muted' }, '切り替え');
                const button = h(
                  'button',
                  {
                    class: 'workspace-entry',
                    disabled: busy || status?.state !== 'ready',
                    'aria-label': `${workspace.label} に切り替える`,
                    onclick: () =>
                      void guarded(async () => {
                        button.disabled = true;
                        action.textContent = '切り替え中…';
                        await call('switchWorkspace', { targetId: workspace.id });
                      }),
                  },
                  name,
                  action,
                );
                return h('li', {}, button);
              }),
            )
          : h(
              'p',
              { class: 'help' },
              '格納フォルダー内にワークスペース用のフォルダーを作成してください。',
            ),
      ),
    );
  }
}

function renderBarLayout({ revealFocusedItem = false, removedBasicItem = false } = {}): void {
  const focusKey = barLayoutEl.contains(document.activeElement)
    ? (document.activeElement as HTMLElement).dataset.focus
    : undefined;
  clear(barLayoutEl);
  if (!info || !form) return;
  const f = form;
  if (!info.supported || !info.bars.length) {
    barLayoutEl.append(
      h(
        'p',
        { class: 'notice error' },
        info.unsupportedReason ?? '変更可能なブックマークバーが見つかりません。',
      ),
    );
    return;
  }
  const requirement = setupRequirement();
  if (setupStale) {
    barLayoutEl.append(
      h(
        'p',
        { class: 'notice warn' },
        '編集中にワークスペースまたは設定が変更されました。「変更を取り消す」で最新の構成を読み込んでください。',
      ),
    );
  } else if (requirement) {
    const setupLink = h('a', {}, '「ワークスペース」');
    setupLink.href = '#layout';
    barLayoutEl.append(h('p', { class: 'notice info' }, setupLink, 'タブで', requirement));
  }
  const layout = h(
    'div',
    { class: 'panel-group' },
    h(
      'ul',
      { class: 'help layout-guide' },
      h(
        'li',
        {},
        h('strong', {}, LAYOUT_LABELS.basic),
        ' — 表示順を設定できます。ワークスペース共通の項目は常に表示し、ワークスペース別のフォルダーは切り替え先に同名のものがあれば表示します。',
      ),
      h(
        'li',
        {},
        h('strong', {}, LAYOUT_LABELS.additional),
        ' — 選択中のワークスペースのブックマークやフォルダーを、バーの末尾に表示します。追加項目のフォルダーを基本項目に変更すると、基本項目の最後に入ります。',
      ),
    ),
  );
  barLayoutEl.append(layout);
  const placementHelp = h(
    'p',
    { class: 'help' },
    'ブックマークを基本項目にするには、所属で「ワークスペース共通」を選んでください。フォルダーは所属を「ワークスペース別」にしたまま、グループで「基本項目」を選べます。',
  );
  placementHelp.id = 'layout-placement-help';
  const changeKind = (r: Row, kind: Row['kind']) => {
    const changesPlacement = (r.kind === 'free') !== (kind === 'free');
    setKind(r, kind);
    renderBarLayout({ revealFocusedItem: changesPlacement });
  };
  const itemControls = (r: Row) => {
    const workspaceBookmark = r.kind === 'free' && !r.isFolder;
    const scope = h(
      'select',
      {
        'aria-label': `${r.title} の所属`,
        'data-focus': r.key,
        disabled: r.missing,
        onchange: () => {
          const workspaceKind = r.kind === 'free' || !r.isFolder ? 'free' : 'slot';
          changeKind(r, scope.value === 'common' ? 'common' : workspaceKind);
        },
      },
      h('option', { value: 'common', selected: r.kind === 'common' }, LAYOUT_LABELS.common),
      h('option', { value: 'workspace', selected: r.kind !== 'common' }, LAYOUT_LABELS.workspace),
    );
    const placement = h(
      'select',
      {
        'aria-label': `${r.title} のグループ`,
        'data-focus': `${r.key}-placement`,
        disabled: r.missing,
        onchange: () => {
          const basicKind = r.kind === 'free' ? 'slot' : r.kind;
          changeKind(r, placement.value === 'additional' ? 'free' : basicKind);
        },
      },
      h(
        'option',
        { value: 'basic', selected: r.kind !== 'free', disabled: workspaceBookmark },
        LAYOUT_LABELS.basic,
      ),
      h('option', { value: 'additional', selected: r.kind === 'free' }, LAYOUT_LABELS.additional),
    );
    if (workspaceBookmark) placement.setAttribute('aria-describedby', placementHelp.id);
    return h(
      'div',
      { class: 'layout-controls' },
      h('label', {}, h('span', { class: 'layout-field-label' }, '所属'), scope),
      h('label', {}, h('span', { class: 'layout-field-label' }, 'グループ'), placement),
    );
  };
  const itemTitle = (r: Row) =>
    h(
      'div',
      { class: 'layout-title' },
      h(
        'span',
        { class: 'layout-name', title: r.title },
        r.isFolder ? h('span', { 'aria-hidden': 'true' }, '📁 ') : null,
        r.title || '（無題）',
      ),
      r.missing
        ? h(
            'div',
            {},
            h('small', { class: 'muted' }, '現在のバーにありません'),
            h(
              'button',
              {
                class: 'layout-remove',
                'aria-label': `${r.title} を基本項目から外す`,
                onclick: () => {
                  f.fixed = f.fixed.filter((item) => item !== r);
                  setupDirty = true;
                  renderBarLayout({ removedBasicItem: true });
                },
              },
              '基本項目から外す',
            ),
          )
        : null,
    );
  const basicItems = h('ul', { class: 'layout-items', 'aria-label': LAYOUT_LABELS.basic });
  f.fixed.forEach((r, i) => {
    basicItems.append(
      h(
        'li',
        { class: 'layout-item' },
        itemTitle(r),
        itemControls(r),
        h(
          'div',
          { class: 'layout-ops' },
          h('button', {
            class: 'layout-move layout-move-up',
            title: '上へ',
            'aria-label': `${r.title} を上へ移動`,
            'data-focus': `${r.key}-up`,
            disabled: i === 0,
            onclick: () => (swap(i, i - 1), renderBarLayout()),
          }),
          h('button', {
            class: 'layout-move layout-move-down',
            title: '下へ',
            'aria-label': `${r.title} を下へ移動`,
            'data-focus': `${r.key}-down`,
            disabled: i === f.fixed.length - 1,
            onclick: () => (swap(i, i + 1), renderBarLayout()),
          }),
        ),
      ),
    );
  });
  layout.append(
    f.fixed.length || f.free.length
      ? h(
          'div',
          { class: 'layout-list' },
          h(
            'div',
            { class: 'layout-item layout-column-headings', 'aria-hidden': 'true' },
            h('span', {}, '名前'),
            h(
              'div',
              { class: 'layout-controls' },
              h('span', {}, '所属'),
              h('span', {}, 'グループ'),
            ),
          ),
          f.fixed.length ? basicItems : null,
          f.free.length
            ? h(
                'ul',
                { class: 'layout-items', 'aria-label': LAYOUT_LABELS.additional },
                ...f.free.map((r) =>
                  h('li', { class: 'layout-item' }, itemTitle(r), itemControls(r)),
                ),
              )
            : null,
        )
      : h('p', { class: 'help' }, '項目はありません。'),
  );
  if (removedBasicItem) {
    const feedback = h(
      'p',
      { class: 'notice info layout-feedback' },
      '基本項目から外しました。「設定を保存」で確定します。',
    );
    feedback.tabIndex = -1;
    layout.append(feedback);
    feedback.focus();
  }
  if (f.free.some((r) => !r.isFolder)) layout.append(placementHelp);

  barLayoutEl.append(setupActions().element);
  if (focusKey) {
    const control = barLayoutEl.querySelector<HTMLElement>(
      `[data-focus="${focusKey}"]:not(:disabled)`,
    );
    const rowKey = focusKey.split('-')[0];
    const fallback = barLayoutEl.querySelector<HTMLElement>(
      `[data-focus="${rowKey}"]:not(:disabled), [data-focus^="${rowKey}-"]:not(:disabled)`,
    );
    const focused = control ?? fallback;
    focused?.focus({ preventScroll: true });
    if (revealFocusedItem) focused?.scrollIntoView({ block: 'nearest' });
  }
}

function swap(a: number, b: number): void {
  if (!form) return;
  const ra = form.fixed[a];
  const rb = form.fixed[b];
  if (!ra || !rb) return;
  form.fixed[a] = rb;
  form.fixed[b] = ra;
  setupDirty = true;
}

function setKind(r: Row, kind: Row['kind']): void {
  if (!form || !info || r.kind === kind) return;
  setupDirty = true;
  const wasFree = r.kind === 'free';
  r.kind = kind;
  if (kind === 'free' && !wasFree) {
    form.fixed = form.fixed.filter((x) => x !== r);
    form.free.push(r);
    const order = new Map(info.barItems.map((b, i) => [b.id, i]));
    form.free.sort((a, b) => (order.get(a.nodeId ?? '') ?? 0) - (order.get(b.nodeId ?? '') ?? 0));
  } else if (kind !== 'free' && wasFree) {
    form.free = form.free.filter((x) => x !== r);
    form.fixed.push(r);
  }
}

async function saveSetup(): Promise<void> {
  if (!form) return;
  const f = form;
  await guarded(async () => {
    if (setupStale) return;
    if (!sameSettings(info?.settings, (await call('getStatus', {})).settings)) {
      setupStale = setupDirty;
      return;
    }
    if (!f.barId || !f.folderId)
      throw new Error('対象のブックマークバーと格納フォルダーを選択してください。');
    const input = {
      bookmarkBarId: f.barId,
      workspacesFolderId: f.folderId,
      layout: layoutFromForm(f),
      activeWorkspaceId: rootsChanged() ? f.activeId : undefined,
    };
    let res = await call('saveSettings', input);
    if (!res.saved && res.warnings.length > 0) {
      const ok = confirm(
        `次の点を確認してください。\n\n${res.warnings.map((w) => `・${w}`).join('\n')}\n\n保存しますか？`,
      );
      if (!ok) {
        showToast('info', '保存を取り消しました。');
        return;
      }
      const missingCommonIds = new Set(res.missingCommonIds);
      res = await call('saveSettings', {
        ...input,
        layout: input.layout.filter(
          (item) => item.type !== 'common' || !missingCommonIds.has(item.id),
        ),
        acknowledgeWarnings: true,
      });
    }
    if (res.saved) {
      const first = !info?.settings;
      showToast(
        'ok',
        first
          ? '初期設定を保存しました。「バックアップ・復元」からバックアップファイルを保存できます。'
          : '設定を保存しました。',
      );
      resetSetup();
    }
  });
}

// ---------------------------------------------------------------- reassign

function renderReassign(): void {
  clear(reassignEl);
  const settings = status?.settings;
  assignmentEl.hidden =
    !settings ||
    settings.bookmarkBarId !== form?.barId ||
    settings.workspacesFolderId !== form?.folderId;
  if (assignmentEl.hidden || !status || !settings) return;

  const workspaces = status.workspaces;
  const hasEmptyWorkspace = workspaces.some((w) => w.empty);
  const sel = h(
    'select',
    {
      disabled: !hasEmptyWorkspace,
      onchange: () => (apply.disabled = !sel.value),
    },
    h(
      'option',
      { value: '' },
      hasEmptyWorkspace ? '選択してください' : '（空のワークスペースがありません）',
    ),
    ...workspaces.map((w) =>
      h(
        'option',
        {
          value: w.id,
          selected: w.empty && w.id === settings.activeWorkspaceId,
          disabled: !w.empty,
        },
        w.empty ? w.label : `${w.label}（空ではありません）`,
      ),
    ),
  );
  const apply = h(
    'button',
    {
      class: 'primary',
      disabled: !sel.value,
      onclick: () =>
        void guarded(async () => {
          const target = workspaces.find((workspace) => workspace.id === sel.value);
          if (!target?.empty) return;
          const res = await call('reassign', { targetId: target.id });
          if (res.changed) {
            showToast('ok', `今のブックマークバーを「${target.label}」のものとして設定しました。`);
          } else {
            showToast('info', '変更はありません。');
          }
        }),
    },
    'このワークスペースに設定',
  );
  reassignEl.append(
    h('p', { class: 'help' }, '今のブックマークバーを、選んだワークスペースに割り当てます。'),
    h(
      'p',
      { class: 'help' },
      '選びたいワークスペースが空でない場合は、ブックマークマネージャーで中の項目を別の場所へ移すか、不要な項目を削除してください。空にしてからワークスペースを指定しなおせます。',
    ),
    selectField('reassign-workspace', 'ワークスペース', sel),
    h('div', { class: 'row' }, apply),
  );
}

// ---------------------------------------------------------------- backup / restore

let backups: BackupMeta[] = [];
let selectedBackup: string | null = null;
let pending: { source: RestoreSource; preview: RestorePreview } | null = null;
let restoreTarget: { barId?: string; folderId?: string } = {};

function scope(): { barId?: string; folderId?: string } {
  const s = status?.settings;
  if (s) return { barId: s.bookmarkBarId, folderId: s.workspacesFolderId };
  return { barId: form?.barId, folderId: form?.folderId };
}

async function exportFile(): Promise<void> {
  await guarded(async () => {
    const backup = await call('exportBackup', scope());
    const blob = new Blob([serializeBackup(backup)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = h('a', {});
    a.href = url;
    a.download = backupFileName(new Date());
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    const note =
      backup.configurationStatus === 'valid'
        ? ''
        : '\n注意: 現在の所属先や設定を機械的に確認しきれなかったため、バックアップ内では「未確認」として記録しています。';
    showToast(note ? 'warn' : 'ok', `バックアップファイルを保存しました。${note}`);
  });
}

async function startPreview(source: RestoreSource): Promise<void> {
  const target = { ...scope(), ...restoreTarget };
  if (!target.barId || !target.folderId) {
    throw new Error('復元先のブックマークバーと格納フォルダーを選択してください。');
  }
  const preview = await call('previewRestore', {
    source,
    barId: target.barId,
    folderId: target.folderId,
  });
  pending = { source, preview };
}

async function readFile(file: File): Promise<unknown> {
  if (file.size > MAX_BACKUP_FILE_BYTES) throw new Error('ファイルが大きすぎます。');
  const text = await file.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error('JSON として読み込めませんでした。バックアップファイルを確認してください。');
  }
}

function renderBackup(): void {
  const targetOpen = backupEl.querySelector('details')?.open;
  const hadPreview = Boolean(backupEl.querySelector('.preview'));
  clear(backupEl);
  const fileInput = h('input', { type: 'file' });
  fileInput.accept = 'application/json,.json';
  fileInput.hidden = true;
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    void guarded(async () => {
      const data = await readFile(file);
      await startPreview({ kind: 'file', data });
    });
  });

  backupEl.append(
    h(
      'div',
      { class: 'panel-group' },
      h('h3', {}, 'バックアップファイル'),
      h(
        'p',
        { class: 'help' },
        'Bookmark Bar Workspaces の設定と、対象のブックマークバー・格納フォルダーの中身を JSON で保存します。ブックマーク全体のバックアップには、ブックマークマネージャーの「ブックマークをエクスポート」を使用してください。',
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { onclick: () => void exportFile() }, 'バックアップファイルを保存'),
        h('button', { onclick: () => fileInput.click() }, 'バックアップファイルから復元'),
        fileInput,
      ),
    ),
  );

  // 復元先（設定がない場合・変更したい場合）
  if (info?.supported && info.bars.length > 0) {
    const t = { ...scope(), ...restoreTarget };
    const barSel = h(
      'select',
      {
        onchange: () => {
          restoreTarget = { barId: barSel.value || undefined, folderId: undefined };
          pending = null;
          renderBackup();
        },
      },
      h('option', { value: '' }, '選択してください'),
      ...info.bars.map((b) =>
        h(
          'option',
          { value: b.id, selected: b.id === t.barId },
          `${b.title}（${syncLabel(b.syncing)}）`,
        ),
      ),
    );
    const cands = t.barId ? (info.containerCandidates[t.barId] ?? []) : [];
    const folderSel = h(
      'select',
      {
        onchange: () => {
          restoreTarget = { barId: t.barId, folderId: folderSel.value || undefined };
          pending = null;
          renderBackup();
        },
      },
      h('option', { value: '' }, '選択してください'),
      ...cands.map((c) => h('option', { value: c.id, selected: c.id === t.folderId }, c.path)),
    );
    const target = h(
      'details',
      { class: 'restore-target' },
      h('summary', {}, '復元先の確認・変更'),
      selectField('restore-bar', 'ブックマークバー', barSel),
      selectField('restore-folder', 'ワークスペースを格納するフォルダー', folderSel),
      h(
        'p',
        { class: 'help' },
        '新しい復元先を作る場合は、ブックマークマネージャーの「その他のブックマーク」の直下に格納フォルダーを作成してください。',
      ),
    );
    target.open = targetOpen ?? (!t.barId || !t.folderId);
    backupEl.append(target);
  }

  const automatic = h(
    'div',
    { class: 'panel-group' },
    h('h3', {}, '自動バックアップ'),
    h('p', { class: 'help' }, '新しい順に最大5件を表示します。'),
  );
  backupEl.append(automatic);
  if (backups.length === 0) {
    automatic.append(h('p', { class: 'help' }, 'まだ自動バックアップはありません。'));
  } else {
    const list = h('ul', { class: 'backup-list' });
    for (const b of backups) {
      const radio = h('input', {
        type: 'radio',
        name: 'auto-backup',
        value: b.id,
        checked: b.id === selectedBackup,
      });
      radio.addEventListener('change', () => (selectedBackup = b.id));
      list.append(
        h(
          'li',
          {},
          h(
            'label',
            {},
            radio,
            h(
              'div',
              {},
              h('strong', {}, describeBackup(b)),
              h('div', { class: 'muted' }, formatDate(b.createdAt)),
            ),
            h(
              'span',
              { class: 'muted backup-count' },
              `${b.nodeCount}件${b.configurationStatus === 'valid' ? '' : '・設定未確認'}`,
            ),
          ),
        ),
      );
    }
    automatic.append(
      list,
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            onclick: () =>
              void guarded(async () => {
                if (!selectedBackup) throw new Error('自動バックアップを選択してください。');
                await startPreview({ kind: 'auto', id: selectedBackup });
              }),
          },
          '選択したバックアップから復元',
        ),
        h(
          'button',
          {
            class: 'danger',
            onclick: () =>
              void guarded(async () => {
                if (!selectedBackup) throw new Error('自動バックアップを選択してください。');
                if (!confirm('選択した自動バックアップを削除しますか？この操作は元に戻せません。'))
                  return;
                await call('deleteBackup', { id: selectedBackup });
                selectedBackup = null;
                showToast('ok', '自動バックアップを削除しました。');
              }),
          },
          '選択したバックアップを削除',
        ),
      ),
    );
  }

  if (pending) {
    const preview = renderPreview(pending.preview);
    backupEl.append(preview);
    if (!hadPreview) preview.querySelector('h3')?.focus();
  }
}

function renderPreview(p: RestorePreview): HTMLElement {
  const plan: Record<RestorePreview['settingsPlan'], string> = {
    apply: `設定を復元し、選択中のワークスペースを「${p.backup.activeName ?? '?'}」にします`,
    'requires-reassign':
      '設定を復元します。復元後に「ワークスペース」タブで「ワークスペースを指定しなおす」を開いてください。',
    unconfigured: '設定は復元されません。復元後に初期設定が必要です',
  };
  const check = h('input', { type: 'checkbox' });
  const exec = h('button', { class: 'danger', disabled: true }, '復元を実行');
  check.addEventListener('change', () => (exec.disabled = !check.checked));
  exec.addEventListener('click', () => {
    const current = pending;
    if (!current) return;
    void guarded(async () => {
      const res = await call('restore', {
        source: current.source,
        barId: current.preview.target.barId,
        folderId: current.preview.target.folderId,
        confirmed: true,
      });
      pending = null;
      resetSetup();
      showToast(
        res.settingsPlan === 'apply' ? 'ok' : 'warn',
        `復元しました。${res.settingsPlan === 'requires-reassign' ? '「ワークスペース」タブで「ワークスペースを指定しなおす」を開いてください。' : res.settingsPlan === 'unconfigured' ? '初期設定を行ってください。' : ''}`,
      );
    });
  });
  const heading = h('h3', {}, '復元の確認');
  heading.tabIndex = -1;
  return h(
    'div',
    { class: 'preview' },
    heading,
    h(
      'dl',
      {},
      h('dt', {}, 'バックアップ日時'),
      h('dd', {}, `${formatDate(p.backup.createdAt)}（${describeBackup(p.backup)}）`),
      h('dt', {}, '復元対象'),
      h('dd', {}, 'ブックマークバー全体と格納フォルダー全体（既存の共通項目も置き換えます）'),
      h('dt', {}, '復元先'),
      h('dd', {}, `${p.target.barTitle} ／ ${p.target.folderPath}`),
      h('dt', {}, '件数（バー）'),
      h('dd', {}, `現在 ${p.current.barCount} 件 → 復元後 ${p.backup.barCount} 件`),
      h('dt', {}, '件数（格納フォルダー）'),
      h('dd', {}, `現在 ${p.current.folderCount} 件 → 復元後 ${p.backup.folderCount} 件`),
      h('dt', {}, 'ワークスペース'),
      h('dd', {}, p.backup.workspaceNames.join('、') || '（なし）'),
      h('dt', {}, '設定'),
      h('dd', {}, plan[p.settingsPlan]),
    ),
    h('div', { class: 'notice warn' }, h('ul', {}, ...p.warnings.map((w) => h('li', {}, w)))),
    h('div', { class: 'muted' }, '復元の直前に現在の状態を自動バックアップします。'),
    h(
      'div',
      { class: 'row' },
      h('label', {}, check, ' 内容を確認しました'),
      exec,
      h('button', { onclick: () => ((pending = null), renderBackup()) }, '取り消し'),
    ),
  );
}

// ---------------------------------------------------------------- main

async function refreshView(): Promise<void> {
  try {
    const nextStatus = await call('getStatus', {});
    if (nextStatus.state === 'busy') return;
    const consentRequired = nextStatus.state === 'consentRequired';
    consentEl.hidden = !consentRequired;
    pageEl.hidden = consentRequired;
    if (consentRequired) return;

    const nextBackups = await call('listBackups', {});
    if (!setupDirty) {
      const nextInfo = await call('getSetupInfo', {});
      if (!setupDirty) applySetup(nextInfo);
    }
    if (setupDirty && !sameSettings(info?.settings, nextStatus.settings)) setupStale = true;
    if (pending && !sameSettings(status?.settings, nextStatus.settings)) pending = null;
    status = nextStatus;
    backups = nextBackups;
  } catch (e) {
    showToast('error', errText(e));
  }
  renderStatus();
  renderSetup();
  renderBarLayout();
  renderReassign();
  renderBackup();
}

function refresh(): Promise<void> {
  refreshRequested = true;
  refreshTask ??= refreshUntilCurrent();
  return refreshTask;
}

async function refreshUntilCurrent(): Promise<void> {
  try {
    while (refreshRequested) {
      refreshRequested = false;
      await refreshView();
    }
  } finally {
    refreshTask = undefined;
  }
}

byId('consent-accept').addEventListener(
  'click',
  () =>
    void guarded(async () => {
      await call('acceptDataUse', { version: DATA_USE_VERSION });
    }),
);

renderPage();
window.addEventListener('hashchange', () => {
  renderPage();
  window.scrollTo(0, 0);
  if (location.hash === '#bar-layout' && !busy && !setupDirty) void refresh();
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (!busy && sender.id === chrome.runtime.id && message?.type === WORKSPACE_STATE_CHANGED) {
    void refresh();
  }
});
void refresh();
