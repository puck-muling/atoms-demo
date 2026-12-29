'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { splitReply } from '@/lib/app-html';
import { singlePage } from '@/lib/files';
import { get, post, RequestError, stream } from '@/lib/client';
import { download } from '@/lib/download';
import { KEEP_DAYS } from '@/lib/limits';
import { ownShelf } from '@/lib/pictures';
import { DEFAULT_MODE } from '@/lib/modes';
import type { CandidateView, ModeId, ProjectView, RunView, StepId, StreamEvent } from '@/lib/types';
import { VersionDialog, type Panel } from './VersionDialog';
import { CodeView } from './CodeView';
import { Composer } from './Composer';
import { Logo } from './Logo';
import { Preview } from './Preview';
import { RunCard, type Live } from './RunCard';
import { useAllowance } from './useAllowance';
import { usePreview } from './usePreview';
import { workspaceView, type OutputTab, type WorkspaceTab } from './workspace-view';

const compact = () => window.matchMedia('(max-width: 820px)');
function subscribeLayout(update: () => void) {
  const query = compact();
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
}
const labels = { chat: '聊天', preview: '预览', code: '代码' };
const desktopTabs: WorkspaceTab[] = ['preview', 'code'];
const mobileTabs: WorkspaceTab[] = ['chat', ...desktopTabs];

type Start = { runId: string; mode: ModeId; prompt?: string; retryOf?: string };
type Writing = { step: StepId; startedAt: number; thinking: boolean; text: string };

const BUSY: RunView['stage'][] = ['queued', 'planning', 'planned', 'coding', 'trial', 'repairing'];
const POLL_MS = 2000;

export function Workspace({ id }: { id: string }) {
  const api = `/api/projects/${id}`;
  const [shelf] = useState(() => ownShelf(api));
  const [project, setProject] = useState<ProjectView | null>(null);
  const [missing, setMissing] = useState<{ title: string; detail: string } | null>(null);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [running, setRunning] = useState(false);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<ModeId>(DEFAULT_MODE);
  const [notice, setNotice] = useState<string | null>(null);
  const narrow = useSyncExternalStore(subscribeLayout, () => compact().matches, () => false);
  const [choice, choose] = useState<OutputTab | null>(null);
  const followChat = useRef(true);
  const picked = useRef(false);
  const [chatOpen, setChatOpen] = useState(true);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [expanded, expand] = useState(false);
  const [receipt, setReceipt] = useState('');
  const output = useRef<HTMLElement>(null);
  const [phone, setPhone] = useState(false);
  const [copyLabel, setCopyLabel] = useState('复制代码');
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
    picked.current = false;
    followChat.current = true;

    // 模型一秒吐很多段，攒到下一帧再画。
    let buffer = null as Writing | null;
    let frame = 0;
    const paint = () => { frame ||= requestAnimationFrame(() => { frame = 0; setWriting(buffer && { ...buffer }); }); };
    let made = null as CandidateView | null;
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
      } else if (event.t === 'step') {
        const { step } = event;
        setProject((p) => p && {
          ...p,
          runs: p.runs.map((r) => (r.id !== start.runId ? r : {
            ...r, steps: r.steps.some((s) => s.id === step.id) ? r.steps.map((s) => (s.id === step.id ? step : s)) : [...r.steps, step],
          })),
        });
      } else if (event.t === 'candidate') {
        made = event.candidate;
      }
    };

    try {
      const planned = await stream(`${api}/plan`, start, on);
      if (planned?.stage !== 'planned') return;
      if (!picked.current) choose(null);
      // 试运行结果带上成品的编号、轮次和指纹，晚到的旧结果服务器不认。
      const report = async ({ id: mark, round, fingerprint, html }: CandidateView) => {
        const result = await test(await shelf.fill(html));
        return post<ProjectView>(`${api}/trial`, { runId: start.runId, candidate: { id: mark, round, fingerprint }, ...result });
      };
      const coded = await stream(`${api}/code`, { runId: start.runId }, on);
      if (coded?.stage === 'done') setProject(await get<ProjectView>(api));
      if (coded?.stage !== 'trial' || !made) return;
      buffer = { step: 'trial', startedAt: Date.now(), thinking: false, text: buffer?.text ?? '' };
      paint();
      let next = await report(made);
      let currentRun = next.runs.find((r) => r.id === start.runId);
      while (currentRun?.stage === 'repairing') {
        settleTrial(null);
        putRun(currentRun);
        made = null;
        const fixed = await stream(`${api}/repair`, { runId: start.runId }, on);
        made = made as CandidateView | null;
        if (fixed?.stage !== 'trial' || !made) return;
        buffer = { step: 'trial', startedAt: Date.now(), thinking: false, text: buffer?.text ?? '' };
        paint();
        next = await report(made);
        currentRun = next.runs.find((r) => r.id === start.runId);
      }
      const accepted = currentRun?.stage === 'done';
      settleTrial(accepted ? await shelf.fill(made.html) : null);
      setProject(next);
      if (accepted) setChatOpen(false);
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
      // 闲聊和追问不改变用户正在看的内容。失败时让旧版重新可见。
      if ((last as RunView | null)?.kind === 'build') choose(null);
      setRunning(false);
      running$.current = false;
      refresh();
    }
  }, [api, putRun, refresh, settleTrial, shelf, test]);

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
          const full = await shelf.fill(next.html);
          if (gone || running$.current) return;
          show(full, next.saved);
        }
        if (latest?.stage === 'queued') void execute({ runId: latest.id, mode: latest.mode });
        // 别的窗口正在做，或刚刷新、服务端还没收到断开：隔一会儿再看。
        else if (latest && BUSY.includes(latest.stage)) timer = setTimeout(load, POLL_MS);
      } catch (error) {
        if (gone) return;
        if (error instanceof RequestError && error.status === 404) setMissing({ title: '找不到这个项目', detail: `请用创建项目时的浏览器打开。项目也可能已被删除，或因 ${KEEP_DAYS} 天未打开被清理。` });
        else setMissing({ title: '项目暂时打不开', detail: (error as Error).message });
      }
    };
    void load();
    return () => { gone = true; clearTimeout(timer); };
  }, [api, execute, shelf, show]);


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
  const { code, tab, selected } = workspaceView(
    latest?.stage, reply?.html ?? '', project?.html ?? null, choice, narrow && chatOpen,
  );
  const tabs = narrow ? mobileTabs : desktopTabs;
  const failed = latest?.stage === 'failed' || latest?.stage === 'interrupted';
  const waiting = !project || busy;
  const emptyText = !project ? '正在打开项目…'
    : busy && latest?.stage === 'trial' ? '正在试运行'
    : busy && latest?.stage === 'repairing' ? '正在修复，稍后重新试运行'
    : busy && latest?.kind === 'build' ? '做好后会在这里打开'
    : busy ? '正在整理需求'
    : failed ? '这次没做完，可以在聊天里接着改'
    : '还没有小工具，说一句想做什么就开始。';
  const title = (project?.currentVersion ? project.title : latest?.plan?.title) ?? project?.title ?? '';
  const lines = reply?.html ? reply.html.split('\n').length : 0;

  const featuresBefore = (run: RunView) =>
    project?.runs.find((r) => r.resultVersion === run.baseVersion && run.baseVersion > 0)?.plan?.features ?? null;

  useEffect(() => { if (title) document.title = `${title} · 顺手`; }, [title]);
  useEffect(() => {
    const el = chat.current;
    if (el && followChat.current) el.scrollTop = el.scrollHeight;
  }, [latest?.id, latest?.stage, latest?.plan, reply?.note, chatOpen]);

  useEffect(() => {
    if (!receipt) return;
    const timer = setTimeout(() => setReceipt(''), 4000);
    return () => clearTimeout(timer);
  }, [receipt]);
  useEffect(() => {
    const sync = () => expand(document.fullscreenElement === output.current);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) expand(false);
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  const toggleFull = () => {
    // 不支持原生全屏的设备仍可铺满当前窗口。
    expand(!expanded);
    if (expanded) {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    } else if (document.fullscreenEnabled) {
      void output.current?.requestFullscreen().catch(() => {});
    }
  };

  if (missing) {
    return (
      <main className="lost">
        <h1>{missing.title}</h1>
        <p>{missing.detail}</p>
        <Link className="button" href="/">回首页重新做</Link>
      </main>
    );
  }

  const open = (next: WorkspaceTab) => {
    setChatOpen(next === 'chat');
    if (next !== 'chat') {
      picked.current = true;
      choose(next);
    }
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopyLabel('已复制');
    } catch {
      setCopyLabel('请手动复制');
    }
    setTimeout(() => setCopyLabel('复制代码'), 2200);
  };
  const submit = () => {
    const prompt = draft.trim();
    setDraft('');
    void execute({ runId: crypto.randomUUID(), prompt, mode });
  };
  const write = (text?: string) => {
    if (text !== undefined) setDraft(text);
    setChatOpen(true);
    // 等聊天显示出来再放光标，手机上它原本是藏着的。
    requestAnimationFrame(() => input.current?.focus());
  };
  const save = async () => { if (project?.html) download(project.title, await shelf.fill(project.html)); };

  return (
    <div className="work" data-chat={chatOpen} data-expanded={expanded}>
      <header className="top">
        <Logo />
        <h1>{title}</h1>
        {!!project?.currentVersion && <button type="button" className="version" title="查看版本历史"
          aria-label={'版本历史，当前版本 ' + project.currentVersion} onClick={() => setPanel('history')} disabled={busy}>版本 {project.currentVersion}</button>}
        <p className="keep-note">自动保存，{KEEP_DAYS} 天没打开的可能被清掉</p>
        {!!project?.currentVersion && <button type="button" className="quiet share-open" disabled={busy}
          onClick={() => setPanel('share')}>分享</button>}
        <Link className="quiet new" href="/">新建</Link>
      </header>

      <section className="chat" id="chat" role={narrow ? "tabpanel" : undefined} aria-label="聊天" inert={narrow && !chatOpen}>
        <div className="runs" ref={chat} onScroll={(event) => {
          const el = event.currentTarget;
          followChat.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}>
          {runs.map((run) => (
            <RunCard
              key={run.id}
              run={run}
              latest={run === latest}
              live={run === latest && writing
                ? { step: writing.step, startedAt: writing.startedAt, began: began.current, thinking: writing.thinking, note: reply?.note ?? '' } satisfies Live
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
          busy={waiting}
          label="说一句"
          placeholder={project?.currentVersion ? '想改哪里？也可以直接问' : busy ? '可以先写下想改的地方' : '想做什么？也可以接着聊'}
          action="发送"
          busyAction={elsewhere ? '正在另一处生成' : !project ? '打开中' : '正在处理'}
          notice={notice}
          allowance={allowance}
          rows={2}
        />
      </section>

      <section ref={output} className="output" aria-label="结果">
        <div className="bar">
          {expanded && <strong className="full-title">{title}</strong>}
          <div className="tabs" role="tablist" aria-label="结果">
            {tabs.map((key, index) => (
              <button key={key} type="button" className="tab" role="tab"
                aria-selected={selected === key} aria-controls={key} tabIndex={selected === key ? 0 : -1}
                onClick={() => open(key)}
                onKeyDown={(e) => {
                  const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
                    : e.key === 'ArrowRight' ? (index + 1) % tabs.length
                    : e.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length : null;
                  if (next === null) return;
                  e.preventDefault();
                  open(tabs[next]);
                  e.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                }}
              >{labels[key]}</button>
            ))}
          </div>
          {tab === 'preview' && live && (
            <div className="tools">
              <button type="button" className="quiet phone-toggle" aria-pressed={phone} onClick={() => setPhone(!phone)}>手机宽度</button>
              <button type="button" className="quiet" onClick={preview.reload} disabled={!!trial}>重新加载</button>
              <button type="button" className="quiet" onClick={save}>下载</button>
              <button type="button" className="quiet fullscreen" onClick={toggleFull} aria-pressed={expanded}
                aria-label={expanded ? '退出全屏' : '全屏预览'} title={expanded ? '退出全屏' : '全屏预览'}>
                <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
                  <path d={expanded ? 'M2 7h5V2m6 0v5h5M2 13h5v5m6 0v-5h5' : 'M2 7V2h5m6 0h5v5M2 13v5h5m6 0h5v-5'} />
                </svg>
                {expanded && '退出全屏'}
              </button>
              <button type="button" className="quiet revise" onClick={() => write()}>接着改</button>
            </div>
          )}
          {tab === 'code' && busy && (
            <span className="stream-state">{latest?.stage === 'trial' ? '正在试运行' :
              latest?.stage === 'repairing' ? '正在修复' : lines ? `已写 ${lines} 行` : '正在准备'}</span>
          )}
          {tab === 'code' && code && !busy && (
            <div className="tools">
              <button type="button" className="quiet edit-source" onClick={() => setPanel('editor')}>编辑代码</button>
              <button type="button" className="quiet" onClick={copy} aria-live="polite">{copyLabel}</button>
            </div>
          )}
        </div>
        <div className="panes" inert={selected === 'chat'}>
          <div id="preview" role="tabpanel" aria-label="预览" className="pane" inert={tab !== 'preview'}>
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
              busy={waiting}
              emptyText={emptyText}
            />
          </div>
          {/* 切换时保留预览的运行状态和滚动位置。 */}
          <div id="code" role="tabpanel" aria-label="代码" className="pane over" hidden={tab !== 'code'}>
            {tab === 'code' && <CodeView code={code} writing={running && (writing?.step === 'code' || writing?.step === 'repair')} />}
          </div>
        </div>
        {/* 只在手机上显示。 */}
        {live && <button type="button" className="button revise-bar" onClick={() => write()}>接着改</button>}
      </section>
      {receipt && <div className="receipt" role="status">{receipt}</div>}
      {panel && project?.html && <VersionDialog panel={panel} url={api + '/versions'} base={project.currentVersion}
        html={project.html} shelf={shelf} readData={preview.readData} test={test} settle={settleTrial} onClose={() => setPanel(null)}
        onSaved={(number, html, title) => {
          void shelf.fill(html).then(settleTrial);
          setProject({ ...project, html, files: singlePage(html), title, currentVersion: number });
          setPanel(null);
          setReceipt('已保存为版本 ' + number);
          open('preview');
        }} />}
    </div>
  );
}
