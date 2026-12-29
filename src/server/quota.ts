import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Allowance } from '../lib/types.ts';
import { dataFile, openDatabase, transaction, type Migration } from './database.ts';

export type Who = { visitor: string; ip: string };
/** visitor、ip、site 是制作次数，名字和第一版一致，旧记录可以接着用。msg_ 开头的是消息次数。 */
export type Scope = 'visitor' | 'ip' | 'site' | 'deepseek' | 'msg_visitor' | 'msg_ip' | 'msg_site'
  | 'image_visitor' | 'image_ip' | 'image_site' | 'search_visitor' | 'search_ip' | 'search_site';
export type Caps = Record<Scope, number>;
export type Cost = { message?: boolean; build?: boolean; deepseek?: boolean; image?: boolean; search?: boolean };

const fromEnv = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
/** 每天默认不限，只记用了多少。要临时限住某一项，设对应的环境变量，不用改代码。 */
export const dailyCaps = (): Caps => ({
  visitor: fromEnv('LIMIT_PER_VISITOR', Infinity),
  ip: fromEnv('LIMIT_PER_IP', Infinity),
  site: fromEnv('LIMIT_SITE', Infinity),
  deepseek: fromEnv('LIMIT_DEEPSEEK', Infinity),
  msg_visitor: fromEnv('LIMIT_MSG_PER_VISITOR', Infinity),
  msg_ip: fromEnv('LIMIT_MSG_PER_IP', Infinity),
  msg_site: fromEnv('LIMIT_MSG_SITE', Infinity),
  image_visitor: fromEnv('LIMIT_IMAGE_PER_VISITOR', Infinity),
  image_ip: fromEnv('LIMIT_IMAGE_PER_IP', Infinity),
  image_site: fromEnv('LIMIT_IMAGE_SITE', Infinity),
  search_visitor: fromEnv('LIMIT_SEARCH_PER_VISITOR', Infinity),
  search_ip: fromEnv('LIMIT_SEARCH_PER_IP', Infinity),
  search_site: fromEnv('LIMIT_SEARCH_SITE', Infinity),
});
/** 同时在做的任务数上限。 */
export const parallelCaps = () => ({
  visitor: fromEnv('PARALLEL_PER_VISITOR', 1),
  site: fromEnv('PARALLEL_SITE', 5),
});

const IMAGE = ['image_visitor', 'image_ip', 'image_site'] as const;
const SEARCH = ['search_visitor', 'search_ip', 'search_site'] as const;

/** 按北京时间算一天。 */
const today = (now: number) => new Date(now).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });

const MIGRATIONS: Migration[] = [
  // 第一版的表。升级时表已经在，记录原样保留。
  (db) => db.exec(`
    CREATE TABLE IF NOT EXISTS usage_daily (
      day TEXT NOT NULL, scope TEXT NOT NULL, key TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (day, scope, key)
    );
    CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  `),
];

/** 每天用了几次。只扣不退：消息在发出时扣，制作在开始写代码时扣。服务重启不清零。 */
export class Quota {
  private readonly db: DatabaseSync;
  private readonly salt: string;
  private readonly caps: Caps;
  private readonly clock: () => number;

  constructor(file: string, caps: Caps, clock: () => number = Date.now) {
    this.caps = caps;
    this.clock = clock;
    this.db = openDatabase(file, MIGRATIONS);
    this.db.prepare("INSERT OR IGNORE INTO meta VALUES ('salt', ?)").run(randomBytes(32).toString('hex'));
    this.salt = (this.db.prepare("SELECT value FROM meta WHERE name = 'salt'").get() as { value: string }).value;
  }

  /** 库里只存摘要，不存访客编号和 IP 原文；带上日期，隔天对不上是同一个人。 */
  private keys(who: Who, day: string): Record<Scope, string> {
    const digest = (value: string) => createHmac('sha256', this.salt).update(`${day}|${value}`).digest('hex').slice(0, 32);
    const visitor = digest(`v:${who.visitor}`);
    const ip = digest(`i:${who.ip}`);
    return {
      visitor, ip, site: 'all', deepseek: 'all', msg_visitor: visitor, msg_ip: ip, msg_site: 'all',
      image_visitor: visitor, image_ip: ip, image_site: 'all', search_visitor: visitor, search_ip: ip, search_site: 'all',
    };
  }

  private count(day: string, scope: Scope, key: string): number {
    const row = this.db.prepare('SELECT count FROM usage_daily WHERE day = ? AND scope = ? AND key = ?').get(day, scope, key);
    return (row as { count: number } | undefined)?.count ?? 0;
  }

  /** 先查后扣，在一个事务里做完。任何一项超限就一项都不扣，返回是哪一项。 */
  charge(who: Who, cost: Cost): Scope | null {
    const day = today(this.clock());
    const keys = this.keys(who, day);
    const scopes: Scope[] = [
      ...(cost.message ? (['msg_visitor', 'msg_ip', 'msg_site'] as const) : []),
      ...(cost.build ? (['visitor', 'ip', 'site'] as const) : []),
      ...(cost.deepseek ? (['deepseek'] as const) : []),
      ...(cost.image ? IMAGE : []),
      ...(cost.search ? SEARCH : []),
    ];
    return transaction(this.db, () => {
      const full = scopes.find((s) => this.count(day, s, keys[s]) >= this.caps[s]);
      if (full) return full;
      const add = this.db.prepare(
        'INSERT INTO usage_daily VALUES (?, ?, ?, 1) ON CONFLICT (day, scope, key) DO UPDATE SET count = count + 1');
      scopes.forEach((s) => add.run(day, s, keys[s]));
      this.db.prepare('DELETE FROM usage_daily WHERE day < ?').run(today(this.clock() - 30 * 86_400_000));
      return null;
    });
  }

  /** 搜索一次请求里可能实际搜了好几次，做完后把多出来的补记上。可能略微超出上限。 */
  addSearches(who: Who, extra: number): void {
    if (extra <= 0) return;
    const day = today(this.clock());
    const keys = this.keys(who, day);
    const add = this.db.prepare(
      'INSERT INTO usage_daily VALUES (?, ?, ?, ?) ON CONFLICT (day, scope, key) DO UPDATE SET count = count + excluded.count');
    transaction(this.db, () => SEARCH.forEach((s) => add.run(day, s, keys[s], extra)));
  }

  status(who: Who): Allowance {
    const day = today(this.clock());
    const keys = this.keys(who, day);
    const left = (...scopes: Scope[]) => Math.max(0, Math.min(...scopes.map((s) => this.caps[s] - this.count(day, s, keys[s]))));
    // JSON 写不了无穷大，不限就给 null。
    const shown = (n: number) => (n === Infinity ? null : n);
    return {
      messages: shown(left('msg_visitor', 'msg_ip', 'msg_site')),
      builds: shown(left('visitor', 'ip', 'site')),
      fast: left('deepseek') > 0,
    };
  }

  close(): void {
    this.db.close();
  }
}

/** 用到时才打开，免得构建时就建库。 */
const holder = globalThis as unknown as { __quota?: Quota };
export const quota = (): Quota => (holder.__quota ??= new Quota(dataFile('usage.db'), dailyCaps()));
