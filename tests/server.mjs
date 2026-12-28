// 启动假模型和被测服务。APP_SERVER 指向打包后的 server.js 时，测的就是镜像里实际运行的那份。
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const KEY = 'test-key-7f3a';

export function startMock(port, env = {}) {
  const calls = [];
  const mock = spawn('node', ['tests/mock-models.mjs'], { env: { ...process.env, MOCK_PORT: port, ...env } });
  mock.stdout.on('data', (d) => String(d).trim().split('\n').forEach((l) => calls.push(JSON.parse(l))));
  return { calls, url: `http://127.0.0.1:${port}`, stop: () => mock.kill() };
}

export const tempData = () => mkdtempSync(join(process.env.PROFILE_ROOT || tmpdir(), 'shunshou-data-'));

export async function startApp(port, mockUrl, env = {}) {
  const [cmd, args] = process.env.APP_SERVER
    ? ['node', [process.env.APP_SERVER]]
    : ['node', ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', port]];
  const app = spawn(cmd, args, {
    env: {
      ...process.env, NEXT_TELEMETRY_DISABLED: '1', HOSTNAME: '127.0.0.1', PORT: port,
      MINIMAX_BASE_URL: mockUrl, DEEPSEEK_BASE_URL: mockUrl, MINIMAX_API_KEY: KEY, DEEPSEEK_API_KEY: KEY, ...env,
    },
  });
  const output = [];
  app.stdout.on('data', (d) => output.push(String(d)));
  app.stderr.on('data', (d) => { output.push(String(d)); process.stderr.write(d); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok, () => false)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const stop = () => new Promise((done) => { app.once('exit', done); app.kill(); setTimeout(() => app.kill('SIGKILL'), 2000).unref(); });
  return { base, output, stop };
}
