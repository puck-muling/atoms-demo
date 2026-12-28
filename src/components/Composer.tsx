'use client';

import { useId, type ReactNode, type Ref } from 'react';
import { MAX_PROMPT } from '@/lib/limits';
import { MODEL_LABEL, MODES, modeOf } from '@/lib/modes';
import type { Allowance, ModeId } from '@/lib/types';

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
  inputRef?: Ref<HTMLTextAreaElement>;
  children?: ReactNode;
}) {
  const { value, mode, busy, notice, allowance } = props;
  const fastClosed = allowance?.fast === false;
  const group = useId();
  const ready = !busy && value.trim().length > 0;
  const current = modeOf(mode);

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) props.onSubmit();
      }}
    >
      <textarea
        ref={props.inputRef}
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
      {props.children}
      <div className="composer-bar">
        <fieldset className="modes">
          <legend className="sr">选择模式</legend>
          {MODES.map((m) => {
            const closed = m.id === 'fast' && fastClosed;
            return (
              <label key={m.id} title={closed ? '今天的次数用完了' : `使用 ${MODEL_LABEL[m.model]}`}>
                <input type="radio" name={group} checked={m.id === mode} disabled={closed} onChange={() => props.onMode(m.id)} />
                <span>{m.label}</span>
              </label>
            );
          })}
        </fieldset>
        <button className="button" type="submit" disabled={!ready}>
          {busy ? props.busyAction : props.action}
        </button>
      </div>
      <p className="composer-note" aria-live="polite">
        {notice
          ? <strong>{notice}</strong>
          : <>由 {MODEL_LABEL[current.model]} 来做{current.hint && <em>，{current.hint}</em>}</>}
        {allowance && <span className="left">今天还能做 {allowance.left} 次</span>}
        {fastClosed && <span className="closed">极速今天的次数用完了，明天 0 点（北京时间）恢复。</span>}
      </p>
    </form>
  );
}
