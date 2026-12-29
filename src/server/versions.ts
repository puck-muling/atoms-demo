import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { checkHtml } from '../lib/app-html.ts';
import { TRIAL_MS } from '../lib/limits.ts';
import { positive, type Command, type Catalog, type Snapshot } from '../lib/versions.ts';
import { checkScriptSyntax } from './check.ts';
import { HttpError } from './errors.ts';
import { projectOf } from './harness.ts';
import type { Who } from './quota.ts';
import { isActive } from './runs.ts';
import { store } from './store.ts';

export function readVersions(id: string, who: Who, number: string | null): Catalog | Snapshot {
  projectOf(id, who);
  const db = store();
  if (number === null) return { versions: db.versionList(id), share: db.shareOf(id) };
  const n = Number(number);
  if (!positive(n) || String(n) !== number) throw new HttpError(400, '版本号不正确。');
  const item = db.getVersion(id, n);
  if (!item) throw new HttpError(404, '找不到这个版本。');
  return { number: n, html: item.html, files: item.tree };
}

export function changeVersion(id: string, who: Who, cmd: Command) {
  const db = store();
  return db.tx(() => {
    const project = projectOf(id, who);
    if (cmd.action === 'revoke') {
      if (!db.revoke(id, cmd.token)) throw new HttpError(409, '链接已变更，请重新打开分享。');
      return { revoked: true };
    }
    const { base } = cmd;
    if (project.currentVersion !== base) throw new HttpError(409, '版本已变化，请保留草稿并刷新页面。');
    if (cmd.action === 'share') {
      const existing = db.shareOf(id);
      if (existing) {
        if (existing.number !== base) throw new HttpError(409, '请先撤销原来的分享链接。');
        return existing;
      }
      const token = randomUUID();
      db.share(id, base, token);
      return { number: base, token };
    }
    if (db.listRuns(id).some(isActive)) throw new HttpError(409, '工具还在制作，请稍后重试。');
    const change = cmd.change;
    const original = db.getVersion(id, 'restore' in change ? change.restore : base);
    if (!original) throw new HttpError(404, '找不到这个版本。');
    const html = 'html' in change ? change.html : original.html;
    if ('html' in change && html === original.html) throw new HttpError(400, '还没有改动。');
    const fingerprint = createHash('sha256').update(JSON.stringify([base, change])).digest('hex');
    const now = Date.now();
    if (cmd.action === 'prepare') {
      const problem = checkHtml(html) ?? checkScriptSyntax(html);
      if (problem) throw new HttpError(400, problem);
      const ticket = randomUUID();
      db.prepareTrial(id, ticket, fingerprint, now);
      return { ticket };
    }
    if (!db.consumeTrial(id, cmd.ticket, fingerprint, now - 15 * 60_000, now - TRIAL_MS)) {
      throw new HttpError(409, '试运行已失效，请重新试运行。');
    }
    const source = 'restore' in change ? 'restore' : 'manual';
    const number = db.commitVersion({
      projectId: id, html, tree: 'restore' in change ? original.tree : undefined, plan: original.plan, source, at: now,
    }, base);
    if (!number) throw new HttpError(409, '版本已更新，请刷新后查看。');
    db.openedNow(id);
    db.addMessage(id, { role: 'assistant', content: 'restore' in change
      ? `用户把版本 ${change.restore} 恢复为版本 ${number}。`
      : `用户手动编辑了代码并保存为版本 ${number}，后续修改以当前代码为准。` });
    return { number, title: original.plan.title };
  });
}
