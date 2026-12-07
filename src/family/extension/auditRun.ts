import { namesInBrief } from '../text';
import type { AuditResult } from './auditResults';
import { auditKey } from './auditResults';
import { ConcurrencyLimiter, isAbortError } from './concurrency';
import { OSV_BATCH_SIZE } from './osvClient';
import type { OsvAnswer, OsvQuery } from './osvClient';
import type { Advisory, Assessment } from './osvRecords';
import { toErrorMessage } from './sourcePlace';

/** Everything a round of advisory checks reads and writes, so it can run without VS Code. */
export interface AuditRun {
  readonly advisory: (id: string, signal: AbortSignal) => Promise<Advisory>;
  readonly audits: Map<string, AuditResult>;
  /** False once a newer refresh has superseded this one, after which nothing is recorded. */
  readonly isCurrent: () => boolean;
  readonly onProgress: () => void;
  readonly query: (queries: readonly OsvQuery[], signal: AbortSignal) => Promise<OsvAnswer[]>;
  readonly signal: AbortSignal;
}

/** An ecosystem's check of records against a version (`createOsvRecordReader(…).assess`). */
export type Assess = (advisories: readonly Advisory[], name: string, version: string) => Assessment;

/**
 * Asks OSV about each package and version, a batch at a time, then reads each record it named once
 * and checks it against the version it was named for. A batch that fails, and a record that cannot
 * be read, leave only the packages they were about unchecked, with the reason; nothing is ever
 * recorded as clear because a request went wrong. Rejects with an abort error when the signal
 * aborts. `parallelBatches` is how many batches are asked at once; without it, all of them are.
 */
export async function auditInBatches(
  run: AuditRun,
  queries: readonly OsvQuery[],
  assess: Assess,
  parallelBatches?: number,
): Promise<void> {
  const batches = Array.from({ length: Math.ceil(queries.length / OSV_BATCH_SIZE) }, (_, index) =>
    queries.slice(index * OSV_BATCH_SIZE, (index + 1) * OSV_BATCH_SIZE),
  );
  const limiter =
    parallelBatches === undefined ? undefined : new ConcurrencyLimiter(parallelBatches);

  await Promise.all(
    batches.map((batch) =>
      limiter ? limiter.run(() => auditBatch(run, batch, assess)) : auditBatch(run, batch, assess),
    ),
  );
  run.signal.throwIfAborted();
}

async function auditBatch(
  run: AuditRun,
  batch: readonly OsvQuery[],
  assess: Assess,
): Promise<void> {
  const record = (query: OsvQuery, result: AuditResult): void => {
    if (run.isCurrent()) {
      run.audits.set(auditKey(query.name, query.version), result);
    }
  };

  try {
    const answers = await run.query(batch, run.signal);
    const ids = [...new Set(answers.flatMap((answer) => ('ids' in answer ? answer.ids : [])))];
    const records = new Map<string, Advisory | string>();

    await Promise.all(
      ids.map(async (id) => {
        try {
          records.set(id, await run.advisory(id, run.signal));
        } catch (error) {
          if (isAbortError(error)) {
            throw error;
          }

          records.set(id, toErrorMessage(error));
        }
      }),
    );

    batch.forEach((query, index) => {
      const answer = answers[index];

      if (!answer || 'incomplete' in answer) {
        record(query, { status: 'incomplete' });
        return;
      }

      const unreadable = answer.ids.flatMap((id) => {
        const found = records.get(id);
        return typeof found === 'string' ? [`${id} (${found})`] : [];
      });

      if (unreadable.length > 0) {
        record(query, { message: `Could not read ${namesInBrief(unreadable)}.`, status: 'failed' });
        return;
      }

      const advisories = answer.ids.flatMap((id) => {
        const found = records.get(id);
        return found !== undefined && typeof found !== 'string' ? [found] : [];
      });
      const { affecting, unreadable: unclear } = assess(advisories, query.name, query.version);

      record(query, { findings: affecting, status: 'checked', unreadable: unclear });
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw error;
    }

    for (const query of batch) {
      record(query, { message: toErrorMessage(error), status: 'failed' });
    }
  }

  if (run.isCurrent()) {
    run.onProgress();
  }
}
