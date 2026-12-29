// 第四版：虚拟路径、上限和多文件合成。
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { compose, imagesIn, withImages } from '../src/lib/compose.ts';
import { isImagePath, overLimit, readTree, sameTree, singlePage, textPath, type Tree } from '../src/lib/files.ts';
import { MAX_FILES, MAX_FILE_CHARS, MAX_SOURCE } from '../src/lib/limits.ts';
import { checkTree } from '../src/server/check.ts';
import { openDatabase } from '../src/server/database.ts';
import { MIGRATIONS, Store } from '../src/server/store.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const page = (head: string, body: string) => `<!DOCTYPE html>\n<html lang="zh"><head>${head}</head><body>${body}</body></html>`;
const tree = (text: Record<string, string>, images: Record<string, string> = {}): Tree => ({ text, images });

test('路径：只收项目里的相对路径和固定几种类型', () => {
  for (const ok of ['index.html', 'styles/main.css', 'scripts/app.js', 'scripts/工具/计算.js', 'assets/icon.svg', './app.js', 'a.min.js']) assert.ok(textPath(ok), ok);
  for (const bad of ['', '/etc/passwd', '../x.js', 'a/../../x.js', 'a//b.js', 'C:\\x.js', 'x.html', 'pages/index.html', 'x.php', '.env', 'a/.env.js', 'x.js\0', 'http://a.com/x.js',
    'a/b/c/d/e/f.js', `${'x'.repeat(120)}.js`, '__proto__', 'constructor', 3, null, {}]) assert.equal(textPath(bad), null, JSON.stringify(bad));
  assert.ok(isImagePath('assets/日出.jpg') && !isImagePath('x.jpg') && !isImagePath('assets/../x.jpg') && !isImagePath('assets/x.svg'));
  assert.ok(readTree(tree({ 'index.html': 'x' }, { 'assets/a.jpg': ID })));
  for (const bad of [null, [], {}, { text: {} }, { text: {}, images: {} }, { text: { 'a.js': 'x' }, images: {} }, { text: { 'index.html': 1 }, images: {} },
    { text: { 'index.html': '', '../a.js': '' }, images: {} }, { text: { 'index.html': '' }, images: { 'assets/a.jpg': '../../x' } }]) assert.equal(readTree(bad), null, JSON.stringify(bad));
});

test('上限：文件数、单个文件和总大小都有', () => {
  assert.equal(overLimit(tree({ 'index.html': 'x' })), null);
  assert.match(overLimit(tree(Object.fromEntries(Array.from({ length: MAX_FILES + 1 }, (_, i) => [`a${i}.js`, '']))))!, /文件太多/);
  assert.match(overLimit(tree({ 'a.js': 'x'.repeat(MAX_FILE_CHARS + 1) }))!, /a\.js 太长/);
  assert.match(overLimit(tree({ 'a.js': 'x'.repeat(MAX_FILE_CHARS), 'b.js': 'x'.repeat(MAX_SOURCE - MAX_FILE_CHARS + 1) }))!, /合起来/);
});

test('合成：旧的单页网页一个字都不变', () => {
  const old = page('<style>body{background:url(data:image/png;base64,AA==)}</style><meta charset="utf-8">', '<!-- <link rel="stylesheet" href="x.css"> --><a href="other.html">链接</a><img src="data:,"><script>const s = "<link rel=stylesheet href=x.css>";</script>');
  assert.deepEqual(compose(singlePage(old)), { html: old, problems: [] });
  assert.deepEqual(compose(tree({ 'a.js': '' })).problems, ['缺少入口文件 index.html。']);
});

test('合成：样式和脚本按入口里的顺序放进去，defer 的挪到最后', () => {
  const { html, problems } = compose(tree({
    'index.html': page('<link rel="stylesheet" href="styles/a.css" media="print"><script defer src="scripts/late.js"></script><script src="scripts/early.js"></script>', '<p>好</p><script src="./scripts/mid.js"></script>'),
    'styles/a.css': 'p{color:red}', 'scripts/late.js': 'LATE', 'scripts/early.js': 'EARLY', 'scripts/mid.js': 'MID',
  }));
  assert.deepEqual(problems, []);
  assert.match(html, /<style media="print">\np\{color:red\}\n<\/style>/);
  assert.deepEqual([...html.matchAll(/EARLY|MID|LATE|<\/body>|好/g)].map((m) => m[0]), ['EARLY', '好', 'MID', 'LATE', '</body>']);
  assert.doesNotMatch(html, /src=|href=/);
});

test('合成：代码里的结束标签不会把标签提前关掉，替换符号原样保留', () => {
  const js = 'const a = "</script><b>"; const b = "<!-- <script>"; const c = "$& $1 $$";';
  const { html } = compose(tree({ 'index.html': page('<link rel=stylesheet href=a.css>', '<script src=a.js></script><i>尾</i>'), 'a.js': js, 'a.css': 'p::after{content:"</style>"}' }));
  assert.equal(html.match(/<\/script>/g)!.length, 1);
  assert.equal(html.match(/<\/style>/g)!.length, 1);
  const code = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
  assert.deepEqual(new Function(`${code}; return [a, b, c];`)(), ['</script><b>', '<!-- <script>', '$& $1 $$']);
});

test('合成：图片写在网页、样式和脚本里都认，换成真图后断网能看', async () => {
  const made = compose(tree({
    'index.html': page('<link rel="stylesheet" href="styles/m.css"><style>i{background:url(assets/日出.jpg)}</style>', '<img alt="x" src="assets/日出.jpg"><img src="assets/icon.svg"><script src="scripts/a.js"></script>'),
    'styles/m.css': 'body{background:url("../assets/日出.jpg") center}', 'scripts/a.js': "pic.src = './assets/日出.jpg';", 'assets/icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0(\')"/></svg>',
  }, { 'assets/日出.jpg': ID }));
  assert.deepEqual(made.problems, []);
  assert.equal(made.html.split(`shunshou-image:${ID}`).length - 1, 4);
  assert.deepEqual(imagesIn(made.html), [ID]);
  let loads = 0;
  const full = await withImages(made.html, async () => { loads++; return 'data:image/jpeg;base64,$&AAAA'; });
  assert.ok(loads === 1 && !full.includes('shunshou-image') && full.split('data:image/jpeg;base64,$&AAAA').length === 5);
  assert.ok((await withImages(made.html, async () => null)).includes('src="data:,"'), '取不到就留空');
});

test('合成：引用的文件不在、@import、模块脚本都说清楚', () => {
  const { problems } = compose(tree({
    'index.html': page('<link rel="stylesheet" href="styles/no.css"><link rel="stylesheet" href="styles/m.css"><script type="module" src="a.js"></script>', '<img src="assets/没有.jpg"><script src="a.js"></script>'),
    'styles/m.css': '@import "x.css"; b{background:url(../assets/no.png)} /* @import 注释不算 */', 'a.js': "x.src = 'assets/缺.jpg'",
  }));
  for (const re of [/index\.html 引用的文件不存在：styles\/no\.css/, /styles\/m\.css 用了 @import/, /module/, /assets\/没有\.jpg/, /styles\/m\.css 引用的文件不存在：\.\.\/assets\/no\.png/, /a\.js 引用的文件不存在：assets\/缺\.jpg/]) {
    assert.ok(problems.some((p) => re.test(p)), String(re));
  }
  assert.ok(sameTree(tree({ a: '1', b: '2' }), tree({ b: '2', a: '1' })) && !sameTree(tree({ a: '1' }), tree({ a: '2' })));
});

test('整体检查：空网页、脚本语法、引用和缩水都拦，说得出是哪个文件哪一行', () => {
  const ok = tree({ 'index.html': page('<link rel="stylesheet" href="a.css">', '<p>好</p><script src="scripts/a.js"></script>'), 'a.css': 'p{}', 'scripts/a.js': 'let a = 1;' });
  const passed = checkTree(ok);
  assert.ok(passed.problems.length === 0 && passed.html.includes('let a = 1;'));
  assert.match(checkTree(singlePage('')).problems[0], /没有写出/);
  assert.match(checkTree(tree({ ...ok.text, 'scripts/a.js': '\nlet a = ;' })).problems[0], /^scripts\/a\.js 有语法错误（.*第 2 行）$/);
  assert.match(checkTree(tree({ ...ok.text, 'scripts/a.js': 'fetch; const u = `</body>`;' })).problems.join(), /^$/);
  assert.match(checkTree(tree({ 'index.html': page('', '<p>短</p>') }), { html: passed.html.repeat(3), keepsFeatures: true }).problems[0], /短了很多/);
  assert.match(checkTree(tree({ 'index.html': page('', '<img src="https://a.com/x.png">') })).problems[0], /外部网址/);
});

const plan = { title: '工具', features: ['a'], dropped: [], voice: { needed: false, lines: [] } };
const withProject = (db: Store) => {
  db.createProject({ id: 'p', owner: 'o', title: '旧', currentVersion: 0, createdAt: 1, openedAt: 1 });
  return db;
};

test('保存：文件和合成结果一起存，一样没存上就都不算', () => {
  const db = withProject(new Store(':memory:'));
  const files = tree({ 'index.html': page('', '<script src="a.js"></script>'), 'a.js': 'let a' });
  const { html } = checkTree(files);
  db.tx(() => db.commitVersion({ projectId: 'p', html, tree: files, plan, source: 'create', at: 1 }, 0));
  assert.deepEqual(db.getVersion('p', 1)!.tree, files);
  // 图片编号不存在，整个版本都不能留下。
  assert.throws(() => db.tx(() => db.commitVersion({ projectId: 'p', html, tree: { ...files, images: { 'assets/a.jpg': ID } }, plan, source: 'edit', at: 2 }, 1)), /FOREIGN KEY/);
  assert.deepEqual([db.getVersion('p', 2), db.getProject('p')!.currentVersion], [null, 1]);
  db.tx(() => db.commitVersion({ projectId: 'p', html: '<html></html>', plan, source: 'edit', at: 3 }, 1));
  assert.deepEqual(db.getVersion('p', 2)!.tree, singlePage('<html></html>'), '没有文件记录的版本当成单页');
  db.close();
});

/** 按旧程序的建表语句造一个真的旧库，里面有一个做好的项目和一次没做完的任务。 */
function oldDatabase(level: 1 | 2): string {
  const dir = mkdtempSync(join(tmpdir(), 'shunshou-v4-'));
  const file = join(dir, 'app.db');
  const db = openDatabase(file, MIGRATIONS.slice(0, level));
  db.exec(`INSERT INTO projects VALUES ('p', 'o', '旧工具', 1, 1, 1);
    INSERT INTO messages (project_id, role, content, at) VALUES ('p', 'user', '做一个', 1);
    INSERT INTO versions VALUES ('p', 1, '<html>旧</html>', '${JSON.stringify(plan)}', 'create', 1);
    INSERT INTO app_data VALUES ('p', 3, 'w', 1, '{"n":"7"}', 1);
    INSERT INTO runs (id, project_id, owner, stage, touched_at, candidate, detail) VALUES ('r', 'p', 'o', 'trial', 1, '<html>候选</html>', '{"plan":null}');`);
  if (level === 2) db.exec(`INSERT INTO shares VALUES ('p', 1, '${ID}')`);
  db.close();
  return file;
}
const versionOf = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true });
  const level = db.prepare('PRAGMA user_version').get()!.user_version;
  db.close();
  return level;
};

test('升级到第 3 版：第一、二版的库都能直接升，旧项目能打开、能改、能恢复、能分享', () => {
  for (const level of [1, 2] as const) {
    const file = oldDatabase(level);
    const db = new Store(file);
    const old = db.getVersion('p', 1)!;
    assert.deepEqual([old.html, old.tree], ['<html>旧</html>', singlePage('<html>旧</html>')]);
    assert.deepEqual(db.getData('p'), { revision: 3, data: { n: '7' } });
    assert.equal(db.getRun('r')!.candidate, null, '旧格式的候选不认');
    db.interruptAll('重启');
    assert.equal(db.getRun('r')!.stage, 'interrupted');
    const files = tree({ 'index.html': '<html>新</html>', 'a.js': '' });
    assert.equal(db.tx(() => db.commitVersion({ projectId: 'p', html: '<html>新</html>', tree: files, plan, source: 'edit', at: 2 }, 1)), 2);
    if (level === 1) db.share('p', 1, ID);
    assert.deepEqual(db.sharedVersion(ID), { number: 1, html: old.html, files: old.tree });
    db.close();
    assert.deepEqual([versionOf(file), versionOf(`${file}.v${level}.bak`)], [3, level]);
    rmSync(join(file, '..'), { recursive: true });
  }
});

test('升级中途失败：原库不变；整套回退：换回备份后旧结构能打开，新程序再升一次也行', () => {
  const file = oldDatabase(2);
  assert.throws(() => openDatabase(file, [...MIGRATIONS.slice(0, 2), (db) => { MIGRATIONS[2](db); throw new Error('断电'); }]), /断电/);
  assert.equal(versionOf(file), 2);
  const once = new Store(file);
  once.tx(() => once.commitVersion({ projectId: 'p', html: '<html>新</html>', plan, source: 'edit', at: 2 }, 1));
  once.close();
  assert.throws(() => openDatabase(file, MIGRATIONS.slice(0, 2)), /比程序新/, '旧程序打不开新库');
  // 回退：停服务，删掉新库的三个文件，把备份改回原名。
  ['', '-wal', '-shm'].forEach((x) => rmSync(file + x, { force: true }));
  copyFileSync(`${file}.v2.bak`, file);
  const back = openDatabase(file, MIGRATIONS.slice(0, 2));
  assert.deepEqual({ ...back.prepare('SELECT current_version, title FROM projects').get() }, { current_version: 1, title: '旧工具' });
  assert.equal(back.prepare('SELECT count(*) AS n FROM shares').get()!.n, 1);
  back.close();
  const again = new Store(file);
  assert.equal(again.getVersion('p', 1)!.html, '<html>旧</html>');
  again.close();
  rmSync(join(file, '..'), { recursive: true });
});
