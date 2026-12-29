import fs from "node:fs/promises";
import path from "node:path";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import {
  getAuthorizedEmails,
  getDataDir,
  isLocalEngineAllowed,
} from "@/lib/env";
import { JEE_SYLLABUS } from "@/lib/db/syllabus-data";

export interface SqlQueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface SqlClient {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<SqlQueryResult<T>>;
}

declare global {
  var __jeeDuoPgPool: Pool | undefined;
  var __jeeDuoPglite: PGlite | undefined;
  var __jeeDuoDbInitPromise: Promise<void> | undefined;
}

function getPgPool(): Pool | null {
  const dbUrl = process.env.DATABASE_URL?.trim();
  if (
    !dbUrl ||
    dbUrl.includes("[YOUR-PASSWORD]") ||
    process.env.JEE_DUO_LOCAL_ENGINE === "true"
  ) {
    return null;
  }
  if (!globalThis.__jeeDuoPgPool) {
    const isServerless = process.env.VERCEL === "1";
    globalThis.__jeeDuoPgPool = new Pool({
      connectionString: dbUrl,
      max: isServerless ? 2 : 10,
      idleTimeoutMillis: isServerless ? 10_000 : 30_000,
      connectionTimeoutMillis: 10_000,
    });
  }
  return globalThis.__jeeDuoPgPool;
}

async function getPgliteInstance(): Promise<PGlite> {
  if (!isLocalEngineAllowed()) {
    throw new Error(
      "Database is not configured. Provide DATABASE_URL / Supabase credentials in production, or enable JEE_DUO_LOCAL_ENGINE=true for local development."
    );
  }
  if (!globalThis.__jeeDuoPglite) {
    const dataDir = getDataDir();
    if (dataDir === ":memory:") {
      globalThis.__jeeDuoPglite = await PGlite.create();
    } else {
      const resolvedDir = path.resolve(process.cwd(), dataDir, "pglite");
      await fs.mkdir(resolvedDir, { recursive: true });
      globalThis.__jeeDuoPglite = await PGlite.create(resolvedDir);
    }
  }
  return globalThis.__jeeDuoPglite;
}

async function applyMigrationsAndBaseSeed(): Promise<void> {
  const pool = getPgPool();
  const migrationsDir = path.resolve(process.cwd(), "supabase", "migrations");
  const files = (await fs.readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const execRaw = async (sqlText: string) => {
    if (pool) {
      await pool.query(sqlText);
    } else {
      const pgl = await getPgliteInstance();
      await pgl.exec(sqlText);
    }
  };

  const queryRaw = async <T = Record<string, unknown>>(
    sqlText: string,
    params: unknown[] = []
  ): Promise<T[]> => {
    if (pool) {
      const res = await pool.query(sqlText, params);
      return res.rows as T[];
    }
    const pgl = await getPgliteInstance();
    const res = await pgl.query<T>(sqlText, params);
    return res.rows;
  };

  await execRaw(`
    CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);

  const appliedRows = await queryRaw<{ filename: string }>(
    `SELECT filename FROM public.schema_migrations`
  );
  const appliedSet = new Set(appliedRows.map((r) => r.filename));

  for (const filename of files) {
    if (appliedSet.has(filename)) continue;
    const sqlContent = await fs.readFile(
      path.join(migrationsDir, filename),
      "utf8"
    );
    await execRaw(sqlContent);
    await queryRaw(
      `INSERT INTO public.schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING`,
      [filename]
    );
  }

  // Fast-path: skip the 90+ sequential chapter seed queries if syllabus is already seeded
  const subjCountRows = await queryRaw<{ cnt: number }>(
    `SELECT COUNT(*)::int AS cnt FROM public.subjects`
  );
  const alreadySeeded = (subjCountRows[0]?.cnt ?? 0) >= 3;

  if (!alreadySeeded) {
    // Ensure official JEE Main subjects & chapters exist idempotently
    for (const subj of JEE_SYLLABUS) {
      const subjRows = await queryRaw<{ id: string }>(
        `INSERT INTO public.subjects (code, name, display_order)
         VALUES ($1, $2, $3)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, display_order = EXCLUDED.display_order
         RETURNING id`,
        [subj.code, subj.name, subj.order]
      );
      const subjectId = subjRows[0]?.id;
      if (!subjectId) continue;

      for (let idx = 0; idx < subj.chapters.length; idx++) {
        const ch = subj.chapters[idx];
        await queryRaw(
          `INSERT INTO public.chapters (subject_id, name, syllabus_unit, display_order)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (subject_id, name) DO NOTHING`,
          [subjectId, ch.name, ch.unit, idx + 1]
        );
      }
    }
  }

  // Ensure private invitations exist for strictly Kunal Phogat (admin+student) & Vaishnavi Jawak (student)
  const { kunalEmail, vaishnaviEmail } = getAuthorizedEmails();
  await queryRaw(
    `INSERT INTO public.allowed_invitations (email, intended_display_name, student_slug, grant_admin)
     VALUES ($1, 'Kunal Phogat', 'kunal', true)
     ON CONFLICT (student_slug) DO UPDATE
     SET email = CASE WHEN public.allowed_invitations.redeemed_by IS NULL THEN EXCLUDED.email ELSE public.allowed_invitations.email END`,
    [kunalEmail]
  );
  await queryRaw(
    `INSERT INTO public.allowed_invitations (email, intended_display_name, student_slug, grant_admin)
     VALUES ($1, 'Vaishnavi Jawak', 'vaishnavi', false)
     ON CONFLICT (student_slug) DO UPDATE
     SET email = CASE WHEN public.allowed_invitations.redeemed_by IS NULL THEN EXCLUDED.email ELSE public.allowed_invitations.email END`,
    [vaishnaviEmail]
  );
}

export async function ensureDatabaseReady(): Promise<void> {
  if (!globalThis.__jeeDuoDbInitPromise) {
    globalThis.__jeeDuoDbInitPromise = applyMigrationsAndBaseSeed().catch(
      (err) => {
        globalThis.__jeeDuoDbInitPromise = undefined;
        throw err;
      }
    );
  }
  await globalThis.__jeeDuoDbInitPromise;
}

/**
 * Resets the database singleton (used strictly in isolated integration tests).
 */
export async function resetDatabaseForTests(): Promise<void> {
  if (globalThis.__jeeDuoPglite) {
    await globalThis.__jeeDuoPglite.close();
    globalThis.__jeeDuoPglite = undefined;
  }
  globalThis.__jeeDuoDbInitPromise = undefined;
}

/**
 * Executes a callback inside an authenticated PostgreSQL transaction with
 * `SET LOCAL ROLE authenticated` and `request.jwt.claims` set to `userId`,
 * enforcing PostgreSQL Row-Level Security (RLS) policies natively!
 */
export async function withRlsTransaction<T>(
  userId: string,
  fn: (client: SqlClient) => Promise<T>
): Promise<T> {
  await ensureDatabaseReady();
  const pool = getPgPool();
  const claimsJson = JSON.stringify({ sub: userId, role: "authenticated" });

  if (pool) {
    const conn = await pool.connect();
    try {
      await conn.query("BEGIN");
      await conn.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', $2, true),
                set_config('request.jwt.claim.role', 'authenticated', true)`,
        [claimsJson, userId]
      );
      await conn.query("SET LOCAL ROLE authenticated");

      const sqlClient: SqlClient = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await conn.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };

      const result = await fn(sqlClient);
      await conn.query("COMMIT");
      return result;
    } catch (err) {
      await conn.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  const pgl = await getPgliteInstance();
  return pgl.transaction(async (tx) => {
    await tx.query(
      `SELECT set_config('request.jwt.claims', $1, true),
              set_config('request.jwt.claim.sub', $2, true),
              set_config('request.jwt.claim.role', 'authenticated', true)`,
      [claimsJson, userId]
    );
    await tx.exec("SET LOCAL ROLE authenticated");

    const sqlClient: SqlClient = {
      async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
        const res = await tx.query<R>(sql, params);
        return {
          rows: res.rows,
          rowCount: res.affectedRows ?? res.rows.length,
        };
      },
    };

    return fn(sqlClient);
  });
}

/**
 * Server-only privileged transaction running with BYPASSRLS (`service_role`).
 * Strictly reserved for authentication verification, server-side answer-key
 * scoring, room deadline finalisation, and notification delivery logging.
 */
export async function withServiceTransaction<T>(
  fn: (client: SqlClient) => Promise<T>
): Promise<T> {
  await ensureDatabaseReady();
  const pool = getPgPool();

  if (pool) {
    const conn = await pool.connect();
    try {
      await conn.query("BEGIN");
      const sqlClient: SqlClient = {
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await conn.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      };
      const result = await fn(sqlClient);
      await conn.query("COMMIT");
      return result;
    } catch (err) {
      await conn.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      conn.release();
    }
  }

  const pgl = await getPgliteInstance();
  return pgl.transaction(async (tx) => {
    const sqlClient: SqlClient = {
      async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
        const res = await tx.query<R>(sql, params);
        return {
          rows: res.rows,
          rowCount: res.affectedRows ?? res.rows.length,
        };
      },
    };
    return fn(sqlClient);
  });
}
