'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { post } from '@/lib/client';
import { MAX_PROMPT } from '@/lib/limits';
import { DEFAULT_MODE } from '@/lib/modes';
import type { ModeId } from '@/lib/types';
import { Composer } from './Composer';
import { Logo } from './Logo';
import { Tape } from './Tape';
import { useAllowance } from './useAllowance';

const EXAMPLES = [
  { name: '记账小工具', prompt: '做一个记账小工具：能记收入和支出、选分类，按月看总额和各分类占比。' },
  { name: '番茄钟', prompt: '做一个番茄钟：专注 25 分钟、休息 5 分钟，能暂停和重来，记下今天完成了几个。' },
  { name: '2048 小游戏', prompt: '做一个 2048 小游戏：电脑上用方向键，手机上用手指滑，记住最高分。' },
];

export function Home() {
  const router = useRouter();
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<ModeId>(DEFAULT_MODE);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const { allowance, refresh } = useAllowance(mode, setMode);

  async function start() {
    setBusy(true);
    setNotice(null);
    try {
      const { id } = await post<{ id: string }>('/api/projects', { prompt: draft, mode });
      router.push(`/p/${id}`);
    } catch (error) {
      setNotice((error as Error).message);
      setBusy(false);
      refresh();
    }
  }

  return (
    <main className="home">
      <Logo />
      <h1>说一句，<br />做一个顺手的小工具。</h1>
      <Composer
        inputRef={input}
        value={draft}
        onChange={setDraft}
        mode={mode}
        onMode={setMode}
        onSubmit={start}
        busy={busy}
        label="想做什么小工具"
        placeholder="想做什么？说清楚要能干什么就行。"
        action="开始做"
        busyAction="正在打开…"
        notice={notice}
        allowance={allowance}
        rows={3}
      >
        <Tape value={draft.length} major={10} pxPerUnit={5} label={`已写 ${draft.length} 字，最多 ${MAX_PROMPT} 字`} />
      </Composer>
      <section className="examples" aria-labelledby="examples-title">
        <h2 id="examples-title">没想好？先拿一个试试</h2>
        <ul>
          {EXAMPLES.map((x) => (
            <li key={x.name}>
              <button type="button" onClick={() => { setDraft(x.prompt); input.current?.focus(); }}>
                <b>{x.name}</b>
                <span>{x.prompt.slice(x.prompt.indexOf('：') + 1)}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <div className="scope">
        <p>做得好的是待办、记账、计时、小游戏这类单页小工具。做出来的工具不联网，也没有账号。</p>
        <p><b>现在是试用版，服务更新后项目可能清空。</b>想留下的，在“代码”里点“复制代码”存一份。换一个浏览器打开，看不到你在这里做的项目。</p>
      </div>
    </main>
  );
}
