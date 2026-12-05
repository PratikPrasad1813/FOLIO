import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createMockDb, createMockPool } from "@/db/mock";

/**
 * LAZY-INIT CONTRACT (desktop-build post-mortem): this module must NEVER throw
 * at import time. `next build` evaluates every route module during "Collecting
 * page data" — including the statically exported desktop routes, whose module
 * graph pulls in `@/lib/auth` → `@/db` even though the desktop runtime never
 * queries PostgreSQL (it reads SQLite through @tauri-apps/plugin-sql). A
 * module-scope throw when DATABASE_URL is unset therefore killed
 * `build:desktop` on CI machines that have no .env.local:
 *
 *   Error: Failed to collect page data for /[view]
 *   [cause]: Error: DATABASE_URL is not set. … at src/db/index.ts
 *
 * The pool and the Drizzle handle below are created on FIRST USE instead:
 * importing `@/db` is always safe, and a genuinely missing DATABASE_URL
 * surfaces as a descriptive DatabaseUnavailableError at query time — where
 * currentUserSafe() and the API routes already know how to report it calmly.
 */
export type FolioDatabase = NodePgDatabase<Record<string, never>>;

/** Resolves DATABASE_URL on demand — the only place a missing value throws. */
function requireDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new DatabaseUnavailableError(
      "DATABASE_URL is not set. Copy .env.example to .env.local in the project root and set DATABASE_URL " +
      "to your PostgreSQL connection string (Neon: Dashboard → Connect → copy the full string). " +
      "Then restart the dev server. You can verify a connection string with `npm run db:check` — see DATABASE_SETUP.md.",
      "Set DATABASE_URL in .env.local (Neon: Dashboard → Connect → copy the full string), restart the dev server, and verify it with `npm run db:check` — see DATABASE_SETUP.md → Troubleshooting.",
    );
  }
  return databaseUrl;
}

/**
 * node-postgres currently treats the SSL modes `prefer`, `require` and
 * `verify-ca` as aliases of `verify-full`, but emits a deprecation warning and
 * announces weaker libpq semantics for its next major version. Upgrading those
 * modes explicitly to `verify-full` keeps exactly today's verified-TLS behavior
 * and silences the warning. Connection strings without those modes (local
 * development, `disable`, `no-verify`) are returned untouched.
 */
function withVerifiedTls(url: string): string {
  return url.replace(/([?&])sslmode=(?:prefer|require|verify-ca)\b/i, "$1sslmode=verify-full");
}

/** What end users read when the database cannot be reached (never mentions env vars or internals). */
export const DATABASE_UNAVAILABLE_USER_MESSAGE =
  "Folio can’t reach its database right now. This is a problem on our side, not yours, and your saved work is safe. Please wait a minute and try again.";

export class DatabaseUnavailableError extends Error {
  /** Concrete, operator-facing steps to resolve the problem. */
  readonly hint: string;
  constructor(message: string, hint: string, cause?: unknown) {
    super(message);
    this.name = "DatabaseUnavailableError";
    this.hint = hint;
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause;
  }

  /**
   * Text that is safe to return from an API route. In production it is a plain
   * sentence for end users; during development it keeps the operator hint
   * (which env var to fix) because the developer is the reader.
   */
  get userMessage(): string {
    return process.env.NODE_ENV === "production" ? DATABASE_UNAVAILABLE_USER_MESSAGE : `${this.message} ${this.hint}`.trim();
  }
}

/**
 * Translates raw PostgreSQL/driver failures into a calm message plus concrete
 * fix steps. Pg errors never include the password itself, so the details are
 * safe to surface on auth screens.
 */
export function describeDatabaseError(error: unknown): DatabaseUnavailableError {
  const raw = error instanceof Error ? error.message : String(error);
  // Node's multi-address connect rejects with an AggregateError whose top-level
  // message is empty; the useful text lives in its `errors` array.
  const subErrors = Array.isArray((error as { errors?: unknown })?.errors)
    ? (error as { errors: unknown[] }).errors.map((e) => (e instanceof Error ? e.message : String(e))).filter(Boolean)
    : [];
  const detail = [raw, ...subErrors].filter(Boolean).join(" | ");
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
  const underlying = `Underlying error: ${detail || raw}`;

  if (code === "28P01" || /password authentication failed/i.test(detail)) {
    return new DatabaseUnavailableError(
      "The database rejected the sign-in: the password in DATABASE_URL is not valid for this PostgreSQL server.",
      "Fix: copy a fresh connection string from your database provider (Neon: console.neon.tech → your project → Dashboard → Connect → copy the full string). URL-encode special characters in the password first (@ → %40, # → %23, % → %25, ? → %3F, / → %2F). Put it in .env.local as DATABASE_URL, restart the dev server, and verify with `npm run db:check`. See DATABASE_SETUP.md → Troubleshooting.",
      error,
    );
  }
  if (code === "28000" || /role "[^"]+" does not exist/i.test(detail)) {
    return new DatabaseUnavailableError(
      "The database user in DATABASE_URL does not exist on this PostgreSQL server.",
      "Fix: check the username part of DATABASE_URL (the segment before the colon). On Neon it is usually `neondb_owner`. Then restart the dev server and run `npm run db:check`.",
      error,
    );
  }
  if (code === "3D000" || /database "[^"]+" does not exist/i.test(detail)) {
    return new DatabaseUnavailableError(
      "The database named in DATABASE_URL does not exist on this PostgreSQL server.",
      "Fix: create the database (Neon creates it with the project) or correct the name after the slash in DATABASE_URL. Then restart the dev server and run `npm run db:check`.",
      error,
    );
  }
  if (code === "ECONNREFUSED" || code === "08001" || code === "08006") {
    return new DatabaseUnavailableError(
      "Nothing is listening at the host and port in DATABASE_URL.",
      "Fix: for local development, start PostgreSQL first (Docker: `docker run -p 5432:5432 -e POSTGRES_PASSWORD=postgres postgres`). For hosted databases, verify the host and port in DATABASE_URL. Then restart the dev server and run `npm run db:check`.",
      error,
    );
  }
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    return new DatabaseUnavailableError(
      "The host name in DATABASE_URL could not be resolved.",
      "Fix: check the host part of DATABASE_URL for typos and confirm your network can reach the provider. Then restart the dev server and run `npm run db:check`.",
      error,
    );
  }
  if (code === "ETIMEDOUT" || /timeout/i.test(detail)) {
    return new DatabaseUnavailableError(
      "The connection to the database timed out.",
      "Fix: check your network, firewall, or the provider's IP allowlist, then run `npm run db:check`.",
      error,
    );
  }
  if (code === "42501" || /permission denied/i.test(detail)) {
    return new DatabaseUnavailableError(
      "The database user in DATABASE_URL lacks the permissions Folio needs.",
      "Fix: connect as the database owner (on Neon: `neondb_owner`), then run `npm run db:check`.",
      error,
    );
  }
  return new DatabaseUnavailableError(
    "Folio could not reach or initialize its PostgreSQL database.",
    `Fix: check DATABASE_URL in .env.local and run \`npm run db:check\`. ${underlying}`,
    error,
  );
}

const CONN_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "08001",
  "08006",
  "57P01",
]);

export function isConnectionFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if (error instanceof DatabaseUnavailableError) return true;
  const err = error as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown[] };
  if (err.code && CONN_ERROR_CODES.has(String(err.code))) return true;
  if (typeof err.message === "string" && /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|Connection terminated/i.test(err.message)) {
    return true;
  }
  if (Array.isArray(err.errors) && err.errors.some((sub) => isConnectionFailure(sub))) return true;
  if (err.cause && isConnectionFailure(err.cause)) return true;
  return false;
}

const globalForDb = globalThis as typeof globalThis & {
  __folioPostgresqlPool?: Pool;
  __folioDrizzleDb?: FolioDatabase;
  __folioUseMockDb?: boolean;
};

let poolInstance: Pool | null = null;
let dbInstance: FolioDatabase | null = null;

/**
 * THE IN-MEMORY MOCK DATABASE IS A DEMO/TEST TOOL, NOT A FAILOVER.
 *
 * It is used only when
 *   - DATABASE_URL is not set outside production (a first local run), or
 *   - code explicitly calls enableMockDbMode() (unit tests).
 *
 * It is NEVER entered because a connection hiccup happened. The previous
 * "switch to the mock on the first connection error" behaviour was the root
 * cause of two production incidents: (1) one Neon cold start / dropped
 * connection permanently replaced the real database with an empty in-memory
 * one for the whole server process (data "vanished", sessions stopped
 * matching, the desktop app lost its sign-in and hung while syncing), and
 * (2) the query-builder proxy that made the fallback possible broke Drizzle
 * subqueries (`.as()`), so the Projects list always failed with
 * "Maximum call stack size exceeded".
 */
export function isMockDbMode(): boolean {
  if (globalForDb.__folioUseMockDb) return true;
  return !process.env.DATABASE_URL && process.env.NODE_ENV !== "production";
}

export function enableMockDbMode(): void {
  if (!globalForDb.__folioUseMockDb) {
    globalForDb.__folioUseMockDb = true;
    console.warn("[folio:db] Using the in-memory demo database (explicitly enabled).");
  }
}

export function disableMockDbMode(): void {
  globalForDb.__folioUseMockDb = false;
}

/* ------------------------------------------------------------------ */
/* pool hardening                                                      */
/* ------------------------------------------------------------------ */

function envInt(name: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Failures that happen BEFORE any SQL reaches the server (safe to retry for every statement). */
function isConnectFailure(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown };
  if (typeof err.code === "string" && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"].includes(err.code)) return true;
  return typeof err.message === "string" && /timeout exceeded when trying to connect|connection terminated due to connection timeout|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/i.test(err.message);
}

/** A dropped connection can strike mid-statement: only read-only statements may be replayed. */
function isDroppedConnection(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; message?: unknown };
  if (typeof err.code === "string" && ["ECONNRESET", "EPIPE", "57P01", "57P02", "57P03", "08006", "08003"].includes(err.code)) return true;
  return typeof err.message === "string" && /connection terminated unexpectedly|read ECONNRESET|server closed the connection unexpectedly/i.test(err.message);
}

function statementText(first: unknown): string {
  if (typeof first === "string") return first;
  if (first && typeof first === "object" && typeof (first as { text?: unknown }).text === "string") return (first as { text: string }).text;
  return "";
}

/**
 * Runs `operation`, retrying briefly (≈1.5 s in total) when the database
 * connection could not be established — the typical Neon cold start or a
 * dropped idle connection. Read-only statements are also replayed after a
 * dropped connection; writes never are (they might already have been applied).
 */
async function withConnectionRetry<T>(operation: () => Promise<T>, readOnly: boolean): Promise<T> {
  const delays = [250, 1_250];
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const retryable = isConnectFailure(error) || (readOnly && isDroppedConnection(error));
      if (!retryable || attempt >= delays.length) throw error;
      await wait(delays[attempt] + Math.floor(Math.random() * 100));
    }
  }
}

/**
 * On Vercel every busy moment starts more server instances, and each keeps its own
 * pool, so each one holds fewer connections (the database sees the sum).
 */
const DEFAULT_POOL_MAX = process.env.VERCEL === "1" ? 4 : 10;

function createPool(connectionString: string = requireDatabaseUrl(), max: number = envInt("FOLIO_DB_POOL_MAX", DEFAULT_POOL_MAX, 1, 50), applicationName = "folio-web"): Pool {
  const created = new Pool({
    connectionString: withVerifiedTls(connectionString),
    max,
    // Hosted Postgres (Neon) closes idle connections; let the pool recycle them early.
    idleTimeoutMillis: envInt("FOLIO_DB_IDLE_TIMEOUT_MS", 20_000, 1_000, 600_000),
    // Never wait forever for a connection: a stuck request is what made clients appear to "hang".
    connectionTimeoutMillis: envInt("FOLIO_DB_CONNECT_TIMEOUT_MS", 15_000, 1_000, 120_000),
    // Client-side ceiling for one statement (no server startup option: poolers such as PgBouncer reject those).
    query_timeout: envInt("FOLIO_DB_QUERY_TIMEOUT_MS", 30_000, 1_000, 300_000),
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    application_name: applicationName,
  });

  // An idle client that the server drops emits "error" on the pool. Without a
  // listener Node treats it as an uncaught exception and kills the process.
  created.on("error", (error) => {
    console.warn("[folio:db] An idle database connection was closed; it will be replaced automatically:", error instanceof Error ? error.message : error);
  });

  const mutable = created as unknown as { query: (...args: unknown[]) => unknown; connect: (...args: unknown[]) => unknown };
  const rawQuery = mutable.query.bind(created);
  const rawConnect = mutable.connect.bind(created);
  mutable.query = (...args: unknown[]) => {
    if (typeof args[args.length - 1] === "function") return rawQuery(...args); // callback style: untouched
    const readOnly = /^\s*(select|show)\b/i.test(statementText(args[0]));
    return withConnectionRetry(() => rawQuery(...args) as Promise<unknown>, readOnly);
  };
  mutable.connect = (...args: unknown[]) => {
    if (typeof args[args.length - 1] === "function") return rawConnect(...args);
    return withConnectionRetry(() => rawConnect(...args) as Promise<unknown>, false);
  };
  return created;
}

function getRealPool(): Pool {
  const cached = process.env.NODE_ENV !== "production" ? globalForDb.__folioPostgresqlPool : undefined;
  if (cached) return cached;
  if (!poolInstance) {
    poolInstance = createPool();
    if (process.env.NODE_ENV !== "production") globalForDb.__folioPostgresqlPool = poolInstance;
  }
  return poolInstance;
}

function getRealDb(): FolioDatabase {
  const cached = process.env.NODE_ENV !== "production" ? globalForDb.__folioDrizzleDb : undefined;
  if (cached) return cached;
  if (!dbInstance) {
    dbInstance = drizzle(getRealPool());
    if (process.env.NODE_ENV !== "production") globalForDb.__folioDrizzleDb = dbInstance;
  }
  return dbInstance;
}

/** The shared pg Pool, created on first use — never at import time. */
export function getPool(): Pool {
  return isMockDbMode() ? (createMockPool() as unknown as Pool) : getRealPool();
}

/**
 * A small pool for the few jobs that hold a database-wide lock across several statements
 * (running migrations, the reminder scheduler). A lock like that only works on a normal
 * connection, not through a "transaction pooler" such as Neon's -pooler address or PgBouncer.
 * It uses DATABASE_URL_UNPOOLED when that is set (Neon's Vercel integration sets it) and
 * otherwise DATABASE_URL, exactly as before.
 */
let sessionPoolInstance: Pool | null = null;
export function getSessionPool(): Pool {
  if (isMockDbMode()) return createMockPool() as unknown as Pool;
  if (!sessionPoolInstance) {
    const direct = process.env.DATABASE_URL_UNPOOLED?.trim();
    sessionPoolInstance = createPool(direct || requireDatabaseUrl(), 2, "folio-web-session");
  }
  return sessionPoolInstance;
}

/** The shared Drizzle handle, created on first use — never at import time. */
export function getDb(): FolioDatabase {
  return isMockDbMode() ? createMockDb() : getRealDb();
}

/**
 * Both exports are THIN, TRANSPARENT forwards to the live handle. They must
 * not wrap or replay query builders: Drizzle inspects builders and subqueries
 * (`.as("alias")` + `leftJoin`) structurally, and any wrapper object breaks it.
 */
function forward<T extends object>(resolve: () => T): T {
  return new Proxy({} as T, {
    get(_target, property) {
      if (property === "then") return undefined;
      const instance = resolve() as unknown as Record<string | symbol, unknown>;
      const value = instance[property];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(instance) : value;
    },
  });
}

export const pool: Pool = forward<Pool>(getPool);
/** See getSessionPool(): use this, not `pool`, to hold a lock across several statements. */
export const sessionPool: Pool = forward<Pool>(getSessionPool);
export const db: FolioDatabase = forward<FolioDatabase>(getDb);
