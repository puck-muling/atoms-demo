import { dataBytes, readAppData } from './app-data.ts';
import { MAX_APP_DATA, TRIAL_MS } from './limits.ts';
import type { AppData, TrialFailure } from './types.ts';

/** 隔离框允许做的事。不加 allow-same-origin，所以它读不到主页面的任何数据。 */
export const SANDBOX = 'allow-scripts allow-forms allow-modals';

type Problem = { kind: TrialFailure; error: string };
export type FrameMessage =
  | { kind: 'error'; message: string }
  | { kind: 'data'; data: AppData }
  | { kind: 'report'; problem: Problem | null };

/** 隔离框只报代号，给用户看的话由主页面写，小工具塞不进自己的文字。 */
const PROBLEMS = {
  blank: '页面是空白的。',
  'dead-buttons': '页面上的按钮点了都没有反应。',
} as const;

const TAG = 'shunshou';

const CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/**
 * 这个函数会被转成文本，放进隔离框最前面运行，所以不能引用外面的任何变量。
 * 它做三件事：上报错误、顶替 localStorage、统计按钮有没有绑事件。
 */
function guard(tag: string, initial: AppData, quota: number, waitMs: number) {
  const host = window.parent;
  const later = window.setTimeout.bind(window);
  const send = (body: object) => host.postMessage({ tag, ...body }, '*');

  // 错误
  const report = (message: unknown) => send({ kind: 'error', message: String(message).slice(0, 300) });
  window.addEventListener('error', (e) => {
    // 浏览器自己的提示，不影响使用。
    if (/ResizeObserver loop/.test(e.message)) return;
    report(e.message + (e.lineno ? `（第 ${e.lineno} 行）` : ''));
  });
  window.addEventListener('unhandledrejection', (e) => report((e.reason && e.reason.message) || e.reason));

  // 存储，上限按字节算
  const encoder = new TextEncoder();
  const bytes = (s: string) => encoder.encode(s).length;
  const storage = (seed: AppData, onChange?: (data: AppData) => void) => {
    const map = new Map<string, string>(Object.entries(seed));
    let pending = false;
    const changed = () => {
      if (!onChange || pending) return;
      pending = true;
      Promise.resolve().then(() => {
        pending = false;
        onChange(Object.fromEntries(map));
      });
    };
    const api = {
      getItem: (k: string) => map.get(String(k)) ?? null,
      setItem: (k: string, v: string) => {
        let size = bytes(String(k)) + bytes(String(v));
        map.forEach((value, key) => { if (key !== String(k)) size += bytes(key) + bytes(value); });
        if (size > quota) throw new DOMException('存储空间已满', 'QuotaExceededError');
        map.set(String(k), String(v));
        changed();
      },
      removeItem: (k: string) => { map.delete(String(k)); changed(); },
      clear: () => { map.clear(); changed(); },
      key: (i: number) => [...map.keys()][i] ?? null,
    };
    return new Proxy(api as Record<string, unknown>, {
      get: (t, k) => k === 'length' ? map.size : k in t ? t[k as string] : typeof k === 'string' ? map.get(k) : undefined,
      set: (_t, k, v) => { api.setItem(String(k), v); return true; },
      deleteProperty: (_t, k) => { api.removeItem(String(k)); return true; },
      has: (t, k) => k in t || map.has(String(k)),
      ownKeys: () => [...map.keys()],
      getOwnPropertyDescriptor: (_t, k) =>
        map.has(String(k)) ? { value: map.get(String(k)), writable: true, enumerable: true, configurable: true } : undefined,
    });
  };
  Object.defineProperty(window, 'localStorage', { value: storage(initial, (data) => send({ kind: 'data', data })) });
  Object.defineProperty(window, 'sessionStorage', { value: storage({}) });

  // 按钮
  const acts = /^(click|dblclick|pointer|mouse|touch|key|input|change|submit)/;
  let bound = 0;
  const add = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (this: EventTarget, ...args: Parameters<typeof add>) {
    if (acts.test(args[0])) bound++;
    return add.apply(this ?? window, args);
  };
  const inspect = (): 'blank' | 'dead-buttons' | null => {
    const body = document.body;
    if (!body || (!body.innerText.trim() && !body.querySelector('canvas,svg,img,input,button'))) return 'blank';
    const buttons = document.querySelectorAll('button,[role=button],input[type=button],input[type=submit]');
    if (!buttons.length || bound) return null;
    const handlers = ['onclick', 'onpointerdown', 'onmousedown', 'ontouchstart', 'onsubmit', 'onkeydown'] as const;
    const wired = [document, window, ...document.querySelectorAll('*')].some((el) => handlers.some((h) => (el as any)[h]));
    return wired ? null : 'dead-buttons';
  };
  window.addEventListener('load', () => later(() => send({ kind: 'report', problem: inspect() }), waitMs));
}

/** 写进 <script> 的内容不能出现 </script> 之类的片段。 */
const inline = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');

/** 把安全规则和守护代码放到网页最前面，先于网页自己的任何内容。 */
export function buildSrcDoc(html: string, data: AppData): string {
  const args = [TAG, data, MAX_APP_DATA, TRIAL_MS].map(inline).join(',');
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">`
    + `<script>(${guard.toString()})(${args})</script>`;
  return `<!DOCTYPE html>${head}${html.replace(/^\s*<!doctype[^>]*>/i, '')}`;
}

/** 隔离框里的代码可以发任何东西过来，只认格式对的。 */
export function readFrameMessage(raw: unknown): FrameMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const m = raw as Record<string, unknown>;
  if (m.tag !== TAG) return null;
  if (m.kind === 'error' && typeof m.message === 'string') return { kind: 'error', message: m.message.slice(0, 300) };
  if (m.kind === 'report') {
    if (m.problem === null) return { kind: 'report', problem: null };
    if (m.problem !== 'blank' && m.problem !== 'dead-buttons') return null;
    return { kind: 'report', problem: { kind: m.problem, error: PROBLEMS[m.problem] } };
  }
  if (m.kind === 'data') {
    const data = readAppData(m.data);
    return data && dataBytes(data) <= MAX_APP_DATA ? { kind: 'data', data } : null;
  }
  return null;
}
