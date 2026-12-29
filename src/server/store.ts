import 'server-only';
import { copyTree, readTree, sameTree, singlePage, type Tree } from '../lib/files.ts';
import { isEntry, isShare, type Snapshot, type Source } from '../lib/versions.ts';
import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_MODE, isMode } from '../lib/modes.ts';
import { isStep } from '../lib/steps.ts';
import type { AppData, Picture, Plan, ProjectSummary, RunView, SavedData, Step, TrialFailure } from '../lib/types.ts';
import { dataFile, openDatabase, transaction, type Migration } from './database.ts';
import { BUSY, INTERRUPTED, isActive, isStale } from './runs.ts';

export type Project = {
  id: string;
  /** 匿名访客编号的摘要。只有本人能读写这个项目。 */
  owner: string;
  title: string;
  currentVersion: number;
  createdAt: number;
  openedAt: number;
};
export type Message = { role: 'user' | 'assistant'; content: string };
export type Version = {
  projectId: string;
  number: number;
  /** 合成好的网页，图片只写编号。只有图片的版本是空的。 */
  html: string;
  tree: Tree;
  plan: Plan;
  source: Source;
  at: number;
};
/** 等试运行的一份成品。试运行结果要对上编号、第几轮和指纹才算数。 */
export type Candidate = { id: string; round: number; fingerprint: string; html: string; tree: Tree };
export const newCandidate = (round: number, html: string, tree: Tree): Candidate =>
  ({ id: randomUUID(), round, fingerprint: createHash('sha256').update(html).digest('hex').slice(0, 24), html, tree: copyTree(tree) });

export type Run = Omit<RunView, 'steps'> & {
  projectId: string;
  owner: string;
  /** 用户这句话在对话里的编号，规划时只看它之前的几条。 */
  messageId: number;
  /** 这句话是在回答哪一次反问。 */
  answers: string | null;
  /** 这次任务已经扣过制作次数，重试时不再扣。 */
  charged: boolean;
  /** 这次任务已经占用过 DeepSeek 当天的名额，不再重复扣。 */
  usedDeepseek: boolean;
  /** 没做成的类型，写进日志用，不含任何原文。 */
  failure: string | null;
  /** 通过格式检查、等试运行或自动修复时的成品。任务一结束就清掉。 */
  candidate: Candidate | null;
  /** 最初的那次任务。重试时不变，生图和搜索的账都记在它名下。 */
  root: string;
  startedAt: number;
  /** 只要图片时，要画哪几张。 */
  images: Picture[];
  /** 已经用掉几轮工具调用。 */
  rounds: number;
  /** 本次任务自动修过几次。 */
  repairs: number;
  repaired: boolean;
  /** 自动修复接口是否已经启动，防止重复并发调用。 */
  repairStarted: boolean;
  /** 仅在 repairing 期间暂存待修的问题，离开 repairing 就清掉。 */
  repairKind: TrialFailure | null;
  repairError: string | null;
  stageAt: number;
  touchedAt: number;
};
export type ChargeState = 'pending' | 'submitted' | 'ok' | 'failed' | 'unknown';
/** 一笔会花钱的操作。先记下再提交，结果不明的不重发。 */
export type Charge = {
  id: string; root: string; projectId: string; kind: 'image' | 'search'; request: string;
  state: ChargeState; units: number; /** 成功时的结果，JSON 文字。 */ result: string | null; at: number;
};
export type ImageRow = { id: string; projectId: string; path: string; prompt: string; mime: string; width: number; height: number; bytes: number; at: number };

/** 是谁存的、第几次存。同一个页面后发的可以盖先发的，不算冲突。 */
export type Write = { data: AppData; revision: number; writer: string; seq: number };

/** 编号等于登录凭据，库里只存摘要，拿到数据库也冒充不了别人。 */
export const ownerOf = (visitor: string) => createHash('sha256').update(visitor).digest('hex').slice(0, 32);

export const MIGRATIONS: Migration[] = [
  (db) => db.exec(`
    CREATE TABLE projects (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL, current_version INTEGER NOT NULL,
      created_at INTEGER NOT NULL, opened_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX projects_owner ON projects (owner, opened_at);
    CREATE INDEX projects_opened ON projects (opened_at);
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE,
      role TEXT NOT NULL, content TEXT NOT NULL, at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX messages_project ON messages (project_id, id);
    CREATE TABLE versions (
      project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE, number INTEGER NOT NULL,
      html TEXT NOT NULL, plan TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (project_id, number)
    ) STRICT;
    CREATE TABLE runs (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE, owner TEXT NOT NULL,
      stage TEXT NOT NULL, touched_at INTEGER NOT NULL, candidate TEXT, detail TEXT NOT NULL
    ) STRICT;
    CREATE INDEX runs_project ON runs (project_id, seq);
    CREATE INDEX runs_stage ON runs (stage);
    CREATE TABLE app_data (
      project_id TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, revision INTEGER NOT NULL,
      writer TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL
    ) STRICT;
  `),
  (db) => db.exec(`
    CREATE TABLE shares (
      project_id TEXT PRIMARY KEY, number INTEGER NOT NULL, token TEXT UNIQUE NOT NULL,
      FOREIGN KEY(project_id, number) REFERENCES versions(project_id, number) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE version_trials (
      project_id TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE,
      ticket TEXT NOT NULL, fingerprint TEXT NOT NULL, started INTEGER NOT NULL
    ) STRICT;
  `),
  // 第四版。旧版本不补文件记录，打开时当成只有 index.html 的项目。
  (db) => db.exec(`
    CREATE TABLE images (
      id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects ON DELETE CASCADE, path TEXT NOT NULL, prompt TEXT NOT NULL,
      mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, bytes INTEGER NOT NULL, at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX images_project ON images (project_id);
    CREATE TABLE version_files (
      project_id TEXT NOT NULL, number INTEGER NOT NULL, path TEXT NOT NULL, content TEXT, image_id TEXT REFERENCES images,
      PRIMARY KEY (project_id, number, path), CHECK ((content IS NULL) <> (image_id IS NULL)),
      FOREIGN KEY (project_id, number) REFERENCES versions(project_id, number) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX version_files_image ON version_files (image_id);
    CREATE TABLE steps (
      id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
      state TEXT NOT NULL, started INTEGER NOT NULL, detail TEXT NOT NULL
    ) STRICT;
    CREATE INDEX steps_run ON steps (run_id, id);
    CREATE TABLE charges (
      id TEXT PRIMARY KEY, root TEXT NOT NULL, project_id TEXT NOT NULL, kind TEXT NOT NULL, request TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'submitted', 'ok', 'failed', 'unknown')),
      units INTEGER NOT NULL, result TEXT, at INTEGER NOT NULL, settled_at INTEGER
    ) STRICT;
    CREATE INDEX charges_root ON charges (root, at);
    CREATE INDEX charges_state ON charges (state);
    CREATE TABLE summaries (
      project_id TEXT PRIMARY KEY REFERENCES projects ON DELETE CASCADE, upto INTEGER NOT NULL, content TEXT NOT NULL, at INTEGER NOT NULL
    ) STRICT;
  `),
];

function toCandidate(raw: string | number | null): Candidate | null {
  if (typeof raw !== 'string') return null;
  let data: unknown;
  // 升级前留下的是一整段网页，服务启动时那次任务会标成中断，这里不用认。
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const { id, round, fingerprint, html, tree } = data as Record<string, unknown>;
  const files = readTree(tree);
  return typeof id === 'string' && typeof round === 'number' && typeof fingerprint === 'string' && typeof html === 'string' && files
    ? { id, round, fingerprint, html, tree: files } : null;
}

type Row = Record<string, string | number | null>;
const inBusy = `stage IN (${BUSY.map((s) => `'${s}'`).join(', ')})`;

const toProject = (r: Row) => ({
  id: r.id, owner: r.owner, title: r.title, currentVersion: r.current_version, createdAt: r.created_at, openedAt: r.opened_at,
}) as Project;
function toStep(r: Row): Step | null {
  const step: unknown = { ...JSON.parse(r.detail as string), id: Number(r.id), state: r.state, started: Number(r.started) };
  return isStep(step) ? step : null;
}
/** 第三版留下的任务没有后来加的几项，补上默认值。第五版去掉了“标准”，以前用它做的按极速接着做。 */
const toRun = (r: Row) => {
  const run = {
    root: r.id, startedAt: 0, images: [], rounds: 0, repairs: 0,
    ...JSON.parse(r.detail as string),
    id: r.id, projectId: r.project_id, owner: r.owner, stage: r.stage, touchedAt: r.touched_at, candidate: toCandidate(r.candidate),
  } as Run;
  return isMode(run.mode) ? run : { ...run, mode: DEFAULT_MODE };
};
/** 有单独一列的字段不重复写进 detail。 */
const detailOf = ({ id: _i, projectId: _p, owner: _o, stage: _s, touchedAt: _t, candidate: _c, ...detail }: Run) => JSON.stringify(detail);

/** 项目、对话、版本、任务和小工具数据。全是同步读写，要一起生效的几步放进 tx。 */
export class Store {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = openDatabase(file, MIGRATIONS);
  }

  tx<T>(work: () => T): T {
    return transaction(this.db, work);
  }
  private all(sql: string, ...args: (string | number)[]) {
    return this.db.prepare(sql).all(...args) as Row[];
  }
  private one(sql: string, ...args: (string | number)[]) {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }
  private run(sql: string, ...args: (string | number | null)[]) {
    return this.db.prepare(sql).run(...args);
  }

  // ---------- 项目 ----------

  createProject(p: Project): void {
    this.run('INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?)', p.id, p.owner, p.title, p.currentVersion, p.createdAt, p.openedAt);
  }
  getProject(id: string): Project | null {
    const row = this.one('SELECT * FROM projects WHERE id = ?', id);
    return row ? toProject(row) : null;
  }
  listProjects(owner: string): ProjectSummary[] {
    return this.all('SELECT * FROM projects WHERE owner = ? ORDER BY opened_at DESC, created_at DESC', owner)
      .map(toProject).map(({ id, title, currentVersion, openedAt }) => ({ id, title, currentVersion, openedAt }));
  }
  countProjects(owner?: string): number {
    return Number((owner === undefined
      ? this.one('SELECT count(*) AS n FROM projects')
      : this.one('SELECT count(*) AS n FROM projects WHERE owner = ?', owner))!.n);
  }
  openedNow(id: string): void {
    this.run('UPDATE projects SET opened_at = ? WHERE id = ?', Date.now(), id);
  }
  deleteProject(id: string): void {
    this.run('DELETE FROM projects WHERE id = ?', id);
  }
  /** 清掉这个时间以后没打开过的项目。过期任务先标成中断，真正在做的仍不清。 */
  dropUnopened(before: number): number {
    this.interruptStale();
    return Number(this.run(
      `DELETE FROM projects WHERE opened_at < ? AND id NOT IN (SELECT project_id FROM runs WHERE ${inBusy})`, before).changes);
  }
  /** 腾位置：清掉最久没打开、又从没做出过小工具的那一个。没有可清的返回 false。 */
  dropEmptiest(before: number, owner?: string): boolean {
    this.interruptStale();
    const row = this.one(
      `SELECT id FROM projects WHERE current_version = 0 AND opened_at < ? ${owner === undefined ? '' : 'AND owner = ?'}
       AND id NOT IN (SELECT project_id FROM runs WHERE ${inBusy}) ORDER BY opened_at LIMIT 1`,
      before, ...(owner === undefined ? [] : [owner]));
    if (row) this.deleteProject(row.id as string);
    return !!row;
  }

  // ---------- 对话和版本 ----------

  addMessage(projectId: string, m: Message): number {
    return Number(this.run('INSERT INTO messages (project_id, role, content, at) VALUES (?, ?, ?, ?)',
      projectId, m.role, m.content, Date.now()).lastInsertRowid);
  }
  /** 某一句之前的全部对话，按先后顺序。after 之前的已经整理成摘要。 */
  history(projectId: string, before: number, after = 0): (Message & { id: number })[] {
    return this.all('SELECT id, role, content FROM messages WHERE project_id = ? AND id < ? AND id > ? ORDER BY id',
      projectId, before, after) as unknown as (Message & { id: number })[];
  }
  getVersion(projectId: string, number: number): Version | null {
    const r = this.one('SELECT * FROM versions WHERE project_id = ? AND number = ?', projectId, number);
    if (!r) return null;
    return { projectId, number, html: r.html, tree: this.treeOf(projectId, number, r.html as string), plan: JSON.parse(r.plan as string), source: r.source, at: r.at } as Version;
  }
  private treeOf(projectId: string, number: number, html: string): Tree {
    const rows = this.all('SELECT path, content, image_id FROM version_files WHERE project_id = ? AND number = ? ORDER BY path', projectId, number);
    if (!rows.length) return singlePage(html);
    const pick = (key: 'content' | 'image_id') => Object.fromEntries(rows.filter((f) => f[key] !== null).map((f) => [f.path, f[key]]));
    const tree = readTree({ text: pick('content'), images: pick('image_id') });
    if (!tree) throw new Error('版本文件损坏');
    return tree;
  }
  /** 只有当前版本仍是 base 时才写入，返回新版本号；否则返回 null。文件和合成结果要一起存，放在 tx 里调用。 */
  commitVersion(v: Omit<Version, 'number' | 'tree'> & { tree?: Tree }, base: number): number | null {
    const moved = this.run('UPDATE projects SET current_version = ?, title = ? WHERE id = ? AND current_version = ?',
      base + 1, v.plan.title, v.projectId, base);
    if (!moved.changes) return null;
    this.run('INSERT INTO versions VALUES (?, ?, ?, ?, ?, ?)', v.projectId, base + 1, v.html, JSON.stringify(v.plan), v.source, v.at);
    if (v.tree && !sameTree(v.tree, singlePage(v.html))) {
      const add = (path: string, content: string | null, image: string | null) =>
        this.run('INSERT INTO version_files VALUES (?, ?, ?, ?, ?)', v.projectId, base + 1, path, content, image);
      Object.entries(v.tree.text).forEach(([path, content]) => add(path, content, null));
      Object.entries(v.tree.images).forEach(([path, id]) => add(path, null, id));
    }
    return base + 1;
  }

  versionList(id: string) {
    return this.all('SELECT number, source, at FROM versions WHERE project_id = ? ORDER BY number DESC', id)
      .map((row) => {
        if (!isEntry(row)) throw new Error('版本信息损坏');
        return row;
      });
  }
  shareOf(id: string) {
    const row = this.one('SELECT number, token FROM shares WHERE project_id = ?', id);
    if (!row) return null;
    if (!isShare(row)) throw new Error('分享信息损坏');
    return row;
  }
  share(id: string, number: number, token: string) {
    this.run('INSERT INTO shares(project_id, number, token) VALUES (?, ?, ?)', id, number, token);
  }
  revoke(id: string, token: string) {
    return this.run('DELETE FROM shares WHERE project_id = ? AND token = ?', id, token).changes;
  }
  sharedVersion(token: string): Snapshot | null {
    const row = this.one('SELECT project_id, number FROM shares WHERE token = ?', token);
    const version = row && this.getVersion(row.project_id as string, Number(row.number));
    return version ? { number: version.number, html: version.html, files: version.tree } : null;
  }

  // 每个项目只保留最近一次试跑凭证，不在服务器存未保存的源码草稿。
  prepareTrial(id: string, ticket: string, fingerprint: string, now: number) {
    this.run('INSERT OR REPLACE INTO version_trials VALUES (?, ?, ?, ?)', id, ticket, fingerprint, now);
  }
  consumeTrial(id: string, ticket: string, fingerprint: string, earliest: number, latest: number) {
    return this.run(`DELETE FROM version_trials WHERE project_id = ? AND ticket = ?
      AND fingerprint = ? AND started BETWEEN ? AND ?`, id, ticket, fingerprint, earliest, latest).changes;
  }

  // ---------- 图片 ----------

  addImage(i: ImageRow): void {
    this.run('INSERT INTO images VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', i.id, i.projectId, i.path, i.prompt, i.mime, i.width, i.height, i.bytes, i.at);
  }
  getImage(id: string): ImageRow | null {
    const r = this.one('SELECT * FROM images WHERE id = ?', id);
    return r ? { ...r, projectId: r.project_id } as unknown as ImageRow : null;
  }
  imagesOf(projectId: string): ImageRow[] {
    return this.all('SELECT * FROM images WHERE project_id = ? ORDER BY at', projectId).map((r) => ({ ...r, projectId: r.project_id }) as unknown as ImageRow);
  }

  // ---------- 会花钱的操作 ----------

  addCharge(c: Charge): void {
    this.run('INSERT INTO charges (id, root, project_id, kind, request, state, units, result, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      c.id, c.root, c.projectId, c.kind, c.request, c.state, c.units, c.result, c.at);
  }
  /** 已经有结果的不再改。 */
  settleCharge(id: string, state: ChargeState, patch: { units?: number; result?: string } = {}): void {
    this.run(`UPDATE charges SET state = ?, units = coalesce(?, units), result = coalesce(?, result), settled_at = ? WHERE id = ? AND state IN ('pending', 'submitted')`,
      state, patch.units ?? null, patch.result ?? null, state === 'submitted' ? null : Date.now(), id);
  }
  chargesOf(root: string, kind: Charge['kind']): Charge[] {
    return this.all('SELECT * FROM charges WHERE root = ? AND kind = ? ORDER BY at, rowid', root, kind)
      .map((r) => ({ ...r, projectId: r.project_id }) as unknown as Charge);
  }
  /** 服务刚启动：没发出去的作废；发出去还没回音的，结果不明，不会再发。 */
  settleLostCharges(): void {
    this.run("UPDATE charges SET state = 'failed', settled_at = ? WHERE state = 'pending'", Date.now());
    this.run("UPDATE charges SET state = 'unknown', settled_at = ? WHERE state = 'submitted'", Date.now());
  }

  // ---------- 步骤 ----------

  addStep(runId: string, step: Omit<Step, 'id'>): Step {
    const { state, started, ...detail } = step;
    const id = Number(this.run('INSERT INTO steps (run_id, state, started, detail) VALUES (?, ?, ?, ?)', runId, state, started, JSON.stringify(detail)).lastInsertRowid);
    return { id, ...step };
  }
  updateStep(id: number, patch: Partial<Omit<Step, 'id'>>): Step | null {
    const row = this.one('SELECT * FROM steps WHERE id = ?', id);
    const now = row && toStep(row);
    if (!now) return null;
    const next = { ...now, ...patch };
    const { id: _i, state, started, ...detail } = next;
    this.run('UPDATE steps SET state = ?, started = ?, detail = ? WHERE id = ?', state, started, JSON.stringify(detail), id);
    return next;
  }
  stepsOf(runId: string): Step[] {
    return this.all('SELECT * FROM steps WHERE run_id = ? ORDER BY id', runId).map(toStep).filter((s) => s !== null);
  }

  // ---------- 对话摘要 ----------

  getSummary(projectId: string): { upto: number; content: string } | null {
    const r = this.one('SELECT upto, content FROM summaries WHERE project_id = ?', projectId);
    return r ? { upto: Number(r.upto), content: String(r.content) } : null;
  }
  saveSummary(projectId: string, upto: number, content: string): void {
    this.run('INSERT OR REPLACE INTO summaries VALUES (?, ?, ?, ?)', projectId, upto, content, Date.now());
  }

  // ---------- 任务 ----------

  addRun(run: Run): void {
    this.run('INSERT INTO runs (id, project_id, owner, stage, touched_at, candidate, detail) VALUES (?, ?, ?, ?, ?, ?, ?)',
      run.id, run.projectId, run.owner, run.stage, run.touchedAt, run.candidate && JSON.stringify(run.candidate), detailOf(run));
  }
  getRun(id: string): Run | null {
    const row = this.one('SELECT * FROM runs WHERE id = ?', id);
    return row ? toRun(row) : null;
  }
  listRuns(projectId: string): Run[] {
    return this.all('SELECT * FROM runs WHERE project_id = ? ORDER BY seq', projectId).map(toRun);
  }
  activeRuns(): Run[] {
    return this.all(`SELECT * FROM runs WHERE ${inBusy}`).map(toRun).filter(isActive);
  }
  updateRun(id: string, patch: Partial<Run>): Run {
    const run = this.getRun(id);
    if (!run) throw new Error('run not found');
    const next = { ...run, ...patch, touchedAt: Date.now() };
    // 只有等试运行或自动修复时才留着候选代码，没做成或结束后不占地方。
    if (next.stage !== 'trial' && next.stage !== 'repairing') next.candidate = null;
    if (next.stage !== 'repairing') {
      next.repairKind = null;
      next.repairError = null;
    }
    this.run('UPDATE runs SET stage = ?, touched_at = ?, candidate = ?, detail = ? WHERE id = ?',
      next.stage, next.touchedAt, next.candidate && JSON.stringify(next.candidate), detailOf(next), id);
    // 任务停下了，没做完的动作不能还显示“正在做”。
    if (next.stage === 'failed' || next.stage === 'interrupted') {
      this.stepsOf(id).filter((s) => s.state === 'active')
        .forEach((s) => this.updateStep(s.id, { state: 'failed', note: s.note || '没有做完', ms: Date.now() - s.started }));
    }
    return next;
  }
  /** 只报告“还在做”。写代码时一秒一次，不重写整条记录。 */
  touchRun(id: string): void {
    this.run('UPDATE runs SET touched_at = ? WHERE id = ?', Date.now(), id);
  }
  /** 只有还处在 from 阶段才推进，保证重复提交只执行一次，过期的结果也不会盖掉后来的状态。 */
  advance(id: string, from: Run['stage'], patch: Partial<Run>): Run | null {
    return this.getRun(id)?.stage === from ? this.updateRun(id, patch) : null;
  }
  /** 把太久没动静、已经过期不再占名额的任务标成中断。 */
  interruptStale(): number {
    const stale = this.all(`SELECT * FROM runs WHERE ${inBusy}`).map(toRun).filter(isStale);
    stale.forEach((r) => this.updateRun(r.id, { stage: 'interrupted', error: INTERRUPTED, failure: '太久没有动静' }));
    return stale.length;
  }
  /** 服务刚启动时，上次没做完的都不会再有人接着做。 */
  interruptAll(error: string): number {
    const left = this.all(`SELECT id FROM runs WHERE ${inBusy}`);
    left.forEach((r) => this.updateRun(r.id as string, { stage: 'interrupted', error, failure: '服务重启' }));
    return left.length;
  }

  // ---------- 小工具的数据 ----------

  getData(projectId: string): SavedData {
    const row = this.one('SELECT revision, data FROM app_data WHERE project_id = ?', projectId);
    return row ? { revision: Number(row.revision), data: JSON.parse(row.data as string) } : { revision: 0, data: {} };
  }
  /** 存成返回新的编号；这期间别的页面改过就返回 null，一个字都不写。 */
  saveData(projectId: string, w: Write): number | null {
    const row = this.one('SELECT revision, writer, seq, data FROM app_data WHERE project_id = ?', projectId);
    const revision = Number(row?.revision ?? 0);
    const mine = row?.writer === w.writer;
    // 同一个页面先发的后到，已经有更新的了，不用再写。
    if (mine && w.seq <= Number(row!.seq)) return revision;
    if (w.revision !== revision && !mine) return null;
    const data = JSON.stringify(w.data);
    if (row?.data === data) {
      this.run('UPDATE app_data SET writer = ?, seq = ?, at = ? WHERE project_id = ?',
        w.writer, w.seq, Date.now(), projectId);
      return revision;
    }
    this.run(`INSERT INTO app_data VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (project_id) DO UPDATE SET
      revision = excluded.revision, writer = excluded.writer, seq = excluded.seq, data = excluded.data, at = excluded.at`,
      projectId, revision + 1, w.writer, w.seq, data, Date.now());
    return revision + 1;
  }

  close(): void {
    this.db.close();
  }
}

export const RESTARTED = '服务重启了，这次没有做完，可以重试。';

/** 各接口会被分开打包，挂在 globalThis 上才是同一份。第一次打开就是服务刚启动。 */
const holder = globalThis as unknown as { __store?: Store };
export function store(): Store {
  if (!holder.__store) {
    const opened = new Store(dataFile('app.db'));
    opened.tx(() => { opened.interruptAll(RESTARTED); opened.settleLostCharges(); });
    holder.__store = opened;
  }
  return holder.__store;
}
