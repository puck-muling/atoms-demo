'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { keepData, type Keeper, type KeeperState } from '@/lib/data-keeper';
import { buildSrcDoc, readFrameMessage } from '@/lib/sandbox';
import { judgeTrial } from '@/lib/trial';
import type { AppData, SavedData, TrialResult } from '@/lib/types';

export type Frame = { key: string; doc: string };
type Judge = ReturnType<typeof judgeTrial>;

const frameOf = (html: string, data: AppData): Frame => ({ key: crypto.randomUUID(), doc: buildSrcDoc(html, data) });

/**
 * 管两个隔离框：正在用的，和正在试运行的新版本。
 * 试运行用的是数据的副本，写了什么都不算数；通过后用正式数据重新打开，没通过就拿掉，正在用的那个始终不动。
 */
export function usePreview(dataUrl: string) {
  const [live, setLive] = useState<Frame | null>(null);
  const [trial, setTrial] = useState<Frame | null>(null);
  const [runtimeError, setRuntimeError] = useState<string | null>(null);
  const [dataState, setDataState] = useState<KeeperState>('saved');
  const elements = useRef(new Map<string, HTMLIFrameElement>());
  const liveKey = useRef<string | null>(null);
  const html = useRef('');
  const keeper = useRef<Keeper | null>(null);
  const stuck = useRef(false);
  const testing = useRef<{ key: string; judge: Judge } | null>(null);

  const reload = useCallback(() => {
    const frame = frameOf(html.current, keeper.current?.current() ?? {});
    liveKey.current = frame.key;
    setRuntimeError(null);
    setLive(frame);
  }, []);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible';
    const own = keepData(dataUrl, {
      replace: () => { if (html.current) reload(); },
      // “换成了最新的”要让用户看到，不能被紧接着的一次保存冲掉。
      state: (next) => setDataState((now) => (next === 'saved' && now === 'replaced' ? now : next)),
      visible,
    });
    keeper.current = own;
    const onMessage = (event: MessageEvent) => {
      const key = [...elements.current].find(([, el]) => el.contentWindow === event.source)?.[0];
      const message = key && readFrameMessage(event.data);
      if (!message) return;
      if (testing.current?.key === key) testing.current.judge.message(message);
      else if (key !== liveKey.current) return;
      else if (message.kind === 'data') own.change(message.data);
      else if (message.kind === 'error') setRuntimeError(message.message);
    };
    const onVisible = () => { if (visible() && html.current) void own.refresh(); };
    window.addEventListener('message', onMessage);
    window.addEventListener('pagehide', own.flush);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      own.flush();
      window.removeEventListener('message', onMessage);
      window.removeEventListener('pagehide', own.flush);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [dataUrl, reload]);

  const register = useCallback((key: string) => (el: HTMLIFrameElement | null) => {
    if (el) elements.current.set(key, el);
    else elements.current.delete(key);
  }, []);
  /** 隔离框加载完由主页面自己看到，不听小工具说。 */
  const loaded = useCallback((key: string) => {
    if (testing.current?.key === key) testing.current.judge.loaded();
  }, []);

  /** 打开一个已经保存的版本，数据用服务器给的。 */
  const show = useCallback((source: string, saved: SavedData) => {
    keeper.current?.load(saved);
    html.current = source;
    reload();
  }, [reload]);

  const test = useCallback((source: string) => new Promise<TrialResult>((resolve) => {
    const frame = frameOf(source, keeper.current?.current() ?? {});
    const judge = judgeTrial((result) => {
      stuck.current = !result.ok && result.kind === 'stuck';
      resolve(result);
    });
    testing.current = { key: frame.key, judge };
    setTrial(frame);
  }), []);

  /** 试运行结束：换上新版本，或拿掉它。 */
  const settleTrial = useCallback((accepted: string | null) => {
    testing.current = null;
    setTrial(null);
    if (accepted !== null) {
      html.current = accepted;
      reload();
    } else if (stuck.current && liveKey.current) {
      // 两个隔离框共用一个进程，新版本卡死会连累旧版本。两个都拿掉，浏览器才会结束那个进程，再重新打开旧版本。
      setLive(null);
      setTimeout(reload, 300);
    }
    stuck.current = false;
  }, [reload]);

  return {
    live, trial, runtimeError, dataState,
    clearError: () => setRuntimeError(null), clearDataState: () => setDataState('saved'),
    readData: () => keeper.current?.current() ?? {},
    register, loaded, show, reload, test, settleTrial,
  };
}
