import 'server-only';
import { splitReply } from '../lib/app-html.ts';
import { copyTree, ENTRY, sameTree, textPath } from '../lib/files.ts';
import { MAX_CONVERSATION } from '../lib/limits.ts';
import type { ModeId, Step } from '../lib/types.ts';
import { checkTree } from './check.ts';
import type { ChatEvents } from './models.ts';
import { conversationText, summaryMessages } from './prompts.ts';
import { within } from './plan.ts';
import { peek, type Message } from './protocol.ts';
import { store } from './store.ts';
import { CodeError, type Talker } from './talk.ts';
import { beginStep, endStep, lineChange, TOOLS, useTool, type Desk } from './tools.ts';

/** 检查没过，最多提醒几次。 */
const NUDGES = 2;
/** 一段最多做多久，到时间就看现在这份能不能用，免得反复重写。极速留到 8 分钟，因为备用的 M4 慢，也要做得完。 */
const TIME_MS: Record<ModeId, number> = { fast: 8 * 60_000, deep: 12 * 60_000 };
const FILE_EVERY_MS = 80;

/** 模型边写参数，页面边看到文件内容。每个工具调用从开始写参数起就是一个步骤。 */
function watchWriting(desk: Desk): { live: ChatEvents; steps: Map<number, Step>; drop: () => void } {
  const steps = new Map<number, Step>();
  const sent = new Map<number, { at: number; time: number }>();
  const live: ChatEvents = {
    call: (index, name, args) => {
      if (name !== 'write_file' && name !== 'edit_file') return;
      let step = steps.get(index);
      const before = steps.get(index - 1);
      // 开始写下一个，说明上一个写完了，用时到这里为止。
      if (!step && before) steps.set(index - 1, { ...before, ms: Date.now() - before.started });
      if (!step) steps.set(index, step = beginStep(desk, { kind: name === 'write_file' ? 'write' : 'edit' }));
      const path = peek(args, 'path');
      if (path?.done && !step.target && textPath(path.text)) {
        const target = textPath(path.text)!;
        const next = store().updateStep(step.id, { target, created: name === 'write_file' && !Object.hasOwn(desk.tree.text, target) });
        if (next) {
          steps.set(index, step = next);
          desk.emit({ t: 'step', step });
        }
      }
      if (name !== 'write_file') return;
      const content = peek(args, 'content');
      const last = sent.get(index) ?? { at: 0, time: 0 };
      if (!content || content.text.length === last.at || (!content.done && Date.now() - last.time < FILE_EVERY_MS)) return;
      desk.emit({ t: 'file', step: step.id, path: step.target, at: last.at, text: content.text.slice(last.at) });
      sent.set(index, { at: content.text.length, time: Date.now() });
    },
  };
  /** 写到一半断了，换人重写：这几步没做成。 */
  const drop = () => {
    steps.forEach((s) => endStep(desk, s, { state: 'failed', note: '写到一半断了' }));
    steps.clear();
    sent.clear();
  };
  return { live, steps, drop };
}

/** 给用户看的说明：只留中文段落（用户用别的语言时照留），去掉代码记号。 */
export function plainNote(raw: string, prompt: string): string {
  const parts = raw.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chinese = parts.filter((p) => /[\u4e00-\u9fff]/.test(p));
  const kept = /[\u4e00-\u9fff]/.test(prompt) && chinese.length ? chinese : parts;
  // 说明太长没人看，在一句话的结尾收住。
  return within(kept.join('\n').replace(/\*\*|`/g, ''), 200);
}
/** 步数用完但东西能用：如实说，不装作都做完了。 */
const STOPPED = '做到步数上限先停下了，现在这版检查和试运行都通过。要是有哪里没做到，接着说一句。';

/** 让模型自己用工具把活干完，返回给用户的说明。文件都改在 desk.tree 上。 */
export async function work(desk: Desk, talker: Talker, messages: Message[], rounds: number): Promise<string> {
  const began = copyTree(desk.tree);
  const deadline = Date.now() + TIME_MS[desk.run.mode];
  let nudges = 0;
  let last = '';
  let repeats = 0;
  /** 上一次检查通过时的文件。没再改过就不用重复检查。 */
  let clean: typeof began | null = null;
  const verify = (): string | null => {
    if (sameTree(desk.tree, began)) return '还没有改动任何文件。';
    if (clean && sameTree(clean, desk.tree)) return null;
    const step = beginStep(desk, { kind: 'check' });
    const { problems } = checkTree(desk.tree, desk.previous);
    endStep(desk, step, problems.length ? { state: 'failed', note: problems.join('\n') } : {});
    return problems.length ? problems.join('\n') : null;
  };

  for (let round = 0; round < rounds && Date.now() < deadline; round++) {
    const writing = watchWriting(desk);
    const reply = await talker.ask(messages, TOOLS, (r) => r, writing.live, writing.drop);
    store().updateRun(desk.run.id, { rounds: (store().getRun(desk.run.id)?.rounds ?? 0) + 1 });
    messages.push({ role: 'assistant', content: reply.text, calls: reply.calls, native: reply.native });

    if (!reply.calls.length) {
      let { note } = splitReply(reply.text);
      const { html } = splitReply(reply.text);
      // 有的模型不用工具，直接把整份网页写在回复里，也收下。
      if (html) {
        const step = beginStep(desk, { kind: 'write', target: ENTRY, created: !Object.hasOwn(desk.tree.text, ENTRY) });
        const change = lineChange(desk.tree.text[ENTRY] ?? '', html);
        desk.tree = copyTree(desk.tree);
        desk.tree.text[ENTRY] = html;
        desk.emit({ t: 'file', step: step.id, path: ENTRY, at: 0, text: html });
        endStep(desk, step, change);
      } else note = plainNote(reply.text, desk.run.prompt);
      const problem = verify();
      if (!problem) return note;
      if (nudges++ >= NUDGES) throw new CodeError(problem);
      messages.push({ role: 'user', content: `还不能交给用户：\n${problem}\n用工具改好，再用一两句话告诉用户做了什么。` });
      continue;
    }

    for (const [index, call] of reply.calls.entries()) {
      const key = JSON.stringify([call.name, call.args, desk.tree]);
      repeats = key === last ? repeats + 1 : 0;
      last = key;
      const done = repeats > 0
        ? { content: '和上一步完全一样，文件也没有变过，没有再做。换个办法，或者直接结束。', failed: true }
        : await useTool(desk, call, writing.steps.get(index));
      const started = repeats > 0 && writing.steps.get(index);
      if (started) endStep(desk, started, { state: 'failed', note: '和上一步重复，没有再做' });
      if (call.name === 'run_check' && !done.failed) clean = desk.tree;
      const left = rounds - round - 1;
      const hurry = left <= 3 && index === reply.calls.length - 1 ? `\n（还能再做 ${left} 轮，把没做完的一次改完，检查后就结束。）` : '';
      messages.push({ role: 'tool', id: call.id, content: done.content + hurry, failed: done.failed });
    }
    // 连着重复两次，再问下去也是一样。
    if (repeats >= 2) break;
  }
  // 步数或时间用完：现在这份能用就用，不能用就说清楚。
  const problem = verify();
  if (problem) throw new CodeError(`步数用完了还没做好：${problem}`);
  return STOPPED;
}

/** 这个项目到现在为止的完整对话。快装不下时，把最早的部分整理成摘要，并在步骤里写明。 */
export async function conversation(desk: Pick<Desk, 'run' | 'emit'>, talker: Talker, limit = MAX_CONVERSATION): Promise<string> {
  const { run } = desk;
  const db = store();
  const summary = db.getSummary(run.projectId);
  const past = db.history(run.projectId, run.messageId, summary?.upto ?? 0);
  if (past.reduce((n, m) => n + m.content.length, summary?.content.length ?? 0) <= limit) return conversationText(summary?.content ?? '', past);

  const cut = Math.max(1, Math.floor(past.length / 2));
  const [early, late] = [past.slice(0, cut), past.slice(cut)];
  const step = beginStep(desk, { kind: 'summary', note: `对话太长，最早的 ${early.length} 条整理成了摘要` });
  const content = await talker.ask(summaryMessages(conversationText(summary?.content ?? '', early)), [], (r) => {
    const text = r.text.trim().slice(0, limit / 4);
    // 空的摘要存下去，就等于悄悄丢掉了前面的对话。
    if (!text) throw new CodeError('对话摘要是空的');
    return text;
  });
  db.saveSummary(run.projectId, early.at(-1)!.id, content);
  endStep(desk, step);
  return conversationText(content, late);
}
