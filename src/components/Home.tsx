'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { get, post, remove } from '@/lib/client';
import { KEEP_DAYS, MAX_PROJECTS } from '@/lib/limits';
import { DEFAULT_MODE } from '@/lib/modes';
import type { ModeId, ProjectSummary } from '@/lib/types';
import { Composer } from './Composer';
import { Logo } from './Logo';
import { useAllowance } from './useAllowance';

const EXAMPLES = [
  { name: '记账小工具', prompt: '做一个记账小工具：能记收入和支出、选分类，按月看总额和各分类占比。' },
  { name: '番茄钟', prompt: '做一个番茄钟：专注 25 分钟、休息 5 分钟，能暂停和重来，记下今天完成了几个。' },
  { name: '2048 小游戏', prompt: '做一个 2048 小游戏：电脑上用方向键，手机上用手指滑，记住最高分。' },
];

const day = (at: number) => new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });

export function Home() {
  const router = useRouter();
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<ModeId>(DEFAULT_MODE);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const { allowance, refresh } = useAllowance(mode, setMode);

  useEffect(() => { get<ProjectSummary[]>('/api/projects').then(setProjects, () => {}); }, []);

  async function start(prompt: string) {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const { id } = await post<{ id: string }>('/api/projects', { prompt, mode });
      router.push(`/p/${id}`);
    } catch (error) {
      setDraft(prompt);
      setNotice((error as Error).message);
      setBusy(false);
      refresh();
    }
  }

  async function drop(project: ProjectSummary) {
    if (!window.confirm(`删除“${project.title}”？对话、小工具和里面记的数据都会删掉，不能恢复。`)) return;
    try {
      await remove(`/api/projects/${project.id}`);
      setProjects((all) => all.filter((p) => p.id !== project.id));
    } catch (error) {
      setNotice((error as Error).message);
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
        onSubmit={() => start(draft)}
        busy={busy}
        label="想做什么小工具"
        placeholder="想做什么？说清楚要能干什么就行。"
        action="开始"
        busyAction="正在打开…"
        notice={notice}
        allowance={allowance}
        rows={3}
      />
      <section className="examples" aria-labelledby="examples-title">
        <h2 id="examples-title">没想好？先拿一个试试</h2>
        <ul>
          {EXAMPLES.map((x) => (
            <li key={x.name}>
              <button type="button" className="example" onClick={() => { setDraft(x.prompt); input.current?.focus(); }}>
                <b>{x.name}</b>
                <span>{x.prompt.slice(x.prompt.indexOf('：') + 1)}</span>
              </button>
              <button type="button" className="quiet use" disabled={busy || allowance?.builds === 0 || allowance?.messages === 0} onClick={() => start(x.prompt)}>用这个做</button>
            </li>
          ))}
        </ul>
      </section>
      {projects.length > 0 && (
        <section className="mine" aria-labelledby="mine-title">
          <h2 id="mine-title">做过的项目</h2>
          <ul>
            {projects.map((p) => (
              <li key={p.id}>
                <Link href={`/p/${p.id}`}>
                  <b>{p.title}</b>
                  <span>{p.currentVersion ? `版本 ${p.currentVersion}` : '还没有小工具'}，{day(p.openedAt)}打开过</span>
                </Link>
                <button type="button" className="quiet" aria-label={`删除“${p.title}”`} onClick={() => drop(p)}>删除</button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="scope">
        <p>做得好的是待办、记账、计时、小游戏这类单页小工具。做出来的工具不联网，也没有账号。</p>
        <p><b>项目和里面记的数据会自动保存，{KEEP_DAYS} 天没打开的可能被清掉。</b>每人最多存 {MAX_PROJECTS} 个，存满时先清只聊过天的。想长期留着就下载一份。换一个浏览器打开，看不到你在这里做的项目。</p>
      </div>
    </main>
  );
}
