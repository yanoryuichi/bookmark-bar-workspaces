// 最小限の DOM ヘルパー。文字列は必ず textContent で設定し、HTML として解釈しない。

type Child = Node | string | null | undefined | false;
type Props = {
  class?: string;
  title?: string;
  disabled?: boolean;
  type?: string;
  value?: string;
  name?: string;
  colspan?: string;
  checked?: boolean;
  selected?: boolean;
  onclick?: (e: MouseEvent) => void;
  onchange?: (e: Event) => void;
  [attr: `data-${string}`]: string;
  [attr: `aria-${string}`]: string;
};

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined) continue;
    if (key === 'onclick') el.addEventListener('click', value as EventListener);
    else if (key === 'onchange') el.addEventListener('change', value as EventListener);
    else if (key === 'class') el.className = value as string;
    else if (key === 'disabled' || key === 'checked' || key === 'selected') {
      (el as unknown as Record<string, boolean>)[key] = Boolean(value);
    } else if (key === 'value') (el as unknown as { value: string }).value = value as string;
    else el.setAttribute(key, String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return el;
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} not found`);
  return el as T;
}

/** 改行を含むメッセージを段落に分けて表示する */
export function multiline(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  text.split('\n').forEach((line, i) => {
    if (i > 0) frag.append(document.createElement('br'));
    frag.append(document.createTextNode(line));
  });
  return frag;
}

export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
