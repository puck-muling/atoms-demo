// 第四版界面用到的纯函数：文件夹树、改动标记、该看哪个文件。
import assert from 'node:assert/strict';
import test from 'node:test';
import { fileToShow, folders, marksOf } from '../src/components/work-files.ts';
import { staleNote } from '../src/components/workspace-view.ts';
import { isStep } from '../src/lib/steps.ts';
import type { Step } from '../src/lib/types.ts';

const step = (o: Partial<Step>): Step => ({
  id: 1, kind: 'write', state: 'done', target: 'a.js', note: '', added: 0, removed: 0, created: false, image: null, sources: [], started: 1, ms: 1, ...o,
});

test('文件夹树：入口在最前，再按样式、脚本、图片排，散文件在最后', () => {
  const flat = (nodes: ReturnType<typeof folders>): unknown[] => nodes.map((n) => (n.children ? [n.name, flat(n.children)] : n.path));
  assert.deepEqual(flat(folders(['z.js', 'scripts/lib/b.js', 'scripts/a.js', 'assets/p.jpg', 'styles/main.css', 'index.html'])),
    ['index.html', ['styles', ['styles/main.css']], ['scripts', [['lib', ['scripts/lib/b.js']], 'scripts/a.js']], ['assets', ['assets/p.jpg']], 'z.js']);
});

test('改动标记：只认真的做成的步骤；新建后又改还是新的', () => {
  assert.deepEqual(marksOf([
    step({ created: true }), step({ kind: 'edit' }), step({ kind: 'edit', target: 'b.js' }), step({ target: 'c.js', state: 'failed' }),
    step({ kind: 'read', target: 'd.js' }), step({ kind: 'image', target: 'assets/p.jpg' }), step({ target: 'e.js', state: 'active' }),
  ]), { 'a.js': '新', 'b.js': '改过', 'assets/p.jpg': '新', 'e.js': '在写' });
});

test('该看哪个文件：点过的优先，再是正在写的、最后动过的、入口', () => {
  const tree = { text: { 'index.html': '', 'a.js': '', 'b.css': '' }, images: { 'assets/p.jpg': 'x' } };
  assert.equal(fileToShow(tree, [], null), 'index.html');
  assert.equal(fileToShow(tree, [step({}), step({ target: 'b.css', state: 'active' })], null), 'b.css');
  assert.equal(fileToShow(tree, [step({ target: 'b.css' }), step({})], null), 'a.js');
  assert.equal(fileToShow(tree, [step({ target: '没有.js' })], null), 'index.html');
  assert.equal(fileToShow(tree, [step({})], 'assets/p.jpg'), 'assets/p.jpg');
  assert.equal(fileToShow(tree, [step({})], '删掉了.js'), 'a.js');
  assert.equal(fileToShow({ text: {}, images: { 'assets/p.jpg': 'x' } }, [], null), 'assets/p.jpg');
});

test('预览提示：只有正在做新版或画图、又有旧版可看时才说', () => {
  assert.match(staleNote('build', true, 1) ?? '', /正在做新版.*还是版本 1/);
  assert.match(staleNote('image', true, 3) ?? '', /正在画图.*还是版本 3/);
  for (const kind of ['answer', 'ask', null, undefined] as const) assert.equal(staleNote(kind, true, 1), null);
  assert.equal(staleNote('build', false, 1), null, '不忙');
  assert.equal(staleNote('build', true, 0), null, '还没有旧版');
});

test('步骤从数据库和网络进来都要校验', () => {
  assert.ok(isStep(step({})));
  for (const bad of [null, {}, { ...step({}), kind: '乱写' }, { ...step({}), state: 1 }, { ...step({}), sources: [{ title: 1 }] }, { ...step({}), image: 3 }]) assert.equal(isStep(bad), false);
});
