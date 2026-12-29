import { STEP_KINDS, STEP_STATES, type Source, type Step } from './types.ts';

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isSource = (v: unknown): v is Source =>
  isRecord(v) && typeof v.title === 'string' && typeof v.url === 'string' && typeof v.date === 'string';

export function isStep(v: unknown): v is Step {
  return isRecord(v)
    && typeof v.id === 'number' && typeof v.started === 'number' && (v.ms === null || typeof v.ms === 'number')
    && typeof v.kind === 'string' && (STEP_KINDS as readonly string[]).includes(v.kind)
    && typeof v.state === 'string' && (STEP_STATES as readonly string[]).includes(v.state)
    && typeof v.target === 'string' && typeof v.note === 'string'
    && typeof v.added === 'number' && typeof v.removed === 'number' && typeof v.created === 'boolean'
    && (v.image === null || typeof v.image === 'string') && Array.isArray(v.sources) && v.sources.every(isSource);
}
