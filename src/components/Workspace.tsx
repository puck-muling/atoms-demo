'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { splitReply } from '@/lib/app-html';
import { get, post, RequestError, stream } from '@/lib/client';
import { download } from '@/lib/download';
import { KEEP_DAYS } from '@/lib/limits';
import { DEFAULT_MODE } from '@/lib/modes';
import type { ModeId, ProjectView, RunView, StepId, StreamEvent } from '@/lib/types';
import { CodeView } from './CodeView';
import { Composer } from './Composer';
import { Logo } from './Logo';
import { Preview } from './Preview';
import { RunCard, type Live } from './RunCard';
import { useAllowance } from './useAllowance';
import { usePreview } from './usePreview';

type Start = { runId: string; mode: ModeId; prompt?: string; retryOf?: string };
type Writing = { step: StepId; startedAt: number; thinking: boolean; text: string };

const BUSY: RunView['stage'][] = ['queued', 'planning', 'planned', 'coding', 'trial', 'repairing'];
const POLL_MS = 2000;

export function Workspace({ id }: { id: string }) {
  const api = `/api/projects/${id}`;
  const [project, setProject] = useState<ProjectView | null>(null);
  const [missing, setMissing] = useState<string | null>(null);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [running, setRunning] = useState(false);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<ModeId>(DEFAULT_MODE);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<'preview' | 'code'>('preview');
  const [chatOpen, setChatOpen] = useState(true);
  const [phone, setPhone] = useState(false);
  const [copied, setCopied] = useState(false);
  /** 刚做好的版本号，用来显示“做好了”。 */
  const [fresh, setFresh] = useState<number | null>(null);
  const preview = usePreview(`${api}/data`);
  const { live, trial, show, test, settleTrial } = preview;
  const { allowance, refresh } = useAllowance(mode, setMode);
  const running$ = useRef(false);
  const chat = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const began = useRef(0);

  const putRun = useCallback((run: RunView) => {
    setProject((p) => p && {
      ...p,
      runs: p.runs.some((r) => r.id === run.id) ? p.runs.map((r) => (r.id === run.id ? run : r)) : [...p.runs, run],
    });
  }, []);

  // ---------- 一次任务：规划 → 写代码 → 试运行。回答和反问在规划后就结束 ----------

  const execute = useCallback(async (start: Start) => {
    if (running$.current) return;
    running$.current = true;
    began.current = Date.now();
    setRunning(true);
    setNotice(null);
    setFresh(null);

    // 模型一秒吐很多段，攒到下一帧再画。
    let buffer = null as Writing | null;
    let frame = 0;
    const paint = () => { frame ||= requestAnimationFrame(() => { frame = 0; setWriting(buffer && { ...buffer }); }); };
    let html = '';
    let last: RunView | null = null;
    const on = (event: StreamEvent) => {
      if (event.t === 'run') {
        last = event.run;
        putRun(event.run);
      } else if (event.t === 'model') {
        // 换备用模型时从头开始，前一家写了一半的内容不要。
        buffer = { step: event.step, startedAt: buffer?.step === event.step ? buffer.startedAt : Date.now(), thinking: false, text: '' };
        setProject((p) => p && {
          ...p,
          runs: p.runs.map((r) => (r.id === start.runId ? { ...r, models: { ...r.models, [event.step]: event.use } } : r)),
        });
        paint();
      } else if (event.t === 'thinking' && buffer && !buffer.thinking && !buffer.text) {
        buffer.thinking = true;
        paint();
      } else if (event.t === 'delta' && buffer) {
        buffer.thinking = false;
        buffer.text += event.text;
        paint();
      } else if (event.t === 'html') {
        html = event.html;
      }
    };

    try {
      const planned = await stream(`${api}/plan`, start, on);
      if (planned?.stage !== 'planned') return;
      setTab('code');
      const coded = await stream(`${api}/code`, { runId: start.runId }, on);
      if (coded?.stage !== 'trial' || !html) return;
      buffer = { step: 'trial', startedAt: Date.now(), thinking: false, text: buffer?.text ?? '' };
      paint();
      const result = await test(html);
      let next = await post<ProjectView>(`${api}/trial`, { runId: start.runId, ...result });
      let currentRun = next.runs.find((r) => r.id === start.runId);
      if (currentRun?.stage === 'repairing') {
        settleTrial(null);
        putRun(currentRun);
        setTab('code');
        html = '';
        const fixed = await stream(`${api}/repair`, { runId: start.runId }, on);
        if (fixed?.stage !== 'trial' || !html) return;
        buffer = { step: 'trial', startedAt: Date.now(), thinking: false, text: buffer?.text ?? '' };
        paint();
        const retried = await test(html);
        next = await post<ProjectView>(`${api}/trial`, { runId: start.runId, ...retried });
        currentRun = next.runs.find((r) => r.id === start.runId);
      }
      const accepted = currentRun?.stage === 'done';
      settleTrial(accepted ? html : null);
      setProject(next);
      if (accepted) {
        setChatOpen(false);
        setFresh(next.currentVersion);
      }
    } catch (error) {
      const reason = (error as Error).message;
      settleTrial(null);
      const run = last as RunView | null;
      if (run && BUSY.includes(run.stage)) {
        putRun({ ...run, stage: 'interrupted', error: reason });
      } else {
        setNotice(reason);
        if (start.prompt) setDraft((d) => d || start.prompt!);
      }
    } finally {
      cancelAnimationFrame(frame);
      setWriting(null);
      setTab('preview');
      setRunning(false);
      running$.current = false;
      refresh();
    }
  }, [api, putRun, refresh, settleTrial, test]);

  // ---------- 打开页面 ----------

  useEffect(() => {
    let gone = false;
    let timer: ReturnType<typeof setTimeout>;
    let shown = 0;
    const load = async () => {
      try {
        const next = await get<ProjectView>(api);
        if (gone || running$.current) return;
        setProject(next);
        const latest = next.runs.at(-1);
        if (latest) setMode(latest.mode);
        if (next.html && next.currentVersion !== shown) {
          shown = next.currentVersion;
          show(next.html, next.saved);
        }
        if (latest?.stage === 'queued') void execute({ runId: latest.id, mode: latest.mode });
        // 别的窗口正在做，或刚刷新、服务端还没收到断开：隔一会儿再看。
        else if (latest && BUSY.includes(latest.stage)) timer = setTimeout(load, POLL_MS);
      } catch (error) {
        if (gone) return;
        if (error instanceof RequestError && error.status === 404) setMissing(`找不到这个项目。它可能已经删掉，或者 ${KEEP_DAYS} 天没打开被清掉了；在别的浏览器里做的项目，这里也打不开。`);
        else setMissing((error as Error).message);
      }
    };
    void load();
    return () => { gone = true; clearTimeout(timer); };
  }, [api, execute, show]);


  // ---------- 显示 ----------

  const reply = useMemo(() => (writing?.step === 'plan' || !writing ? null : splitReply(writing.text)), [writing]);
  // 重试过的那次不再单独显示，只留最后一次。
  const runs = useMemo(() => {
    const replaced = new Set(project?.runs.map((r) => r.retryOf));
    return project?.runs.filter((r) => !replaced.has(r.id)) ?? [];
  }, [project]);
  const latest = runs.at(-1);
  const elsewhere = !running && !!latest && BUSY.includes(latest.stage);
  const busy = running || elsewhere;
  const code = reply?.html || project?.html || '';
  const title = (project?.currentVersion ? project.title : latest?.plan?.title) ?? project?.title ?? '';
  const lines = reply?.html ? reply.html.split('\n').length : 0;

  const featuresBefore = (run: RunView) =>
    project?.runs.find((r) => r.resultVersion === run.baseVersion && run.baseVersion > 0)?.plan?.features ?? null;

  useEffect(() => { if (title) document.title = `${title} · 顺手`; }, [title]);
  useEffect(() => {
    const el = chat.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [latest?.id, latest?.stage, latest?.plan, reply?.note]);

  if (missing) {
    return (
      <main className="lost">
        <h1>{missing}</h1>
        <Link className="button" href="/">回首页重新做</Link>
      </main>
    );
  }

  const open = (next: 'preview' | 'code') => { setTab(next); setChatOpen(false); };
  const copy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };
  const submit = () => {
    const prompt = draft.trim();
    setDraft('');
    void execute({ runId: crypto.randomUUID(), prompt, mode });
  };
  const write = (text?: string) => {
    if (text !== undefined) setDraft(text);
    setFresh(null);
    setChatOpen(true);
    // 等聊天显示出来再放光标，手机上它原本是藏着的。
    requestAnimationFrame(() => input.current?.focus());
  };
  const save = () => { if (project?.html) download(project.title, project.html); };

  return (
    <div className="work" data-chat={chatOpen}>
      <header className="top">
        <Logo />
        <h1>{title}</h1>
        {!!project?.currentVersion && <span className="version">版本 {project.currentVersion}</span>}
        <p className="keep-note">自动保存，{KEEP_DAYS} 天没打开的可能被清掉</p>
        <Link className="quiet new" href="/">新建</Link>
      </header>

      <section className="chat" aria-label="聊天">
        <div className="runs" ref={chat}>
          {runs.map((run) => (
            <RunCard
              key={run.id}
              run={run}
              latest={run === latest}
              live={run === latest && writing
                ? { step: writing.step, startedAt: writing.startedAt, began: began.current, thinking: writing.thinking, note: reply?.note ?? '', lines } satisfies Live
                : null}
              previous={featuresBefore(run)}
              busy={busy}
              onRetry={() => execute({ runId: crypto.randomUUID(), retryOf: run.id, mode })}
              onPick={write}
            />
          ))}
        </div>
        <Composer
          inputRef={input}
          value={draft}
          onChange={setDraft}
          mode={mode}
          onMode={setMode}
          onSubmit={submit}
          busy={busy}
          label="说一句"
          placeholder={project?.currentVersion ? '想改哪里？也可以直接问' : busy ? '做好以后，在这里接着说' : '想做什么？也可以接着聊'}
          action="发送"
          busyAction={elsewhere ? '正在另一处生成' : '正在处理…'}
          notice={notice}
          allowance={allowance}
          rows={2}
        />
      </section>

      <section className="output" aria-label="结果">
        <div className="bar">
          <div className="tabs" role="tablist" aria-label="结果">
            <button type="button" className="tab chat-tab" role="tab" aria-selected={chatOpen} onClick={() => setChatOpen(true)}>聊天</button>
            <button type="button" className="tab" role="tab" aria-selected={tab === 'preview'} onClick={() => open('preview')}>预览</button>
            <button type="button" className="tab" role="tab" aria-selected={tab === 'code'} onClick={() => open('code')}>代码</button>
          </div>
          {tab === 'preview' && live && (
            <div className="tools">
              <button type="button" className="quiet phone-toggle" aria-pressed={phone} onClick={() => setPhone(!phone)}>手机宽度</button>
              <button type="button" className="quiet" onClick={preview.reload} disabled={!!trial}>重新加载</button>
              <button type="button" className="quiet" onClick={save}>下载</button>
            </div>
          )}
          {tab === 'code' && code && !running && (
            <div className="tools">
              <button type="button" className="quiet" onClick={copy}>{copied ? '已复制' : '复制代码'}</button>
            </div>
          )}
        </div>
        <div className="panes">
          <div className="pane" inert={tab !== 'preview'}>
            <Preview
              live={live}
              trial={trial}
              phone={phone}
              error={preview.runtimeError}
              onDismiss={preview.clearError}
              dataState={preview.dataState}
              onDismissData={preview.clearDataState}
              register={preview.register}
              loaded={preview.loaded}
              emptyText={busy && latest?.kind === 'build' ? '做好后会自动显示在这里。' : '还没有小工具，说一句想做什么就开始。'}
            >
              {fresh !== null && fresh === project?.currentVersion && (
                <div className="strip ready" role="status">
                  <p><b>做好了</b>版本 {fresh}，可以直接用，记的数据会自动保存。</p>
                  <button type="button" className="button" onClick={save}>下载</button>
                  <button type="button" className="quiet revise" onClick={() => write()}>接着改</button>
                </div>
              )}
            </Preview>
          </div>
          {/* 预览一直留在下面运行，代码盖在上面，切换时小工具不会重新加载。 */}
          {tab === 'code' && <div className="pane over"><CodeView code={code} writing={running && (writing?.step === 'code' || writing?.step === 'repair')} /></div>}
        </div>
        {/* 只在手机上显示。 */}
        {live && <button type="button" className="button revise-bar" onClick={() => write()}>接着改</button>}
      </section>
    </div>
  );
}
