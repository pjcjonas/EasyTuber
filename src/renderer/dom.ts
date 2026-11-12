/* Type-safe DOM construction, toasts, file readers, and image loaders. */

export type ChildNodeLike = Node | string | number | boolean | null | undefined | readonly ChildNodeLike[];

export type ElementAttrs = Record<string, unknown> & {
  class?: string;
  style?: Partial<CSSStyleDeclaration> | null;
};

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: ElementAttrs | null,
  ...children: ChildNodeLike[]
): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') {
        e.className = String(v);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(e.style, v);
      } else if (k.startsWith('on') && typeof v === 'function') {
        e.addEventListener(k.slice(2), v as EventListener);
      } else if (v === true) {
        e.setAttribute(k, '');
      } else {
        e.setAttribute(k, String(v));
      }
    }
  }
  const appendChild = (c: ChildNodeLike): void => {
    if (c === null || c === undefined || c === false || c === true) return;
    if (Array.isArray(c)) {
      for (const item of c) appendChild(item);
      return;
    }
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  };
  for (const c of children) appendChild(c);
  return e;
}

export function $<T extends HTMLElement = HTMLElement>(id: string): T | null {
  return document.getElementById(id) as T | null;
}

export function mustGet<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing required DOM element #${id}`);
  return node as T;
}

export function toast(msg: string, kind = '', ms = 3800): void {
  const host = document.getElementById('toasts');
  if (!host) return;
  const t = el('div', { class: ('toast ' + kind).trim() }, msg);
  host.append(t);
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transition = 'opacity .3s';
  }, ms);
  setTimeout(() => t.remove(), ms + 350);
}

export function debounce<Args extends unknown[]>(
  fn: (...a: Args) => unknown,
  ms: number,
): (...a: Args) => void {
  let id: ReturnType<typeof setTimeout> | undefined;
  return (...a: Args): void => {
    if (id !== undefined) clearTimeout(id);
    id = setTimeout(() => {
      void fn(...a);
    }, ms);
  };
}

export function readFileAsDataURL(file: Blob): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result ?? ''));
    r.onerror = () => rej(r.error ?? new Error('FileReader error'));
    r.readAsDataURL(file);
  });
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('Could not load image'));
    img.src = src;
  });
}

export function download(filename: string, text: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 500);
}
