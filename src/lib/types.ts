import type { Tree } from './files.ts';

export const MODE_IDS = ['fast', 'deep'] as const;
export type ModeId = (typeof MODE_IDS)[number];
/** minimax-m3 只出现在第五版以前的记录里，现在不再调用。 */
export const MODEL_IDS = ['minimax-m3', 'minimax-m4', 'deepseek-flash'] as const;
export type ModelId = (typeof MODEL_IDS)[number];
export type LiveModelId = Exclude<ModelId, 'minimax-m3'>;

/** 要做的东西。跟着版本一起保存，相当于长期记忆。 */
export type Plan = {
  title: string;
  features: string[];
  dropped: string[];
  voice: { needed: boolean; lines: string[] };
};

/** 规划这一步的结论：直接回答、反问一句，还是动手做。 */
export type Verdict =
  | { kind: 'answer'; reply: string; suggestions: string[] }
  | { kind: 'ask'; reply: string; suggestions: string[] }
  | { kind: 'build'; reply: string; request: string; plan: Plan }
  /** 只要图片，不做网页。 */
  | { kind: 'image'; reply: string; request: string; plan: Plan; images: Picture[] };
export type Picture = { prompt: string; path: string; ratio: Ratio };
export const RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16'] as const;
export type Ratio = (typeof RATIOS)[number];
export type Kind = Verdict['kind'];

/** replied：回答完或问完了，没有写代码。后续接入配音和自动修复时，在 planned 之后加 voicing，在 trial 之后加 repairing。 */
export const RUN_STAGES = [
  'queued',
  'planning',
  'planned',
  'coding',
  'trial',
  'repairing',
  'done',
  'replied',
  'failed',
  'interrupted',
] as const;
export type RunStage = (typeof RUN_STAGES)[number];

export const STEP_IDS = ['plan', 'code', 'check', 'repair', 'trial'] as const;
export type StepId = (typeof STEP_IDS)[number];

/** 某一步实际用了哪个模型；换过备用模型时写明原因。 */
export type ModelUse = {
  model: ModelId;
  fallback: { from: ModelId; reason: string } | null;
};

export type Usage = { model: ModelId; step: StepId; input: number; output: number };

/** 一次任务里真的做过的每一个动作。刷新、断线后从数据库恢复。 */
export const STEP_KINDS = ['plan', 'list', 'read', 'write', 'edit', 'image', 'search', 'check', 'trial', 'summary', 'other'] as const;
export type StepKind = (typeof STEP_KINDS)[number];
export const STEP_STATES = ['active', 'done', 'failed'] as const;
export type StepState = (typeof STEP_STATES)[number];
export type Source = { title: string; url: string; date: string };
export type Step = {
  id: number;
  kind: StepKind;
  state: StepState;
  /** 文件路径或搜索词。 */
  target: string;
  /** 给用户看的补充说明，失败时写原因。 */
  note: string;
  added: number;
  removed: number;
  /** 新建的文件为 true，改过的为 false。 */
  created: boolean;
  image: string | null;
  sources: Source[];
  started: number;
  ms: number | null;
};

export type RunView = {
  id: string;
  prompt: string;
  mode: ModeId;
  stage: RunStage;
  /** 规划做完才知道。 */
  kind: Kind | null;
  /** 给用户的话：回答、反问的问题，或者边做边解释的那几句。 */
  reply: string;
  /** 回答后的建议，或反问的选项。点了只填进输入框。 */
  suggestions: string[];
  /** 开始时基于哪个版本；0 表示首次生成。 */
  baseVersion: number;
  retryOf: string | null;
  request?: string;
  repaired?: boolean;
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
  steps: Step[];
};

/** 今天还剩多少：能发几条消息，能做几次，极速模式还能不能用。null 表示不限。 */
export type Allowance = { messages: number | null; builds: number | null; fast: boolean };

export type AppData = Record<string, string>;
/** 小工具存在服务器上的数据。revision 每改一次加一，用来发现别的标签页改过。 */
export type SavedData = { data: AppData; revision: number };

export type ProjectView = {
  id: string;
  title: string;
  currentVersion: number;
  /** 合成好的网页。只有图片的版本是空的，还没有版本是 null。 */
  html: string | null;
  files: Tree | null;
  saved: SavedData;
  runs: RunView[];
};
export type ProjectSummary = { id: string; title: string; currentVersion: number; openedAt: number };

/** 规划和写代码两个接口共用的逐行事件。 */
export type StreamEvent =
  | { t: 'run'; run: RunView }
  | { t: 'model'; step: StepId; use: ModelUse }
  | { t: 'thinking' }
  | { t: 'delta'; text: string }
  | { t: 'step'; step: Step }
  /** 正在写的文件，一段一段来。at 是这一段从第几个字开始，0 表示从头写。 */
  | { t: 'file'; step: number; path: string; at: number; text: string }
  | { t: 'candidate'; candidate: CandidateView };

/** 交给页面试运行的一份成品。 */
export type CandidateMark = { id: string; round: number; fingerprint: string };
export type CandidateView = CandidateMark & { html: string; files: Tree };

/** 试运行没通过的几种情况。日志里只记这个，不记报错原文。 */
export const TRIAL_FAILURES = ['runtime', 'blank', 'dead-buttons', 'stuck'] as const;
export type TrialFailure = (typeof TRIAL_FAILURES)[number];
export type TrialResult = { ok: true } | { ok: false; kind: TrialFailure; error: string };
