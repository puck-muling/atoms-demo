import type { RunStage } from '../lib/types.ts';

export type OutputTab = 'preview' | 'code';
export type WorkspaceTab = 'chat' | OutputTab;

/** 正在做新版时，旧版只留在预览里。只有本轮真的写出代码才能自动切换。 */
export function workspaceView(
  stage: RunStage | undefined, source: string, saved: string | null,
  choice: OutputTab | null, chatVisible: boolean,
) {
  const building = stage === 'planned' || stage === 'coding' || stage === 'repairing' || stage === 'trial';
  const code = building ? source : saved ?? '';
  const tab = choice ?? (building && code ? 'code' : 'preview');
  const selected: WorkspaceTab = chatVisible ? 'chat' : tab;
  return { tab, selected, code };
}
