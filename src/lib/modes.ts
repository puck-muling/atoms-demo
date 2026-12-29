import type { LiveModelId, ModeId, ModelId } from './types.ts';

export const MODEL_LABEL: Record<ModelId, string> = {
  'minimax-m3': 'MiniMax M3',
  'minimax-m4': 'MiniMax M4',
  'deepseek-flash': 'DeepSeek Flash',
};

/** 界面按这个顺序从左到右显示。默认选哪个看 DEFAULT_MODE，和顺序无关。time 是做一个小工具大约多久，按实测写。 */
export const MODES: { id: ModeId; label: string; model: LiveModelId; time: string }[] = [
  { id: 'fast', label: '极速', model: 'deepseek-flash', time: '30 到 60 秒' },
  { id: 'deep', label: '深度思考', model: 'minimax-m4', time: '2 到 5 分钟' },
];

export const DEFAULT_MODE: ModeId = 'fast';

export const isMode = (v: unknown): v is ModeId => MODES.some((m) => m.id === v);
export const modeOf = (id: ModeId) => MODES.find((m) => m.id === id)!;

/** 一步失败后换谁，只换一次。 */
export const FALLBACK: Record<LiveModelId, LiveModelId> = {
  'minimax-m4': 'deepseek-flash',
  'deepseek-flash': 'minimax-m4',
};
