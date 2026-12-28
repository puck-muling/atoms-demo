import type { ModeId, ModelId } from './types.ts';

export const MODEL_LABEL: Record<ModelId, string> = {
  'minimax-m3': 'MiniMax M3',
  'minimax-m4': 'MiniMax M4',
  'deepseek-flash': 'DeepSeek Flash',
};

/** 界面按这个顺序从左到右显示。默认选哪个看 DEFAULT_MODE，和顺序无关。 */
export const MODES: { id: ModeId; label: string; model: ModelId; hint: string }[] = [
  { id: 'fast', label: '极速', model: 'deepseek-flash', hint: '' },
  { id: 'standard', label: '标准', model: 'minimax-m3', hint: '' },
  { id: 'deep', label: '深度思考', model: 'minimax-m4', hint: '会先思考，大约需要 5 分钟' },
];

export const DEFAULT_MODE: ModeId = 'standard';

export const isMode = (v: unknown): v is ModeId => MODES.some((m) => m.id === v);
export const modeOf = (id: ModeId) => MODES.find((m) => m.id === id)!;

/** 一步失败后换谁，只换一次。 */
export const FALLBACK: Record<ModelId, ModelId> = {
  'minimax-m3': 'deepseek-flash',
  'minimax-m4': 'deepseek-flash',
  'deepseek-flash': 'minimax-m3',
};
