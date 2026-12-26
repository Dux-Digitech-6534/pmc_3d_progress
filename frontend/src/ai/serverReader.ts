// Frappe mode: the drawing is read by the server (pmc_3d_progress/ai.py) with the key from
// PMC Settings. The reading runs as a background job; the page polls until it is done.

import { call } from '../data/frappeApi';
import type { DrawingReadResult } from './drawingReader';
import { DrawingReadingSchema, withReadingDefaults } from './drawingSchema';

const POLL_MS = 3000;
const GIVE_UP_MS = 16 * 60 * 1000;

interface ReadingState {
  status: 'queued' | 'running' | 'done' | 'error' | 'cancelled';
  /** With 'error': the free requests of this AI are used up for today. */
  limit?: boolean;
  reading?: unknown;
  error?: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  seconds?: number;
}

/** The free requests of this AI are used up for today; the message says when it opens again. */
export class AiLimitError extends Error {}
/** Not sent to the AI, because another one of the same start is out of requests. */
export class AiStoppedError extends Error {}

/** Readings that are no longer wanted: those in the queue are not sent to the AI, a running one is ended. */
export const cancelReadings = (readingIds: string[]) => call<null>('ai.cancel_readings', { reading_ids: readingIds });

const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('Cancelled.'));
    });
  });

/** Queue a reading; it goes on in the background on the server even when the page is closed. model: one of ai.sketch_models; group: the same for readings started together (one AI out of requests stops them all). */
export async function startReading(drawingIds: string[], hint?: string, model?: string, group?: string): Promise<string> {
  if (!drawingIds.length) throw new Error('Upload at least one drawing first.');
  const { readingId } = await call<{ readingId: string }>('ai.start_reading', { drawing_ids: drawingIds, hint: hint?.trim() || null, ...(model ? { model } : {}), ...(group ? { group } : {}) });
  return readingId;
}

/** Wait for a queued reading; onRunning = its turn has come (the server reads one at a time). A few lost requests in a row (phone asleep, weak network) do not end the wait. */
export async function waitForReading(readingId: string, signal?: AbortSignal, started = Date.now(), onRunning?: () => void): Promise<DrawingReadResult> {
  let lost = 0;
  while (Date.now() - started < GIVE_UP_MS) {
    await wait(POLL_MS, signal);
    let state: ReadingState;
    try {
      state = await call<ReadingState>('ai.get_reading', { reading_id: readingId }, 'GET');
      lost = 0;
    } catch (e) {
      if (++lost >= 5) throw e;
      continue;
    }
    if (state.status === 'running') onRunning?.();
    if (state.status === 'cancelled') throw new AiStoppedError('This reading was stopped.');
    if (state.status === 'error' && state.limit) throw new AiLimitError(state.error ?? 'The free limit of this AI is used up for today.');
    if (state.status === 'error') throw new Error(state.error ?? 'The drawing was not read.');
    if (state.status === 'done') {
      const parsed = DrawingReadingSchema.safeParse(withReadingDefaults(state.reading));
      if (!parsed.success) throw new Error('The AI answer could not be read as model data. Try again.');
      return { reading: parsed.data, model: state.model ?? '', inputTokens: state.inputTokens ?? 0, outputTokens: state.outputTokens ?? 0, seconds: state.seconds };
    }
  }
  throw new Error('The AI reading is taking too long. Check that the server background workers are running, then try again.');
}

export async function readDrawingsOnServer(drawingIds: string[], signal?: AbortSignal, hint?: string): Promise<DrawingReadResult> {
  return waitForReading(await startReading(drawingIds, hint), signal);
}

export interface SketchModel {
  id: string;
  label: string;
  note: string;
  /** Its API key is in PMC Settings. */
  available: boolean;
  /** Its free requests of the day are used up: until when (seconds from now). */
  limit?: { message: string; seconds: number } | null;
}
export const listSketchModels = () => call<SketchModel[]>('ai.sketch_models', {}, 'GET');
