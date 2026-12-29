// 只走接口的访客：带自己的 IP 和编号，能把一次任务从头做到尾。
export const uuid = () => crypto.randomUUID();

export class Visitor {
  constructor(base, ip) { this.base = base; this.ip = ip; this.cookie = ''; }
  async call(path, body, headers = {}, method = body ? 'POST' : 'GET') {
    const res = await fetch(this.base() + path, {
      method,
      headers: { 'x-real-ip': this.ip, cookie: this.cookie, ...(body && { 'content-type': 'application/json' }), ...headers },
      body: body && JSON.stringify(body),
    });
    const issued = res.headers.get('set-cookie');
    if (issued) this.cookie = issued.split(';')[0];
    const raw = await res.text();
    const rows = raw.trim() ? raw.trim().split('\n').map((l) => JSON.parse(l)) : [];
    return { status: res.status, issued, body: rows[0], last: rows.filter((r) => r.t === 'run').at(-1)?.run,
      candidate: rows.filter((r) => r.t === 'candidate').at(-1)?.candidate };
  }
  me = async () => (await this.call('/api/me')).body;
  project = async (id) => (await this.call(`/api/projects/${id}`)).body;
  open = (scene, mode = 'standard') => this.call('/api/projects', { prompt: `做一个计数器 场景:${scene}`, mode });
  save = (id, data, revision, seq = 1, writer = 'writer-default') => this.call(`/api/projects/${id}/data`, { data, revision, seq, writer }, {}, 'PUT');
  /** 只上报试的是哪一份，不把整份代码再发回去。 */
  trial = (id, runId, { id: mark, round, fingerprint } = {}, result = { ok: true }) =>
    this.call(`/api/projects/${id}/trial`, { runId, candidate: { id: mark, round, fingerprint }, ...result });
  /** 把一次任务做到底。start 里有 prompt 或 retryOf 就是新的一次，否则接着做已经登记的那次。 */
  async finish(id, start) {
    const runId = start?.runId ?? (start ? uuid() : (await this.project(id)).runs.at(-1).id);
    const planned = await this.call(`/api/projects/${id}/plan`, { mode: 'standard', ...start, runId });
    if (planned.last?.stage !== 'planned') return planned;
    const coded = await this.call(`/api/projects/${id}/code`, { runId });
    const { candidate } = coded;
    if (coded.last?.stage !== 'trial') return coded;
    const { body } = await this.trial(id, runId, candidate);
    return { ...coded, last: body.runs.at(-1) };
  }
  say = (id, scene, mode = 'standard') => this.finish(id, { prompt: `说一句 场景:${scene}`, mode });
  async make(scene = '正常', mode) {
    const opened = await this.open(scene, mode);
    return opened.status === 201 ? { id: opened.body.id, ...(await this.finish(opened.body.id)) } : opened;
  }
}
