'use client';

import { useId, type Ref } from 'react';
import { MAX_PROMPT } from '@/lib/limits';
import { MODEL_LABEL, MODES, modeOf } from '@/lib/modes';
import type { Allowance, ModeId } from '@/lib/types';

const TOMORROW = '明天 0 点（北京时间）恢复';

export function Composer(props: {
  value: string;
  onChange: (value: string) => void;
  mode: ModeId;
  onMode: (mode: ModeId) => void;
  onSubmit: () => void;
  busy: boolean;
  label: string;
  placeholder: string;
  action: string;
  busyAction: string;
  notice?: string | null;
  allowance: Allowance | null;
  rows: number;
  home?: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const { value, mode, busy, notice, allowance } = props;
  const fastClosed = allowance?.fast === false;
  const silent = allowance?.messages === 0;
  const chatOnly = allowance?.builds === 0 && !silent;
  const group = useId();
  const ready = !busy && !silent && value.trim().length > 0;
  const current = modeOf(mode);

  return (
    <form
      className={props.home ? 'composer hero-form slab' : 'composer'}
      data-lit={props.home || undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) props.onSubmit();
      }}
    >
      <textarea
        ref={props.inputRef}
        readOnly={props.home && busy}
        aria-label={props.label}
        value={value}
        rows={props.rows}
        maxLength={MAX_PROMPT}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        onKeyDown={(e) => {
          // 输入法选字时按回车不提交。
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            if (ready) props.onSubmit();
          }
        }}
      />
      <div className="composer-bar" data-wide={chatOnly || silent}>
        <fieldset className="modes">
          <legend className="sr">选择模式</legend>
          {MODES.map((m) => {
            const closed = m.id === 'fast' && fastClosed;
            return (
              <label key={m.id} data-time={props.home ? m.time : undefined} title={closed ? '今天的次数用完了' : `${MODEL_LABEL[m.model]}，做一个${m.time}`}>
                <input type="radio" name={group} aria-label={props.home ? `${m.label}，${m.time}` : undefined} checked={m.id === mode} disabled={closed || (props.home && busy)} onChange={() => props.onMode(m.id)} />
                <span>{m.label}</span>
              </label>
            );
          })}
        </fieldset>
        <button className={props.home ? 'go' : 'button'} type="submit" disabled={!ready}>
          {busy ? props.busyAction
            : silent ? '今天的消息次数用完了'
              : chatOnly ? '今天的制作次数用完了，还能聊天' : props.action}
        </button>
      </div>
      <p className="composer-note" aria-live="polite">
        {notice
          ? <strong>{notice}</strong>
          : chatOnly ? `由 ${MODEL_LABEL[current.model]} 来答` : <>由 {MODEL_LABEL[current.model]} 来做，<em>{current.time}</em></>}
        {allowance && !silent && !chatOnly && <span className="left">今天还能做 {allowance.builds} 次</span>}
        {chatOnly && <span className="closed">制作次数{TOMORROW}。今天还能发 {allowance.messages} 条消息。</span>}
        {silent && <span className="closed">消息次数{TOMORROW}。</span>}
        {fastClosed && <span className="closed">极速今天的次数用完了，{TOMORROW}。</span>}
      </p>
    </form>
  );
}
