import 'server-only';
import type { Plan, RunStage, RunView } from '../lib/types.ts';
import { isActive } from './runs.ts';

/** 字段对应以后的数据表。换成 SQLite 时只重写这个文件里的 MemoryStore。 */
export type Project = {
  id: string;
  /** 匿名访客编号。只有本人能读写这个项目。 */
  visitorId: string;
  title: string;
  currentVersion: number;
  createdAt: number;
};
export type Message = { projectId: string; role: 'user' | 'assistant'; content: string; at: number };
export type Version = {
  projectId: string;
  number: number;
  html: string;
  plan: Plan;
  source: 'create' | 'edit' | 'repair' | 'restore';
  at: number;
};
export type Run = RunView & {
  projectId: string;
  visitorId: string;
  /** 这次任务已经占用过 DeepSeek 当天的名额，不再重复扣。 */
  usedDeepseek: boolean;
  /** 通过格式检查、等试运行结果的网页。没通过试运行就不会变成版本。 */
  candidate: string | null;
  stageAt: number;
  touchedAt: number;
};

export interface Store {
  createProject(p: Project): Promise<void>;
  getProject(id: string): Promise<Project | null>;
  addMessage(m: Message): Promise<void>;
  recentUserMessages(projectId: string, limit: number): Promise<string[]>;
  getVersion(projectId: string, number: number): Promise<Version | null>;
  /** 只有当前版本仍是 base 时才写入，返回新版本号；否则返回 null。 */
  commitVersion(v: Omit<Version, 'number'>, base: number): Promise<number | null>;
  /** 名额够才登记。查和写必须一次做完，中间不能让别的请求插进来。 */
  admitRun(run: Run, caps: { visitor: number; site: number }): Promise<'ok' | 'visitor' | 'site'>;
  getRun(id: string): Promise<Run | null>;
  listRuns(projectId: string): Promise<Run[]>;
  updateRun(id: string, patch: Partial<Run>): Promise<Run>;
  /** 只有处在 from 阶段才能推进，保证同一编号重复提交只执行一次。 */
  claimRun(id: string, from: RunStage, to: RunStage): Promise<Run | null>;
}

class MemoryStore implements Store {
  private projects = new Map<string, Project>();
  private messages: Message[] = [];
  private versions = new Map<string, Version>();
  private runs = new Map<string, Run>();

  async createProject(p: Project) {
    this.projects.set(p.id, p);
  }
  async getProject(id: string) {
    const project = this.projects.get(id);
    return project ? { ...project } : null;
  }
  async addMessage(m: Message) {
    this.messages.push(m);
  }
  async recentUserMessages(projectId: string, limit: number) {
    return this.messages
      .filter((m) => m.projectId === projectId && m.role === 'user')
      .slice(-limit)
      .map((m) => m.content);
  }
  async getVersion(projectId: string, number: number) {
    return this.versions.get(`${projectId}:${number}`) ?? null;
  }
  async commitVersion(v: Omit<Version, 'number'>, base: number) {
    const project = this.projects.get(v.projectId);
    if (!project || project.currentVersion !== base) return null;
    const number = base + 1;
    this.versions.set(`${v.projectId}:${number}`, { ...v, number });
    project.currentVersion = number;
    project.title = v.plan.title;
    return number;
  }
  async admitRun(run: Run, caps: { visitor: number; site: number }) {
    const active = [...this.runs.values()].filter(isActive);
    if (active.filter((r) => r.visitorId === run.visitorId).length >= caps.visitor) return 'visitor' as const;
    if (active.length >= caps.site) return 'site' as const;
    this.runs.set(run.id, { ...run });
    return 'ok' as const;
  }
  // 一律返回副本，调用方不能靠改对象来存数据，换成数据库后行为一致。
  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? { ...run } : null;
  }
  async listRuns(projectId: string) {
    return [...this.runs.values()].filter((r) => r.projectId === projectId).map((r) => ({ ...r }));
  }
  async updateRun(id: string, patch: Partial<Run>) {
    const run = this.runs.get(id);
    if (!run) throw new Error('run not found');
    Object.assign(run, patch, { touchedAt: Date.now() });
    return { ...run };
  }
  async claimRun(id: string, from: RunStage, to: RunStage) {
    const run = this.runs.get(id);
    if (!run || run.stage !== from) return null;
    return this.updateRun(id, { stage: to, stageAt: Date.now() });
  }
}

// 各接口会被分开打包，挂在 globalThis 上才是同一份。
const holder = globalThis as unknown as { __store?: Store };
export const store: Store = (holder.__store ??= new MemoryStore());
