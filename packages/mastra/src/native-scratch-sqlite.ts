import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import type {
  SqliteClient,
  SqliteStatement,
  SqliteResultSet,
  SqliteTransaction,
  SqliteInValue,
  SqliteTransactionMode,
} from '@mastra/libsql';

/** Private disposable scratch client for native MemoryLibSQL, never durable VICT storage. */
export class NativeScratchSqlite implements SqliteClient {
  readonly protocol = 'file';
  readonly #database = new DatabaseSync(':memory:');
  #closed = false;
  #transaction = false;
  get closed(): boolean {
    return this.#closed;
  }
  #value(value: SqliteInValue): SQLInputValue {
    if (value instanceof Date) return value.toISOString();
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (typeof value === 'boolean') return value ? 1 : 0;
    return value;
  }
  async execute(statement: string | SqliteStatement): Promise<SqliteResultSet> {
    if (this.#closed) throw new Error('VICT_MEMORY_STAGE_CLOSED');
    try {
      const input = typeof statement === 'string' ? { sql: statement } : statement;
      const query = this.#database.prepare(input.sql);
      const parameters = Array.isArray(input.args)
        ? input.args.map((value) => this.#value(value))
        : input.args
          ? [
              Object.fromEntries(
                Object.entries(input.args).map(([key, value]) => [key, this.#value(value)]),
              ),
            ]
          : [];
      const columns = query.columns();
      if (columns.length) {
        const rows = query.all(...(parameters as never[]));
        return {
          columns: columns.map((c) => c.name),
          columnTypes: columns.map((c) => c.type ?? ''),
          rows: rows as SqliteResultSet['rows'],
          rowsAffected: 0,
        };
      }
      const result = query.run(...(parameters as never[]));
      return {
        columns: [],
        columnTypes: [],
        rows: [],
        rowsAffected: Number(result.changes),
        lastInsertRowid: BigInt(result.lastInsertRowid),
      };
    } catch {
      throw new Error('VICT_MEMORY_STAGE_SQL_FAILED');
    }
  }
  async batch(
    statements: Array<string | SqliteStatement>,
    mode?: SqliteTransactionMode,
  ): Promise<SqliteResultSet[]> {
    const transaction = await this.transaction(mode);
    const results: SqliteResultSet[] = [];
    try {
      for (const statement of statements) results.push(await transaction.execute(statement));
      await transaction.commit();
      return results;
    } catch (error) {
      await transaction.rollback();
      throw error;
    } finally {
      transaction.close();
    }
  }
  async transaction(mode: SqliteTransactionMode = 'write'): Promise<SqliteTransaction> {
    if (this.#transaction || this.#closed) throw new Error('VICT_MEMORY_STAGE_TRANSACTION_INVALID');
    await this.execute(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN DEFERRED');
    this.#transaction = true;
    let settled = false;
    const end = async (commit: boolean) => {
      if (settled) return;
      await this.execute(commit ? 'COMMIT' : 'ROLLBACK');
      settled = true;
      this.#transaction = false;
    };
    return {
      execute: (statement) => {
        if (settled) throw new Error('VICT_MEMORY_STAGE_TRANSACTION_CLOSED');
        return this.execute(statement);
      },
      commit: () => end(true),
      rollback: () => end(false),
      close: () => {
        if (!settled) {
          this.#database.exec('ROLLBACK');
          settled = true;
          this.#transaction = false;
        }
      },
      get closed() {
        return settled;
      },
    };
  }
  close(): void {
    if (this.#closed) return;
    if (this.#transaction) this.#database.exec('ROLLBACK');
    this.#database.close();
    this.#closed = true;
    this.#transaction = false;
  }
}
