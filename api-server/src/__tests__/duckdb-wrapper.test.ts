import { Database } from '../utils/duckdb';
import { isRetryableDuckDbError, withDuckDbRetry } from '../utils/duckdb-retry';

describe('DuckDB @duckdb/node-api wrapper', () => {
  it('preserves JS types for scalars, bigints, dates, lists, structs, and nulls', async () => {
    const db = await Database.create(':memory:');
    try {
      const rows = await db.all(
        `SELECT
          42::INTEGER AS int_val,
          3.5::DOUBLE AS dbl_val,
          12.34::DECIMAL(10,2) AS dec_val,
          4611686018429785995::BIGINT AS big_val,
          true AS bool_val,
          'hello'::VARCHAR AS str_val,
          TIMESTAMP '2024-01-15 12:30:00' AS ts_val,
          DATE '2024-01-15' AS dt_val,
          [1::BIGINT, 2::BIGINT] AS list_val,
          {'a': 1, 'b': 'x'} AS struct_val,
          NULL::VARCHAR AS null_val`
      );
      expect(rows).toHaveLength(1);
      const r = rows[0];
      expect(r.int_val).toBe(42);
      expect(typeof r.int_val).toBe('number');
      expect(r.dbl_val).toBeCloseTo(3.5);
      expect(r.dec_val).toBeCloseTo(12.34);
      expect(r.big_val).toBe(4611686018429785995n);
      expect(typeof r.big_val).toBe('bigint');
      expect(r.bool_val).toBe(true);
      expect(r.str_val).toBe('hello');
      expect(r.ts_val).toBeInstanceOf(Date);
      expect(r.dt_val).toBeInstanceOf(Date);
      expect(r.list_val).toEqual([1n, 2n]);
      expect(r.struct_val).toEqual({ a: 1, b: 'x' });
      expect(r.null_val).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('supports positional parameters including bigint, Date, null, and undefined', async () => {
    const db = await Database.create(':memory:');
    try {
      const dt = new Date('2025-06-01T00:00:00.000Z');
      const rows = await db.all(
        'SELECT ?::BIGINT AS b, ?::VARCHAR AS s, ?::INTEGER AS i, ?::TIMESTAMP AS ts, ?::VARCHAR AS n1, ?::VARCHAR AS n2',
        4611686018429785995n,
        'guardian',
        7,
        dt,
        null,
        undefined
      );
      expect(rows[0].b).toBe(4611686018429785995n);
      expect(rows[0].s).toBe('guardian');
      expect(rows[0].i).toBe(7);
      expect((rows[0].ts as Date).toISOString()).toBe('2025-06-01T00:00:00.000Z');
      expect(rows[0].n1).toBeNull();
      expect(rows[0].n2).toBeNull();
    } finally {
      await db.close();
    }
  });

  it('supports multi-statement exec, run, and independent child connections', async () => {
    const db = await Database.create(':memory:');
    try {
      await db.exec("CREATE TABLE items (id INTEGER, name VARCHAR); INSERT INTO items VALUES (1, 'a'), (2, 'b');");
      await db.run('INSERT INTO items VALUES (?, ?)', 3, 'c');

      const [c1, c2] = await Promise.all([db.connect(), db.connect()]);
      const [r1, r2] = await Promise.all([
        c1.all('SELECT count(*)::INTEGER AS n FROM items'),
        c2.all('SELECT name FROM items WHERE id = ?', 3),
      ]);
      expect(r1[0].n).toBe(3);
      expect(r2[0].name).toBe('c');

      await c1.close();
      await c1.close();
      await c2.close();

      const r3 = await db.all('SELECT count(*)::INTEGER AS n FROM items');
      expect(r3[0].n).toBe(3);
    } finally {
      await db.close();
      await db.close();
    }
  });

  it('interrupts a running query and marks the interrupt error non-retryable', async () => {
    const db = await Database.create(':memory:');
    try {
      const slow = db.all('SELECT count(*) FROM range(500000000) a, range(20) b');
      const timer = setTimeout(() => db.interrupt(), 40);
      let caught: unknown;
      try {
        await slow;
      } catch (err) {
        caught = err;
      } finally {
        clearTimeout(timer);
      }
      expect(caught).toBeDefined();
      expect(isRetryableDuckDbError(caught)).toBe(false);
    } finally {
      await db.close();
    }
  });

  it('retries transient @duckdb/node-api IO errors and does not retry binder errors', async () => {
    const db = await Database.create(':memory:');
    try {
      let ioAttempts = 0;
      await expect(
        withDuckDbRetry(
          async () => {
            ioAttempts++;
            return db.all("SELECT * FROM read_parquet('__definitely_missing_file_xyz__.parquet')");
          },
          { attempts: 3, delayMs: 1 }
        )
      ).rejects.toThrow(/IO Error/i);
      expect(ioAttempts).toBe(3);

      let binderAttempts = 0;
      await expect(
        withDuckDbRetry(
          async () => {
            binderAttempts++;
            return db.all('SELECT nonexistent_column_xyz');
          },
          { attempts: 3, delayMs: 1 }
        )
      ).rejects.toThrow();
      expect(binderAttempts).toBe(1);
    } finally {
      await db.close();
    }
  });
});
