/**
 * Shared by the two Blob media scripts (migrate-blobs-to-private.mjs and
 * verify-blob-private.mjs): where media lives in the database, how a stored
 * value tells a public blob from a private one, the Blob operations they
 * need, and manifest files.
 *
 * Nothing here prints a token or a connection string, and neither do the
 * scripts: they report whether BLOB_READ_WRITE_TOKEN is set, the name of the
 * database and the size of the job.
 */
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Client } = require("pg");

/** Columns that hold one stored media value each. */
export const MEDIA_COLUMNS = Object.freeze([
  { table: "attachments", column: "file_path", label: "attachments.file_path" },
  { table: "attachments", column: "optimized_path", label: "attachments.optimized_path" },
  { table: "audio_logs", column: "audio_file_path", label: "audio_logs.audio_file_path" },
  { table: "users", column: "photo_path", label: "users.photo_path" },
]);

/** users.face_images is a JSONB array of stored values; each element is handled on its own. */
export const FACE_IMAGES_COLUMN = "face_images";

/** A public blob "x.jpg" is copied to this prefix as a private object. */
export const PRIVATE_PREFIX = "private/";

/**
 * What a stored value is:
 *   disk          a stored path (/uploads/x.jpg) — not in the Blob store
 *   blob_public   the URL of a public blob  (what gets migrated)
 *   blob_private  the URL of a private blob (already migrated)
 *   external      any other URL — not this script's to change; listed
 *   empty         null or an empty string
 */
export function classifyStored(value) {
  if (typeof value !== "string" || value.trim() === "") return { kind: "empty" };
  if (!/^https?:\/\//i.test(value)) return { kind: "disk" };
  let url;
  try {
    url = new URL(value);
  } catch {
    return { kind: "external" };
  }
  const host = /^([^.]+)\.(public|private)\.blob\.vercel-storage\.com$/i.exec(url.hostname);
  if (!host) return { kind: "external" };
  try {
    const pathname = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
    if (!pathname) return { kind: "external" };
    const access = host[2].toLowerCase();
    return { kind: access === "public" ? "blob_public" : "blob_private", pathname, access };
  } catch {
    return { kind: "external" };
  }
}

/** The Blob pathname of a stored URL, or null when the value is not a blob URL. */
export function blobPathnameOf(value) {
  const c = classifyStored(value);
  return c.pathname ?? null;
}

/**
 * Every place the database stores media: one record per value, classified.
 * A reference is { table, column, id, index, value, key, kind, pathname?, access? };
 * `index` is null except for the elements of users.face_images.
 */
export async function inventory(client) {
  const references = [];
  for (const { table, column } of MEDIA_COLUMNS) {
    const res = await client.query(`SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`);
    for (const r of res.rows) {
      references.push({ table, column, id: r.id, index: null, value: r.value });
    }
  }
  const faces = await client.query(
    `SELECT id, face_images FROM users WHERE jsonb_typeof(face_images) = 'array'`,
  );
  for (const r of faces.rows) {
    r.face_images.forEach((value, index) => {
      // Only strings can be stored paths; anything else in the array is left alone.
      if (typeof value === "string") {
        references.push({ table: "users", column: FACE_IMAGES_COLUMN, id: r.id, index, value });
      }
    });
  }
  for (const ref of references) {
    Object.assign(ref, classifyStored(ref.value));
    ref.key = `${ref.table}.${ref.column}#${ref.id}${ref.index == null ? "" : `[${ref.index}]`}`;
  }
  return references;
}

/**
 * The distinct blobs the references point at, each with the references to
 * it: [{ pathname, access, references }] — values that are not blob URLs
 * are not included.
 */
export function groupByPathname(references) {
  const groups = new Map();
  for (const ref of references) {
    if (ref.kind !== "blob_public" && ref.kind !== "blob_private") continue;
    if (!groups.has(ref.pathname)) {
      groups.set(ref.pathname, { pathname: ref.pathname, access: ref.access, references: [] });
    }
    groups.get(ref.pathname).references.push(ref);
  }
  return [...groups.values()];
}

/** Counts per kind, for the summary line. */
export function countByKind(references) {
  const counts = { blob_public: 0, blob_private: 0, disk: 0, external: 0, empty: 0 };
  for (const ref of references) counts[ref.kind] = (counts[ref.kind] ?? 0) + 1;
  return counts;
}

/* ------------------------------------------------------------------ */
/* Blob store, through the installed @vercel/blob                      */
/* ------------------------------------------------------------------ */

/**
 * The Blob operations the scripts use, all authenticated with `token`.
 * The token is passed to the SDK explicitly and never written anywhere.
 */
export async function blobStore(token) {
  const blob = await import("@vercel/blob");
  const opts = { token };
  // The client's errors carry no name of their own, so they are told apart by their class.
  const isNotFound = (error) =>
    error instanceof blob.BlobNotFoundError || error?.constructor?.name === "BlobNotFoundError";

  async function digestOf(result) {
    // `result.stream` is a web ReadableStream
    const reader = result.stream.getReader();
    const hash = createHash("sha256");
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        hash.update(value);
        size += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    return { sha256: hash.digest("hex"), size };
  }

  return {
    /** Metadata of one object ({ url, size, contentType, pathname }), or null when it does not exist. */
    async head(pathname) {
      try {
        return await blob.head(pathname, opts);
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
    /** Copies one object to a private object at `targetPathname` (never overwrites). */
    async copy(sourcePathname, targetPathname, contentType) {
      return blob.copy(sourcePathname, targetPathname, {
        ...opts,
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        ...(contentType ? { contentType } : {}),
      });
    },

    /** SHA-256 and size of one object, downloaded in full. */
    async digest(pathname, access) {
      const result = await blob.get(pathname, { ...opts, access, useCache: false });
      if (!result) throw new Error(`"${pathname}" is not in the store`);
      return digestOf(result);
    },

    /**
     * Reads the beginning of one object and cancels the rest: proves the
     * application's token can read it, without downloading it.
     */
    async probe(pathname, access) {
      const result = await blob.get(pathname, { ...opts, access, useCache: false });
      if (!result) return null;
      const reader = result.stream.getReader();
      try {
        const first = await reader.read();
        return {
          size: Number(result.blob.size),
          contentType: result.blob.contentType,
          readable: !first.done || Number(result.blob.size) === 0,
        };
      } finally {
        await reader.cancel().catch(() => undefined);
      }
    },

    /** Every object of the store ({ pathname, url, size }), following the pages. */
    async list() {
      const out = [];
      let cursor;
      do {
        const page = await blob.list({ ...opts, limit: 1000, ...(cursor ? { cursor } : {}) });
        out.push(...page.blobs);
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return out;
    },

    /** Deletes objects by pathname. */
    async del(pathnames) {
      return blob.del(pathnames, opts);
    },
  };
}

/** The store id inside a read-write token (it is also part of every blob URL). */
export function storeIdOf(token) {
  return token.split("_")[3] ?? "";
}

/* ------------------------------------------------------------------ */
/* Database, manifest, arguments                                        */
/* ------------------------------------------------------------------ */

export function openClient(url = process.env.DATABASE_URL) {
  if (!url) throw new Error("DATABASE_URL is not set");
  return new Client({ connectionString: url, application_name: "faris-blob-media" });
}

/** The database's name and whether it is local — never host, user or password. */
export function databaseLabel(url = process.env.DATABASE_URL) {
  if (!url) return "(DATABASE_URL is not set)";
  try {
    const u = new URL(url);
    const local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
    return `${u.pathname.replace(/^\/+/, "") || "(default)"} (${local ? "local server" : "remote server"})`;
  } catch {
    return "(DATABASE_URL cannot be read)";
  }
}

/** A function that replaces every secret in a text with "[redacted]". */
export function scrubber(secrets) {
  return (text) =>
    secrets.reduce(
      (out, secret) => (secret ? out.split(secret).join("[redacted]") : out),
      String(text),
    );
}

export function writeJsonAtomic(file, data) {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

export function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/**
 * Parses "--flag" and "--option value". `spec` maps each accepted option,
 * without its dashes, to "flag" or "value"; the result's keys are the same
 * names in camelCase.
 */
export function parseArgs(argv, spec) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const kind = arg.startsWith("--") ? spec[arg.slice(2)] : undefined;
    if (!kind) throw new Error(`unknown option: ${arg}`);
    const key = arg
      .slice(2)
      .replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (kind === "flag") {
      out[key] = true;
    } else {
      if (i + 1 >= argv.length) throw new Error(`${arg} needs a value`);
      out[key] = argv[++i];
    }
  }
  return out;
}

/**
 * The value a reference holds right now, or "row_gone" when its row — or,
 * for users.face_images, that element of the array — no longer exists.
 */
export async function referenceValue(client, ref) {
  if (ref.column === FACE_IMAGES_COLUMN) {
    const res = await client.query(`SELECT face_images FROM users WHERE id = $1`, [ref.id]);
    const element = Array.isArray(res.rows[0]?.face_images) ? res.rows[0].face_images[ref.index] : undefined;
    return element == null ? "row_gone" : String(element);
  }
  const res = await client.query(`SELECT ${ref.column} AS value FROM ${ref.table} WHERE id = $1`, [ref.id]);
  if (res.rows.length === 0 || res.rows[0].value == null) return "row_gone";
  return String(res.rows[0].value);
}

/**
 * Sets one reference to `value`, on condition that it still holds
 * `expected`. Returns how many rows changed (0 when the row was changed or
 * removed meanwhile — then nothing is written).
 */
export async function setReference(client, ref, value, expected) {
  if (ref.column === FACE_IMAGES_COLUMN) {
    // The element of the JSONB array is addressed by its path; "jsonb ->> text"
    // would look for an object key and find nothing in an array.
    const res = await client.query(
      `UPDATE users
          SET face_images = jsonb_set(face_images, ARRAY[$1::text], to_jsonb($2::text))
        WHERE id = $3 AND face_images #>> ARRAY[$1::text] = $4`,
      [String(ref.index), value, ref.id, expected],
    );
    return res.rowCount;
  }
  const res = await client.query(
    `UPDATE ${ref.table} SET ${ref.column} = $1 WHERE id = $2 AND ${ref.column} = $3`,
    [value, ref.id, expected],
  );
  return res.rowCount;
}

export function sizeText(bytes) {
  if (bytes == null) return "unknown size";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
