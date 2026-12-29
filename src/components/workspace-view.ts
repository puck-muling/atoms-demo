import type { RunStage, RunView } from '../lib/types.ts';

export type OutputTab = 'preview' | 'code';
export type WorkspaceTab = 'chat' | OutputTab;

/** 正在做新版时，旧版只留在预览里。只有本轮真的写出代码（wrote）才自动切到代码。 */
export function workspaceView(stage: RunStage | undefined, wrote: boolean, choice: OutputTab | null, chatVisible: boolean) {
  const building = stage === 'planned' || stage === 'coding' || stage === 'repairing' || stage === 'trial';
  const tab = choice ?? (building && wrote ? 'code' : 'preview');
  const selected: WorkspaceTab = chatVisible ? 'chat' : tab;
  return { tab, selected };
}

/** 新版做好前，预览里留着旧内容，要写明，免得让人以为没反应。回答和追问不换预览，不用提示。 */
export function staleNote(kind: RunView['kind'] | undefined, busy: boolean, version: number): string | null {
  if (!busy || !version) return null;
  if (kind === 'build') return `正在做新版，做好会自动换上。现在看到的还是版本 ${version}。`;
  if (kind === 'image') return `正在画图，画好会在这里打开。现在看到的还是版本 ${version}。`;
  return null;
}
