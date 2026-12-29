'use client';

import { useEffect, useRef, useState } from 'react';
import { get, post } from '@/lib/client';
import { MAX_HTML } from '@/lib/limits';
import type { AppData, TrialResult } from '@/lib/types';
import { isCatalog, isShare, isSnapshot, isTicket, sources, type Catalog, type Change, type Snapshot } from '@/lib/versions';
import type { Shelf } from '@/lib/pictures';
import { Sample } from './Sample';

const headings = { history: '版本历史', editor: '编辑代码', share: '只读分享' };
export type Panel = keyof typeof headings;
type Props = {
  panel: Panel;
  url: string;
  base: number;
  html: string;
  shelf: Shelf;
  readData: () => AppData;
  test: (html: string) => Promise<TrialResult>;
  settle: (html: string | null) => void;
  onSaved: (number: number, html: string, title: string) => void;
  onClose: () => void;
};

function invalid(): never {
  throw new Error('返回内容不完整，请刷新后确认当前版本。');
}
const reason = (e: unknown) => e instanceof Error ? e.message : '操作未完成。';
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function VersionDialog({ panel, url, base, html, shelf, readData, test, settle, onSaved, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [selected, select] = useState<Omit<Snapshot, 'files'>>({ number: base, html });
  const [data] = useState(readData);
  const [compare, setCompare] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const finder = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [missed, setMissed] = useState(false);
  const [draft, setDraft] = useState(html);
  const [passed, setPassed] = useState('');
  const [viewing, setViewing] = useState(false);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [confirmClose, setConfirmClose] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const busy = !!progress;
  const dirty = draft !== html;
  const share = catalog?.share;
  const link = share ? location.origin + '/share#' + share.token : '';
  const chosen = selected.number;
  const editing = panel === 'editor';

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    let ignore = false;
    if (panel !== 'editor') void get<unknown>(url).then((v) => {
      if (!isCatalog(v)) invalid();
      if (!ignore) setCatalog(v);
    }).catch((e) => { if (!ignore) setError(reason(e)); });
    return () => { ignore = true; el.close(); };
  }, [url, panel]);
  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = true; };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  const close = () => {
    if (busy) return;
    if (dirty) setConfirmClose(true);
    else onClose();
  };
  const perform = async (label: string, work: () => Promise<void>) => {
    if (busy) return;
    setError('');
    setConfirmClose(false);
    setProgress(label);
    try { await work(); }
    catch (e) { setError(reason(e)); }
    finally { setProgress(''); }
  };

  const find = () => {
    const el = editor.current;
    if (!query || !el) return;
    let start = draft.indexOf(query, el.selectionEnd);
    if (start < 0) start = draft.indexOf(query);
    setMissed(start < 0);
    if (start < 0) return;
    el.focus();
    el.setSelectionRange(start, start + query.length);
    // 窄屏自动折行，字符所在的屏幕行与源文件行号不同。按输入框的真实宽度测量。
    const style = getComputedStyle(el);
    const mirror = document.createElement('div');
    Object.assign(mirror.style, {
      position: 'fixed', visibility: 'hidden', left: '0', top: '0', pointerEvents: 'none',
      width: el.clientWidth + 'px', font: style.font, lineHeight: style.lineHeight, padding: style.padding,
      whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, tabSize: style.tabSize,
      letterSpacing: style.letterSpacing, overflow: 'hidden',
    });
    const mark = document.createElement('span');
    mark.textContent = query;
    mirror.append(draft.slice(0, start), mark, draft.slice(start + query.length));
    document.body.append(mirror);
    el.scrollTop = Math.max(0, mark.offsetTop - el.clientHeight / 3);
    el.scrollLeft = Math.max(0, mark.offsetLeft - el.clientWidth / 4);
    mirror.remove();
  };

  const choose = (n: number) => perform('正在打开版本…', async () => {
    const snapshot = await get<unknown>(url + '?number=' + n);
    if (!isSnapshot(snapshot) || snapshot.number !== n) invalid();
    if (n === base) setCompare(false);
    select(snapshot);
  });

  const run = async (change: Change, code: string) => {
    const ready = await post<unknown>(url, { action: 'prepare', base, change });
    if (!isTicket(ready)) invalid();
    const result = await test(await shelf.fill(code));
    settle(null);
    if (!result.ok) throw new Error(result.error);
    return ready.ticket;
  };

  const save = async (change: Change, code: string, ticket: string) => {
    setProgress('正在保存…');
    const next = await post<unknown>(url, { action: 'save', base, change, ticket, ok: true });
    if (!next || typeof next !== 'object' || !('number' in next) || next.number !== base + 1 ||
        !('title' in next) || typeof next.title !== 'string') invalid();
    onSaved(next.number, code, next.title);
  };

  const restore = () => perform('正在用当前数据试运行…', async () => {
    const change = { restore: chosen };
    const ticket = await run(change, selected.html);
    await save(change, selected.html, ticket);
  });

  const preview = () => perform('正在检查并试运行…', async () => {
    setPassed('');
    setPassed(await run({ html: draft }, draft));
    setViewing(true);
  });

  const updateShare = () => perform(share ? '正在撤销…' : '正在创建…', async () => {
    if (!catalog) return;
    const result = await post<unknown>(url, share ? { action: 'revoke', token: share.token } : { action: 'share', base });
    if (share) {
      if (!result || typeof result !== 'object' || !('revoked' in result) || result.revoked !== true) invalid();
      setCatalog({ ...catalog, share: null });
      setConfirmRevoke(false);
    } else {
      if (!isShare(result)) invalid();
      setCatalog({ ...catalog, share: result });
    }
    setCopied(false);
  });

  return (
    <dialog className={'version-dialog ' + panel} ref={dialog} aria-labelledby="dialog-title"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <header>
        <h2 id="dialog-title">{headings[panel]}</h2>
        <span>当前版本 {base}</span>
        <button className="close-panel" type="button" onClick={close} disabled={busy} aria-label="关闭">×</button>
      </header>
      {!editing && !catalog && !error && <p role="status">正在读取…</p>}
      {panel === 'history' && catalog && <>
        <div className="past">
          <nav aria-label="历史版本">
            {catalog.versions.map((item) => (
              <button type="button" key={item.number} aria-pressed={chosen === item.number} disabled={busy}
                onClick={() => choose(item.number)}>
                <b>版本 {item.number}</b>{item.number === base && <em>当前</em>}
                <span>{sources[item.source]}</span>
                <small>{date.format(item.at)}</small>
              </button>
            ))}
          </nav>
          <div className="snapshots" data-split={compare}>
            <section>
              {compare && <b>版本 {chosen}</b>}
              <Sample shelf={shelf} key={chosen} html={selected.html} data={data} title={'预览版本 ' + chosen} />
            </section>
            {compare && <section>
              <b>当前版本 {base}</b>
              <Sample shelf={shelf} html={html} data={data} title="当前版本对照" />
            </section>}
          </div>
        </div>
        <footer>
          <p>预览使用数据副本。恢复会创建新版本，保留原有记录。</p>
          {chosen !== base && <button type="button" className="quiet compare" aria-pressed={compare}
            onClick={() => setCompare(!compare)}>{compare ? '退出对照' : '对照当前版'}</button>}
          <button type="button" className="button restore" disabled={busy || chosen >= base} onClick={restore}>
            {chosen === base ? '当前版本' : '恢复版本 ' + chosen}
          </button>
        </footer>
      </>}
      {editing && <>
        {!viewing && <div className="find-code">
          <input type="search" ref={finder} aria-label="查找代码" placeholder="查找文字或代码" value={query}
            onChange={(e) => { setQuery(e.target.value); setMissed(false); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); find(); } }} />
          <button type="button" disabled={!query} onClick={find}>下一处</button>
          {missed && <span role="status">未找到</span>}
        </div>}
        <div className="draft-area">
          <textarea ref={editor} aria-label="编辑网页代码"
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
                e.preventDefault();
                finder.current?.focus();
                finder.current?.select();
              }
            }} spellCheck={false} autoCorrect="off" autoCapitalize="off" wrap="off"
            readOnly={busy} value={draft} hidden={viewing} onChange={(e) => {
              setDraft(e.target.value); setMissed(false); setPassed(''); setError(''); setConfirmClose(false);
            }} />
          {viewing && <Sample shelf={shelf} html={draft} title="草稿预览" data={data} />}
        </div>
        <footer>
          <p>{viewing ? '试运行通过。这里的操作不会保存。' : '改完先试运行，通过后可保存新版本。'}
            {!viewing && <small> {draft.length.toLocaleString()} / {MAX_HTML.toLocaleString()}</small>}</p>
          {viewing
            ? <button type="button" className="quiet" disabled={busy} onClick={() => setViewing(false)}>继续编辑</button>
            : <button type="button" className="quiet try" disabled={busy || !dirty || !draft.trim() || draft.length > MAX_HTML} onClick={preview}>试运行</button>}
          <button type="button" className="button commit" disabled={busy || !passed}
            onClick={() => perform('保存中…', async () => {
              setPassed('');
              setViewing(false);
              await save({ html: draft }, draft, passed);
            })}>保存为新版本</button>
        </footer>
        {confirmClose && <div className="decision"><span>放弃未保存的改动？</span>
          <button type="button" className="quiet" onClick={() => setConfirmClose(false)}>留在这里</button>
          <button type="button" className="quiet" onClick={onClose}>放弃改动</button>
        </div>}
      </>}
      {panel === 'share' && catalog && <div className="share-body">
        <h3>{share ? '正在分享版本 ' + share.number : '分享当前版本 ' + base}</h3>
        <p>拿到链接的人可以试用和查看这版网页的源码。聊天和已存数据不会分享，请先检查网页内容里有没有隐私。</p>
        {share && <>
          <div className="link-box">
            <input aria-label="分享链接" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="button copy-link" onClick={async () => {
              try { await navigator.clipboard.writeText(link); setCopied(true); }
              catch { setError('请选中链接，手动复制。'); }
            }}>{copied ? '已复制' : '复制链接'}</button>
          </div>
          <p>链接固定在版本 {share.number}。要换版本，请撤销后重新创建。撤销不会收回已经打开或保存的副本。</p>
        </>}
        <footer>
          {share && <a href={link} target="_blank" rel="noopener noreferrer">查看分享页 ↗</a>}
          {share && !confirmRevoke
            ? <button type="button" className="quiet revoke" onClick={() => setConfirmRevoke(true)}>撤销分享</button>
            : <button type="button" className="button share-action" onClick={updateShare} disabled={busy}>
              {share ? '确认撤销' : '创建只读链接'}
            </button>}
        </footer>
      </div>}
      {progress && <p className="dialog-status" role="status">{progress}</p>}
      {error && <p className="dialog-issue" role="alert">{error}</p>}
    </dialog>
  );
}
