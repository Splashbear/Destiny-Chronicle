import {
  DuckDBConnection,
  DuckDBInstance,
  DuckDBValue,
  timestampValue,
} from '@duckdb/node-api';

function normalizeParam(value: unknown): DuckDBValue {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) {
    return timestampValue(BigInt(value.getTime()) * 1000n);
  }
  return value as DuckDBValue;
}

function normalizeParams(params: unknown[]): DuckDBValue[] {
  return params.map(normalizeParam);
}

/**
 * Thin wrapper around @duckdb/node-api's DuckDBConnection.
 * Preserves the row-object JS shape (numbers, bigints, strings, booleans,
 * Dates, arrays, structs, nulls) and always frees native result readers.
 */
export class Connection {
  private closed = false;

  constructor(
    private readonly conn: DuckDBConnection,
    private readonly onClose?: () => void
  ) {}

  async all<T = Record<string, any>>(sql: string, ...params: unknown[]): Promise<T[]> {
    const values = params.length > 0 ? normalizeParams(params) : undefined;
    const reader = await this.conn.runAndReadAll(sql, values);
    try {
      return reader.getRowObjectsJS() as T[];
    } finally {
      reader.closeSync();
    }
  }

  async exec(sql: string): Promise<void> {
    const result = await this.conn.run(sql);
    result.closeSync();
  }

  async run(sql: string, ...params: unknown[]): Promise<void> {
    const values = params.length > 0 ? normalizeParams(params) : undefined;
    const result = await this.conn.run(sql, values);
    result.closeSync();
  }

  interrupt(): void {
    if (this.closed) return;
    try {
      this.conn.interrupt();
    } catch {
      /* interrupt is best-effort */
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
    this.conn.closeSync();
  }
}

/**
 * Thin wrapper around @duckdb/node-api's DuckDBInstance + default connection.
 * Drop-in replacement for the deprecated duckdb-async Database API used by api-server.
 */
export class Database {
  private closed = false;
  private readonly childConns = new Set<Connection>();

  private constructor(
    private readonly instance: DuckDBInstance,
    private readonly defaultConn: Connection
  ) {}

  static async create(path = ':memory:', options?: Record<string, string>): Promise<Database> {
    const instance = await DuckDBInstance.create(path, options);
    const conn = await instance.connect();
    return new Database(instance, new Connection(conn));
  }

  async connect(): Promise<Connection> {
    const raw = await this.instance.connect();
    const wrapped = new Connection(raw, () => {
      this.childConns.delete(wrapped);
    });
    this.childConns.add(wrapped);
    return wrapped;
  }

  all<T = Record<string, any>>(sql: string, ...params: unknown[]): Promise<T[]> {
    return this.defaultConn.all<T>(sql, ...params);
  }

  exec(sql: string): Promise<void> {
    return this.defaultConn.exec(sql);
  }

  run(sql: string, ...params: unknown[]): Promise<void> {
    return this.defaultConn.run(sql, ...params);
  }

  interrupt(): void {
    if (this.closed) return;
    this.defaultConn.interrupt();
    for (const c of this.childConns) {
      c.interrupt();
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const children = [...this.childConns];
    this.childConns.clear();
    let firstError: unknown;
    for (const c of children) {
      try {
        await c.close();
      } catch (err) {
        if (firstError === undefined) firstError = err;
      }
    }
    try {
      await this.defaultConn.close();
    } catch (err) {
      if (firstError === undefined) firstError = err;
    }
    try {
      this.instance.closeSync();
    } catch (err) {
      if (firstError === undefined) firstError = err;
    }
    if (firstError !== undefined) throw firstError;
  }
}
