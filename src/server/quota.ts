import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Who = { visitor: string; ip: string };
export type Refusal = 'visitor' | 'ip' | 'site' | 'deepseek';
type Scope = Refusal;
export type Caps = Record<Scope, number>;

const fromEnv = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
/** 每天的上限。不改代码也能用环境变量调整。 */
export const dailyCaps = (): Caps => ({
  visitor: fromEnv('LIMIT_PER_VISITOR', 20),
  ip: fromEnv('LIMIT_PER_IP', 40),
  site: fromEnv('LIMIT_SITE', 150),
  deepseek: fromEnv('LIMIT_DEEPSEEK', 10),
});
/** 同时在做的任务数上限。 */
export const parallelCaps = () => ({
  visitor: fromEnv('PARALLEL_PER_VISITOR', 1),
  site: fromEnv('PARALLEL_SITE', 5),
});

/** 按北京时间算一天。 */
const today = (now: number) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });

/** 每天用了几次。存在持久目录的 SQLite 里，服务重启不清零。 */
export class Quota {
  private readonly db: DatabaseSync;
  private readonly salt: string;
  private readonly caps: Caps;
  private readonly clock: () => number;

  constructor(file: string, caps: Caps, clock: () => number = Date.now) {
    this.caps = caps;
    this.clock = clock;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS usage_daily (
        day TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY (day, scope, key)
      );
      CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.db.prepare("INSERT OR IGNORE INTO meta VALUES ('salt', ?)").run(randomBytes(32).toString('hex'));
    this.salt = (this.db.prepare("SELECT value FROM meta WHERE name = 'salt'").get() as { value: string }).value;
  }

  /** 库里只存摘要，不存访客编号和 IP 原文；带上日期，隔天对不上是同一个人。 */
  private keys(who: Who, day: string): Record<Scope, string> {
    const digest = (value: string) => createHmac('sha256', this.salt).update(`${day}|${value}`).digest('hex').slice(0, 32);
    return { visitor: digest(`v:${who.visitor}`), ip: digest(`i:${who.ip}`), site: 'all', deepseek: 'all' };
  }

  private count(day: string, scope: Scope, key: string): number {
    const row = this.db.prepare('SELECT count FROM usage_daily WHERE day = ? AND scope = ? AND key = ?').get(day, scope, key);
    return (row as { count: number } | undefined)?.count ?? 0;
  }

  private scopes(cost: Cost): Scope[] {
    return [...(cost.task ? (['visitor', 'ip', 'site'] as const) : []), ...(cost.deepseek ? (['deepseek'] as const) : [])];
  }

  /** 先查后扣，在一个事务里做完。任何一项超限就一项都不扣，返回是哪一项。 */
  charge(who: Who, cost: Cost): Refusal | null {
    const day = today(this.clock());
    const keys = this.keys(who, day);
    const scopes = this.scopes(cost);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const full = scopes.find((s) => this.count(day, s, keys[s]) >= this.caps[s]) ?? null;
      if (!full) {
        const add = this.db.prepare(
          'INSERT INTO usage_daily VALUES (?, ?, ?, 1) ON CONFLICT (day, scope, key) DO UPDATE SET count = count + 1');
        scopes.forEach((s) => add.run(day, s, keys[s]));
        this.db.prepare('DELETE FROM usage_daily WHERE day < ?').run(today(this.clock() - 30 * 86_400_000));
      }
      this.db.exec('COMMIT');
      return full;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  /** 扣了次数但任务没能开始时退回。 */
  refund(who: Who, cost: Cost): void {
    const day = today(this.clock());
    const keys = this.keys(who, day);
    const back = this.db.prepare('UPDATE usage_daily SET count = count - 1 WHERE day = ? AND scope = ? AND key = ? AND count > 0');
    this.scopes(cost).forEach((s) => back.run(day, s, keys[s]));
  }

  status(who: Who): { left: number; fast: boolean } {
    const day = today(this.clock());
    const keys = this.keys(who, day);
    const left = (s: Scope) => Math.max(0, this.caps[s] - this.count(day, s, keys[s]));
    return { left: Math.min(left('visitor'), left('ip'), left('site')), fast: left('deepseek') > 0 };
  }

  close(): void {
    this.db.close();
  }
}
export type Cost = { task: boolean; deepseek: boolean };

/** 用到时才打开，免得构建时就建库。 */
const holder = globalThis as unknown as { __quota?: Quota };
export function quota(): Quota {
  if (!holder.__quota) {
    const dir = process.env.DATA_DIR || join(/* turbopackIgnore: true */ process.cwd(), 'data');
    mkdirSync(dir, { recursive: true });
    holder.__quota = new Quota(join(dir, 'usage.db'), dailyCaps());
  }
  return holder.__quota;
}
