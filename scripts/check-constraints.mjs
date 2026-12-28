import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 现存未收窄的历史基线，只允许减少、禁止新增。 */
const ANY_BASELINE = new Map([
  ['src/server/models.ts', 3],
  ['src/lib/sandbox.ts', 1],
]);

const BROWSER_FLAGS = [
  '--headless=new',
  '--user-data-dir=',
  '--disable-features=OptimizationGuideModelDownloading,OptimizationHints',
  '--disable-component-update',
];

/**
 * @param {string} dir
 * @param {string[]} exts
 * @returns {string[]}
 */
function collectFiles(dir, exts) {
  if (!existsSync(dir)) return [];
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectFiles(full, exts));
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out.sort();
}

/** @param {string} line */
const stripLineComment = (line) => line.replace(/\/\/.*$/, '');

/**
 * 核查项目内的工程约束，返回违规说明数组；空数组表示全部通过。
 * 故意支持传入 root，便于在单元测试里用临时目录验证拦截能力。
 * @param {string} root
 * @returns {string[]}
 */
export function checkConstraints(root) {
  /** @type {string[]} */
  const errors = [];
  const srcFiles = collectFiles(join(root, 'src'), ['.ts', '.tsx']);

  for (const file of srcFiles) {
    const rel = relative(root, file).replace(/\\/g, '/');
    const lines = readFileSync(file, 'utf8').split(/\r?\n/);

    /** @type {number[]} */
    const anyLines = [];
    lines.forEach((line, idx) => {
      const code = stripLineComment(line);
      if (/:\s*any\b|\bas\s+any\b/.test(code)) anyLines.push(idx + 1);
      if (/JSON\.parse\([^)]*\)\s*as\b/.test(code)) {
        errors.push(`${rel}:${idx + 1} 禁止新增裸 JSON.parse(...) as 断言；请改用边界解析函数（参考 src/lib/client.ts 的 parseStreamEvent）。`);
      }
    });

    const allowed = ANY_BASELINE.get(rel) ?? 0;
    if (anyLines.length > allowed) {
      const extra = anyLines.slice(allowed).join(', ');
      errors.push(`${rel}:${extra} 出现超出基线（允许 ${allowed} 处，实际 ${anyLines.length} 处）的 any；请改用 unknown + 类型守卫（参考 src/lib/trial.ts 的 parseTrialInput）。`);
    }
  }

  const browserFile = join(root, 'tests/browser.mjs');
  if (!existsSync(browserFile)) {
    errors.push('缺少 tests/browser.mjs，无法确认无头浏览器隔离配置。');
  } else {
    const browserSource = readFileSync(browserFile, 'utf8');
    for (const flag of BROWSER_FLAGS) {
      if (!browserSource.includes(flag)) {
        errors.push(`tests/browser.mjs 缺少必需的无头隔离参数：${flag}`);
      }
    }
  }

  for (const dirName of ['src', 'tests']) {
    for (const file of collectFiles(join(root, dirName), ['.ts', '.tsx', '.js', '.mjs'])) {
      const rel = relative(root, file).replace(/\\/g, '/');
      const lines = readFileSync(file, 'utf8').split(/\r?\n/);
      lines.forEach((line, idx) => {
        if (/flow_chrome|:9333\b/.test(line)) {
          errors.push(`${rel}:${idx + 1} 禁止在项目源码或测试脚本中连接 9333 / flow_chrome，请使用临时无头浏览器。`);
        }
      });
    }
  }

  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = process.argv[2] || process.cwd();
  const issues = checkConstraints(root);
  if (issues.length) {
    console.error('静态约束检查未通过：');
    for (const issue of issues) console.error(`- ${issue}`);
    process.exit(1);
  }
  console.log('静态约束检查通过。');
}
