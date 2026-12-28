import 'server-only';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export type Provider = 'deepseek' | 'minimax';

const ENV = { deepseek: 'DEEPSEEK_API_KEY', minimax: 'MINIMAX_API_KEY' } as const;
const FIELD = { deepseek: 'deepseek', minimax: 'MINIMAX_API_KEY' } as const;

/** 只从环境变量取。本机开发打开 LOCAL_SECRETS 后，才会去读用户自己的密钥文件。取不到返回 null。 */
export function apiKey(provider: Provider): string | null {
  const fromEnv = process.env[ENV[provider]];
  if (fromEnv) return fromEnv;
  if (process.env.LOCAL_SECRETS !== '1') return null;
  try {
    const file = process.env.SECRET_FILE || join(homedir(), '.secret.json');
    const value = JSON.parse(readFileSync(/* turbopackIgnore: true */ file, 'utf8'))[FIELD[provider]];
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}
