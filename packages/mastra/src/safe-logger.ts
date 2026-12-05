import { randomUUID } from 'node:crypto';
import { MastraLogger } from '@mastra/core/logger';

/** Logs are operational receipts. Provider text, SQL, arguments and error objects are never logs. */
export interface MastraSafeLogRecord {
  readonly schema: 'vict.mastra-log@1';
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly code: 'VICT_MASTRA_DIAGNOSTIC' | 'VICT_MASTRA_FAILURE';
  readonly correlationId: string;
  readonly timestamp: number;
}

export type MastraSafeLogSink = (record: MastraSafeLogRecord) => void;

/**
 * Deliberately does not inspect untrusted messages/arguments/errors (including
 * getters and proxies). Every upstream log call emits a bounded receipt with
 * its severity preserved. Failures are visible without putting payloads into
 * a host's stdout/stderr or observability exporter.
 */
export class MastraSanitizedLogger extends MastraLogger {
  readonly #sink: MastraSafeLogSink;

  constructor(
    sink: MastraSafeLogSink = (record) => {
      const line = JSON.stringify(record);
      if (record.level === 'error') console.error(line);
      else if (record.level === 'warn') console.warn(line);
      else console.info(line);
    },
  ) {
    super({ name: 'vict-mastra', level: 'debug' });
    this.#sink = sink;
  }

  #emit(level: MastraSafeLogRecord['level']): void {
    const record: MastraSafeLogRecord = Object.freeze({
      schema: 'vict.mastra-log@1',
      level,
      code: level === 'error' ? 'VICT_MASTRA_FAILURE' : 'VICT_MASTRA_DIAGNOSTIC',
      correlationId: randomUUID(),
      timestamp: Date.now(),
    });
    try {
      this.#sink(record);
    } catch {
      throw new Error('VICT_MASTRA_LOG_SINK_FAILED');
    }
  }

  override debug(_message: string, ..._args: unknown[]): void {
    this.#emit('debug');
  }
  override info(_message: string, ..._args: unknown[]): void {
    this.#emit('info');
  }
  override warn(_message: string, ..._args: unknown[]): void {
    this.#emit('warn');
  }
  override error(_message: string, ..._args: unknown[]): void {
    this.#emit('error');
  }
  override trackException(_error: Error, _metadata?: Record<string, unknown>): void {
    this.#emit('error');
  }
}
