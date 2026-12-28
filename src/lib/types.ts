export type ModeId = 'standard' | 'deep' | 'fast';
export type ModelId = 'minimax-m3' | 'minimax-m4' | 'deepseek-flash';

/** 规划步骤的结果。跟着版本一起保存，相当于长期记忆。 */
export type Plan = {
  title: string;
  features: string[];
  dropped: string[];
  voice: { needed: boolean; lines: string[] };
  unsupported: string | null;
};

/** 后续接入配音和自动修复时，在 planned 之后加 voicing，在 trial 之后加 repairing。 */
export type RunStage =
  | 'queued'
  | 'planning'
  | 'planned'
  | 'coding'
  | 'trial'
  | 'done'
  | 'failed'
  | 'interrupted';

export type StepId = 'plan' | 'code' | 'check' | 'trial';

/** 某一步实际用了哪个模型；换过备用模型时写明原因。 */
export type ModelUse = {
  model: ModelId;
  fallback: { from: ModelId; reason: string } | null;
};

export type Usage = { model: ModelId; step: StepId; input: number; output: number };

export type RunView = {
  id: string;
  prompt: string;
  mode: ModeId;
  stage: RunStage;
  /** 开始时基于哪个版本；0 表示首次生成。 */
  baseVersion: number;
  retryOf: string | null;
  plan: Plan | null;
  note: string;
  models: Partial<Record<StepId, ModelUse>>;
  timings: Partial<Record<StepId, number>>;
  usage: Usage[];
  failedStep: StepId | null;
  error: string | null;
  resultVersion: number | null;
  /** 还能免费重试几次。 */
  retriesLeft: number;
};

/** 今天还剩多少。left 是剩余任务数，fast 表示极速模式还能不能用。 */
export type Allowance = { left: number; fast: boolean };

export type ProjectView = {
  id: string;
  title: string;
  currentVersion: number;
  html: string | null;
  runs: RunView[];
};

/** 规划和写代码两个接口共用的逐行事件。 */
export type StreamEvent =
  | { t: 'run'; run: RunView }
  | { t: 'model'; step: StepId; use: ModelUse }
  | { t: 'thinking' }
  | { t: 'delta'; text: string }
  | { t: 'html'; html: string };

export type TrialResult = { ok: true } | { ok: false; error: string };
