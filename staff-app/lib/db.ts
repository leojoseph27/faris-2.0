import { Pool } from "pg";

/**
 * PostgreSQL connection pool.
 *
 * DATABASE_URL may point at the local `thirdeye` database (no SSL) or at
 * the hosted Neon database (`?sslmode=require` in the URL). Neon requires
 * TLS, so the pool enables it whenever the URL asks for it; the local
 * server keeps working without SSL. The `search_path` is pinned per
 * connection because Neon's pooler ignores per-role defaults.
 */
const needsSsl = /sslmode=(require|verify-ca|verify-full)/.test(
  process.env.DATABASE_URL ?? "",
);

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  // Neon's pooler REJECTS startup parameters in `options` ("unsupported
  // startup parameter"), and its default search_path already resolves
  // unqualified names to `public` — so the pin is only set for the local
  // (non-SSL) server, where it was originally needed.
  ...(needsSsl ? {} : { options: "-c search_path=public" }),
  max: 8,
});

export default pool;
