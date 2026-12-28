'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { TRIAL_TIMEOUT_MS } from '@/lib/limits';
import { buildSrcDoc, readFrameMessage, type AppData } from '@/lib/sandbox';
import type { TrialResult } from '@/lib/types';

export type Frame = { key: string; doc: string };

/**
 * 管两个隔离框：正在用的，和正在试运行的新版本。
 * 新版本通过后原地转正，不重新加载；没通过就拿掉，正在用的那个始终不动。
 */
export function usePreview() {
  const [live, setLive] = useState<Frame | null>(null);
  const [trial, setTrial] = useState<Frame | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const elements = useRef(new Map<string, HTMLIFrameElement>());
  const data = useRef(new Map<string, AppData>());
  const liveKey = useRef<string | null>(null);
  const html = useRef('');
  const testing = useRef<Frame | null>(null);
  const stuck = useRef(false);
  const pending = useRef<{ key: string; settle: (result: TrialResult) => void } | null>(null);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const key = [...elements.current].find(([, el]) => el.contentWindow === event.source)?.[0];
      if (!key) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      if (message.kind === 'data') {
        data.current.set(key, message.data);
      } else if (pending.current?.key === key) {
        if (message.kind === 'error') pending.current.settle({ ok: false, error: `网页运行时报错：${message.message}` });
        else pending.current.settle(message.problem ? { ok: false, error: message.problem } : { ok: true });
      } else if (message.kind === 'error' && key === liveKey.current) {
        setRuntimeError(message.message);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const register = useCallback((key: string) => (el: HTMLIFrameElement | null) => {
    if (el) elements.current.set(key, el);
    else elements.current.delete(key);
  }, []);

  const make = (source: string): Frame => {
    const key = crypto.randomUUID();
    const seed = { ...(liveKey.current ? data.current.get(liveKey.current) : undefined) };
    data.current.set(key, seed);
    return { key, doc: buildSrcDoc(source, seed) };
  };

  /** 直接显示一个已经保存的版本，或重新加载当前版本。小工具里已有的数据会带过去。 */
  const show = useCallback((source: string) => {
    const frame = make(source);
    html.current = source;
    liveKey.current = frame.key;
    setRuntimeError(null);
    setLive(frame);
  }, []);
  const reload = useCallback(() => show(html.current), [show]);

  const test = useCallback((source: string) => new Promise<TrialResult>((resolve) => {
    const frame = make(source);
    const settle = (result: TrialResult) => {
      clearTimeout(timer);
      if (pending.current?.key === frame.key) pending.current = null;
      resolve(result);
    };
    const timer = setTimeout(() => {
      stuck.current = true;
      settle({ ok: false, error: '网页打开后没有反应，可能卡死了。' });
    }, TRIAL_TIMEOUT_MS);
    pending.current = { key: frame.key, settle };
    testing.current = frame;
    setTrial(frame);
  }), []);

  /** 试运行结束：转正或拿掉。 */
  const settleTrial = useCallback((accepted: string | null) => {
    const frame = testing.current;
    testing.current = null;
    setTrial(null);
    if (!frame) return;
    if (accepted === null) {
      data.current.delete(frame.key);
      // 两个隔离框共用一个进程，新版本卡死会连累旧版本。两个都拿掉，浏览器才会结束那个进程，再重新打开旧版本。
      if (stuck.current && liveKey.current) {
        setLive(null);
        setTimeout(() => show(html.current), 300);
      }
      stuck.current = false;
      return;
    }
    if (liveKey.current) data.current.delete(liveKey.current);
    html.current = accepted;
    liveKey.current = frame.key;
    setRuntimeError(null);
    setLive(frame);
  }, [show]);

  return { live, trial, runtimeError, clearError: () => setRuntimeError(null), register, show, reload, test, settleTrial };
}
