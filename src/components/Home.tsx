'use client';

import { useEffect, useRef, useState } from 'react';
import { buildSrcDoc, SANDBOX } from '@/lib/sandbox';
import { get, post, remove } from '@/lib/client';
import { KEEP_DAYS, MAX_PROJECTS } from '@/lib/limits';
import { DEFAULT_MODE } from '@/lib/modes';
import type { ModeId, ProjectSummary } from '@/lib/types';
import { Composer } from './Composer';
import { Logo } from './Logo';
import { useAllowance } from './useAllowance';

const REPO = 'https://github.com/puck-muling/atoms-demo';
const QUICK = ['做个记账小工具', '生成一张日出的照片', '做个倒数日'];
const EXAMPLES = [
  { name: '记账小工具', said: '做个记账小工具', took: '标准模式，用时 38 秒' },
  { name: '番茄钟', said: '你给我做一个番茄钟出来，我看一下。', took: '标准模式，用时 27 秒' },
  { name: '倒数日', said: '做一个倒数日小工具：能加多个日子，显示还有几天', took: '极速模式，用时 17 秒。后来又说“主色改成绿色”，16 秒改好' },
];

function Demo({ name, html }: { name: string; html: string }) {
  // 首屏不创建隔离框。临近示例时才加载，离开首页时显式释放。
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const slot = host.current!;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      const frame = document.createElement('iframe');
      frame.title = name;
      frame.setAttribute('sandbox', SANDBOX);
      frame.referrerPolicy = 'no-referrer';
      frame.srcdoc = buildSrcDoc(html, {});
      slot.replaceChildren(frame);
    }, { rootMargin: '500px' });
    observer.observe(slot);
    return () => {
      observer.disconnect();
      slot.replaceChildren();
    };
  }, [name, html]);
  return <div className="demo-slot" ref={host} />;
}

/** 今天、昨天直接说，再早的写日期。 */
function day(at: number): string {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (at >= start.getTime()) return '今天';
  if (at >= start.getTime() - 86_400_000) return '昨天';
  return new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' });
}
/** 手机上先露出几个，其余点开再看。 */
const FIRST = 3;

export function Home({ demos }: { demos: string[] }) {
  const root = useRef<HTMLDivElement>(null);
  const light = useRef<ReturnType<typeof import('./light/motion').mountLight>>(null);
  const submitting = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const [mode, setMode] = useState<ModeId>(DEFAULT_MODE);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [all, showAll] = useState(false);
  const { allowance, refresh } = useAllowance(mode, setMode);

  useEffect(() => {
    const history = () => get<ProjectSummary[]>('/api/projects').then(setProjects, () => {});
    history();
    // 浏览器从往返缓存恢复首页时，重置上次提交，并刷新历史与次数。
    const restore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      submitting.current = false;
      light.current?.clear();
      setBusy(false);
      history();
      refresh();
    };
    window.addEventListener('pageshow', restore);
    return () => window.removeEventListener('pageshow', restore);
  }, [refresh]);

  useEffect(() => {
    let active = true;
    import('./light/motion').then(({ mountLight }) => {
      if (active && root.current && input.current) {
        light.current = mountLight(root.current, input.current);
        root.current.classList.toggle('static-sky', !light.current);
        light.current?.tempo(currentMode.current);
        light.current?.side();
      }
    }).catch(() => { if (active) root.current?.classList.add('static-sky'); });
    return () => {
      active = false;
      clearTimeout(timer.current);
      light.current?.destroy();
      light.current = null;
    };
  }, []);
  const currentMode = useRef(mode);
  useEffect(() => {
    currentMode.current = mode;
    light.current?.tempo(mode);
  }, [mode]);

  // 从工作区点“新建”过来，直接就能写。
  useEffect(() => { if (window.location.hash === '#new') input.current?.focus(); }, []);

  const some = projects.length > 0;
  useEffect(() => { light.current?.side(); }, [some]);

  function fill(text: string) {
    setDraft(text);
    setNotice(null);
    input.current?.focus();
  }

  async function start(prompt: string) {
    if (submitting.current) return;
    submitting.current = true;
    const began = performance.now();
    let delay = 0;
    try { delay = light.current?.receive(prompt) || 0; } catch { light.current?.clear(); }
    setBusy(true);
    setNotice(null);
    try {
      const { id } = await post<{ id: string }>('/api/projects', { prompt, mode });
      if (!root.current) return;
      // 示例和工作台都使用沙箱。切换文档，让卡住的工具可以独立重载。
      const open = () => window.location.assign(`/p/${id}`);
      const wait = delay - (performance.now() - began);
      if (wait > 0) timer.current = window.setTimeout(open, wait);
      else open();
    } catch (error) {
      submitting.current = false;
      light.current?.clear();
      setDraft(prompt);
      input.current?.focus();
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
      input.current?.focus();
    }
  }

  const list = some && (
    <aside className="projects" aria-label="我的项目">
      <button type="button" className="make" onClick={() => {
        fill('');
        window.scrollTo({ top: 0, behavior: 'instant' });
      }}>新建</button>
      <h2>最近的项目{projects.length > FIRST && (
        <button type="button" className="more" aria-expanded={all} onClick={() => showAll(!all)}>{all ? '收起' : `全部 ${projects.length} 个`}</button>
      )}</h2>
      <ul data-all={all}>
        {projects.map((p) => (
          <li key={p.id}>
            <a href={`/p/${p.id}`}><b>{p.title}</b><span>{p.currentVersion ? `版本 ${p.currentVersion}` : '只聊过天'}，{day(p.openedAt)}</span></a>
            <button type="button" className="drop" aria-label={`删除“${p.title}”`} title="删除" onClick={() => drop(p)}>×</button>
          </li>
        ))}
      </ul>
      <p>自动保存在这个浏览器名下。{KEEP_DAYS} 天没打开的可能被清掉。</p>
    </aside>
  );

  return (
    <div ref={root} className="landing" id="top" data-side={some}>
      <canvas id="sky" aria-hidden="true" />
      <header>
        <div className="wrap">
          <Logo home />
          <nav aria-label="主导航">
            <a href="#how">怎么做的</a>
            <a href="#real">做出来的东西</a>
            <a className="keep" href={REPO}>GitHub</a>
          </nav>
        </div>
      </header>
      <main>
        <section className="hero" data-k="0">
          <div className="wrap">
            <div className="pitch">
              <h1><span>说句话，</span><span>小工具就到手。</span></h1>
              <p className="lead">想要什么，直接说。<span>做好了马上能用{some ? '。' : '，不用注册。'}</span></p>
              <Composer
                home
                inputRef={input}
                value={draft}
                onChange={setDraft}
                mode={mode}
                onMode={setMode}
                onSubmit={() => start(draft)}
                busy={busy}
                label="想做什么小工具"
                placeholder="比如，做个倒数日，看看离过年还有几天"
                action="开始"
                busyAction="正在打开…"
                notice={notice}
                allowance={allowance}
                rows={3}
              />
              <div className="quick">
                <span>没想好？试试</span>
                {QUICK.map((said) => (
                  <button key={said} type="button" className="example" disabled={busy} onClick={() => fill(said)}>{said}</button>
                ))}
              </div>
              {list}
            </div>
          </div>
        </section>
        <section className="act" id="how" data-k="1">
          <div className="wrap"><div><h2>你说句话</h2><p>不用想得很周全。哪里没说明白，它会先问你一句，再动手。</p></div></div>
        </section>
        <section className="act" data-k="2">
          <div className="wrap"><div><h2>它替你做</h2><p>写代码、画图、上网查、检查、试运行。每做一步，你都看得见。</p></div></div>
        </section>
        <section className="act" data-k="3">
          <div className="wrap"><div><h2>交到你手上</h2><p>马上能用。哪里不合心意，接着说一句就改。想带走，下载成一个文件，断网也能打开。</p></div></div>
        </section>
        <section className="real" id="real" data-k="4">
          <div className="wrap">
            <h2>这三个，都是它真做出来的</h2>
            <p className="sub">当时说的原话和用时都写在下面。直接点着用。</p>
            <div className="shelf">
              {EXAMPLES.map((x, i) => (
                <article className="tool slab" data-lit key={x.name}>
                  <Demo name={x.name} html={demos[i]} />
                  <div>
                    <q>{x.said}</q>
                    <small>{x.took}</small>
                    <button className="use" disabled={busy || allowance?.builds === 0 || allowance?.messages === 0}
                      onClick={() => start(x.said)}>用这个做</button>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
        <section data-k="4">
          <div className="wrap honest">
            <h2>有些事，它现在还做不了</h2>
            <ul>
              <li>它自己能联网查资料，做出来的小工具不能联网，也不能多人同步</li>
              <li>没有登录和支付，不能上架应用商店</li>
              <li>项目和数据自动保存。换个浏览器就看不到了，想长期留着可以下载一份。</li>
              <li>{KEEP_DAYS} 天没打开的项目可能被清掉。每人最多存 {MAX_PROJECTS} 个，存满时先清只聊过天的。</li>
            </ul>
          </div>
        </section>
        <section className="end" data-k="5">
          <h2>想好了，就说吧。</h2>
          <button className="go" type="button" onClick={() => {
            input.current?.focus({ preventScroll: true });
            window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
          }}>说句话</button>
          <footer>
            <span>顺手，说句话就能用的小工具</span>
            <a href={REPO}>在 GitHub 看代码</a>
            <span>手部模型：WebXR Input Profiles，MIT</span>
          </footer>
        </section>
      </main>
    </div>
  );
}
