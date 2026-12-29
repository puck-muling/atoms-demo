'use client';

import { memo, type ReactNode } from 'react';
import type { KeeperState } from '@/lib/data-keeper';
import { MAX_APP_DATA } from '@/lib/limits';
import { SANDBOX } from '@/lib/sandbox';
import type { Frame } from './usePreview';

type FrameHooks = {
  register: (key: string) => (el: HTMLIFrameElement | null) => void;
  loaded: (key: string) => void;
};

const Sandboxed = memo(function Sandboxed({ frame, hidden, register, loaded }: { frame: Frame; hidden: boolean } & FrameHooks) {
  return (
    <iframe
      ref={register(frame.key)}
      onLoad={() => loaded(frame.key)}
      className="frame"
      title={hidden ? '正在试运行的新版本' : '小工具预览'}
      sandbox={SANDBOX}
      srcDoc={frame.doc}
      referrerPolicy="no-referrer"
      data-role={hidden ? 'trial' : 'live'}
      inert={hidden}
    />
  );
});

const DATA_TEXT: Record<Exclude<KeeperState, 'saved'>, string> = {
  retrying: '刚才记的数据还没有存上，正在自动重试，先别关掉页面。',
  full: `这个小工具的数据超过了 ${MAX_APP_DATA / 1024} KB，新记的没有存上。删掉一些再试。`,
  replaced: '这个小工具在别的标签页里改过，已经换成最新的数据。你在这里刚改的那一下没有存上，请再改一次。',
};

export function Preview({ live, trial, phone, error, onDismiss, dataState, onDismissData, emptyText, busy, stale, album, ...hooks }: {
  live: Frame | null;
  trial: Frame | null;
  phone: boolean;
  error: string | null;
  onDismiss: () => void;
  dataState: KeeperState;
  onDismissData: () => void;
  emptyText: string;
  busy: boolean;
  /** 正在做新版时，说明眼前的还是旧内容。 */
  stale: string | null;
  /** 要看图时盖在小工具上面。 */
  album: ReactNode;
} & FrameHooks) {
  return (
    <div className="preview">
      {stale && (live || album) && <p className="stale" role="status">{stale}</p>}
      {error && (
        <div className="strip bad" role="alert">
          <p>小工具运行时报错：{error}</p>
          <button type="button" className="quiet" onClick={onDismiss}>知道了</button>
        </div>
      )}
      {dataState !== 'saved' && (
        <div className="strip bad data-state" role="alert">
          <p>{DATA_TEXT[dataState]}</p>
          <button type="button" className="quiet" onClick={onDismissData}>知道了</button>
        </div>
      )}
      <div className="stage" data-phone={phone}>
        {!live && <div className="empty awaiting" role="status" aria-busy={busy}>
          <p>{emptyText}</p>
        </div>}
        {[live, trial].filter((f): f is Frame => !!f).map((frame) => (
          <div className="screen" key={frame.key} data-hidden={frame !== live}>
            <Sandboxed frame={frame} hidden={frame !== live} {...hooks} />
          </div>
        ))}
        {live && trial && <div className="veil" role="status">正在试运行新版本</div>}
        {album}
      </div>
    </div>
  );
}
