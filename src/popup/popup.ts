import { call } from '../shared/client';
import { byId, clear, h, multiline } from '../shared/dom';
import type { Status } from '../shared/types';

const main = byId('main');

let processing = false;
let message: { kind: 'ok' | 'error' | 'progress'; text: string } | null = null;

async function load(): Promise<void> {
  try {
    render(await call('getStatus', {}));
  } catch (e) {
    clear(main);
    main.append(h('div', { class: 'notice error' }, e instanceof Error ? e.message : String(e)));
  }
}

const openOptions = () => void chrome.runtime.openOptionsPage();
byId('open-options').addEventListener('click', openOptions);

const SVG_NS = 'http://www.w3.org/2000/svg';
function checkIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M5 12.5l4.5 4.5L19 7.5');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '3');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

const AVATAR_COLORS = ['#2563eb', '#7c3aed', '#db2777', '#ea580c', '#16a34a', '#0891b2', '#ca8a04'];
function avatar(id: string, label: string): HTMLElement {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  const el = h(
    'span',
    { class: 'avatar', 'aria-hidden': 'true' },
    (Array.from(label.trim())[0] ?? '?').toUpperCase(),
  );
  el.style.setProperty('--hue', AVATAR_COLORS[hash % AVATAR_COLORS.length] ?? 'currentColor');
  return el;
}

function notice(kind: string, text: string, issues: { message: string }[] = []): HTMLElement {
  return h(
    'div',
    { class: `notice ${kind}` },
    multiline(text),
    issues.length > 0 ? h('ul', {}, ...issues.map((i) => h('li', {}, multiline(i.message)))) : null,
  );
}

function render(status: Status): void {
  clear(main);

  if (message) {
    main.append(
      message.kind === 'progress'
        ? h('div', { class: 'notice info progress' }, message.text)
        : notice(message.kind, message.text),
    );
  }

  switch (status.state) {
    case 'unsupported':
      main.append(notice('error', status.issues[0]?.message ?? '対応していないブラウザーです。'));
      return;
    case 'consentRequired':
      main.append(
        notice('info', '使い始める前に、データの取り扱いを確認してください。'),
        h('button', { class: 'primary', onclick: openOptions }, '内容を確認する'),
      );
      return;
    case 'unconfigured':
      main.append(
        notice('info', '初期設定が完了していません。'),
        h('button', { class: 'primary', onclick: openOptions }, '初期設定を開く'),
      );
      return;
    case 'recoveryRequired':
      main.append(
        notice('error', '未完了の処理があるため、通常の操作を停止しています。', status.issues),
        h('button', { class: 'primary', onclick: openOptions }, '設定画面で復旧する'),
      );
      return;
    case 'inconsistent': {
      let warning = '不整合を検出したため、切り替えを停止しています。';
      if (
        status.activeName &&
        !status.workspaces.some((ws) => ws.id === status.settings?.activeWorkspaceId)
      ) {
        warning += `\n最後に設定されたワークスペース：${status.activeName}（未確認）`;
      }
      main.append(notice('warn', warning, status.issues));
      break;
    }
    case 'busy':
      if (!message) main.append(h('div', { class: 'notice info progress' }, '処理中です…'));
      break;
    default:
      break;
  }

  const disabled = processing || status.state !== 'ready';
  const list = h('ul', { class: 'list', 'aria-label': 'ワークスペース' });
  for (const ws of status.workspaces) {
    const active = ws.id === status.settings?.activeWorkspaceId;
    list.append(
      h(
        'li',
        {},
        h(
          'button',
          {
            class: active ? 'active' : '',
            disabled: disabled && !active,
            'aria-pressed': String(active),
            onclick: () => void select(ws.id, ws.label, active, status.state),
          },
          avatar(ws.id, ws.label),
          h('span', { class: 'workspace-name' }, ws.label),
          active && status.state === 'inconsistent'
            ? h('span', { class: 'unconfirmed' }, '未確認')
            : null,
          active ? h('span', { class: 'check', title: '選択中' }, checkIcon()) : null,
        ),
      ),
    );
  }
  if (status.workspaces.length === 0) {
    main.append(notice('warn', '格納フォルダーにワークスペース（フォルダー）がありません。'));
  }
  main.append(list);
}

async function select(
  id: string,
  label: string,
  active: boolean,
  state: Status['state'],
): Promise<void> {
  // 現在のワークスペースの再選択は何もしない（不整合警告も解除しない）
  if (active || processing || state !== 'ready') return;
  processing = true;
  message = {
    kind: 'progress',
    text: '切り替え中です…（このポップアップを閉じても処理は続きます）',
  };
  await load();
  try {
    const res = await call('switchWorkspace', { targetId: id });
    message = res.switched
      ? { kind: 'ok', text: `ブックマークバーを「${label || '(無題)'}」に切り替えました` }
      : null;
  } catch (e) {
    message = { kind: 'error', text: e instanceof Error ? e.message : String(e) };
  } finally {
    processing = false;
    await load();
  }
}

void load();
