import 'server-only';
import { mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Migration = (db: DatabaseSync) => void;

/** 数据都放在同一个持久目录里。 */
export function dataFile(name: string): string {
  const dir = process.env.DATA_DIR || join(/* turbopackIgnore: true */ process.cwd(), 'data');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  return join(dir, name);
}

const numberOf = (db: DatabaseSync, sql: string) => Object.values(db.prepare(sql).get() as Record<string, number>)[0];

/** 一组读写要么全部生效，要么全部不算。里面不能等异步的事，更不能调模型。 */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** 备份文件名带上旧版本号，例如 usage.db.v0.bak。先写临时文件再改名，不会留下半个备份。 */
function backup(db: DatabaseSync, file: string, version: number): void {
  const target = `${file}.v${version}.bak`;
  rmSync(`${target}.tmp`, { force: true });
  db.prepare('VACUUM INTO ?').run(`${target}.tmp`);
  renameSync(`${target}.tmp`, target);
}

/**
 * 打开数据库。结构落后时先备份，再在一个事务里升级到最新。
 * 升级失败会撤回到原样并报错，服务不会带着半新半旧的结构接请求。
 */
export function openDatabase(file: string, migrations: Migration[]): DatabaseSync {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const from = numberOf(db, 'PRAGMA user_version');
    if (from > migrations.length) throw new Error('数据库比程序新，先退回升级前的备份');
    if (from < migrations.length) {
      const used = numberOf(db, "SELECT count(*) FROM sqlite_master WHERE type = 'table'") > 0;
      if (used && file !== ':memory:') backup(db, file, from);
      transaction(db, () => {
        migrations.slice(from).forEach((migrate) => migrate(db));
        db.exec(`PRAGMA user_version = ${migrations.length}`);
      });
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
