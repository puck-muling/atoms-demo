import type { RunStage } from '../lib/types.ts';

export type OutputTab = 'preview' | 'code';
export type WorkspaceTab = 'chat' | OutputTab;

/** 正在做新版时，旧版只留在预览里。只有本轮真的写出代码（wrote）才自动切到代码。 */
export function workspaceView(stage: RunStage | undefined, wrote: boolean, choice: OutputTab | null, chatVisible: boolean) {
  const building = stage === 'planned' || stage === 'coding' || stage === 'repairing' || stage === 'trial';
  const tab = choice ?? (building && wrote ? 'code' : 'preview');
  const selected: WorkspaceTab = chatVisible ? 'chat' : tab;
  return { tab, selected };
}
