'use client';

import { memo } from 'react';
import { SANDBOX } from '@/lib/sandbox';
import type { Frame } from './usePreview';

const Sandboxed = memo(function Sandboxed({ frame, hidden, register }: {
  frame: Frame;
  hidden: boolean;
  register: (key: string) => (el: HTMLIFrameElement | null) => void;
}) {
  return (
    <iframe
      ref={register(frame.key)}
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

export function Preview({ live, trial, phone, error, onDismiss, register, emptyText }: {
  live: Frame | null;
  trial: Frame | null;
  phone: boolean;
  error: string | null;
  onDismiss: () => void;
  register: (key: string) => (el: HTMLIFrameElement | null) => void;
  emptyText: string;
}) {
  return (
    <div className="preview">
      {error && (
        <div className="runtime-error" role="alert">
          <p>小工具运行时报错：{error}</p>
          <button type="button" className="quiet" onClick={onDismiss}>知道了</button>
        </div>
      )}
      <div className="stage" data-phone={phone}>
        {!live && <div className="empty"><p>{emptyText}</p></div>}
        {[live, trial].filter((f): f is Frame => !!f).map((frame) => (
          <div className="screen" key={frame.key} data-hidden={frame !== live}>
            <Sandboxed frame={frame} hidden={frame !== live} register={register} />
          </div>
        ))}
        {live && trial && <div className="veil" role="status">正在试运行新版本</div>}
      </div>
    </div>
  );
}
