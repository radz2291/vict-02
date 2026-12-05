import { describe, expect, it } from 'vitest';
import { MastraSanitizedLogger, type MastraSafeLogRecord } from '../src/safe-logger.js';

describe('sanitized upstream logging boundary', () => {
  it('emits failure receipts without reading any untrusted payload, getter, proxy, SQL or exception', () => {
    const records: MastraSafeLogRecord[] = [];
    const logger = new MastraSanitizedLogger((record) => records.push(record));
    let inspected = 0;
    const hostile = new Proxy(
      {},
      {
        get() {
          inspected += 1;
          throw new Error('ARGUMENT_CANARY');
        },
      },
    );
    logger.warn('bad argument ARGUMENT_CANARY', hostile);
    logger.error('provider PROVIDER_CANARY', new Error('PROVIDER_CANARY'));
    logger.error('database PASSWORD_CANARY', {
      query: 'SQL_CANARY',
      parameters: ['DB_PAYLOAD_CANARY'],
    });
    logger.trackException(new Error('EXCEPTION_CANARY'), { credential: 'SECRET_CANARY' });
    expect(inspected).toBe(0);
    expect(records.map((entry) => entry.level)).toEqual(['warn', 'error', 'error', 'error']);
    expect(records.filter((entry) => entry.code === 'VICT_MASTRA_FAILURE')).toHaveLength(3);
    expect(JSON.stringify(records)).not.toContain('CANARY');
    expect(new Set(records.map((entry) => entry.correlationId)).size).toBe(4);
  });

  it('reports a broken application sink using a fixed error without its exception text', () => {
    const logger = new MastraSanitizedLogger(() => {
      throw new Error('SINK_SECRET_CANARY');
    });
    expect(() => logger.error('failure')).toThrow('VICT_MASTRA_LOG_SINK_FAILED');
  });
});
