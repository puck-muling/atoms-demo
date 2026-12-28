/** 启动时检查一遍，缺什么在日志里说清楚。只说有没有，不写出内容。数据库要升级也在这里做完。 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const { quota } = await import('./server/quota');
  const { store } = await import('./server/store');
  const { apiKey } = await import('./server/secrets');
  quota();
  store();
  for (const provider of ['minimax', 'deepseek'] as const) {
    console.log(`[启动] ${provider} 密钥：${apiKey(provider) ? '已配置' : '没有配置，相关模型用不了'}`);
  }
}
