import { expect, test } from "@playwright/test";
import type { APIRequestContext } from "@playwright/test";
import { LOCATION, SCRATCH_DB, STAFF, STAFF_DIR, STAFF_URL } from "./env";
import { exec, issueFaceToken, kuwaitToday, row, userIdByName } from "./db";
import { adminContext, anonymousContext, getJson, staffClient } from "./helpers";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

/**
 * The media route against real files on disk (disk mode), C2 of the
 * clarification list:
 *
 *   - it accepts one database reference and nothing else — a `url` parameter
 *     is 400, an unknown or malformed reference is 400, a reference that names
 *     no row is 404;
 *   - the caller must be the owner or an Admin who can reach the record:
 *     another staff member and another department's Admin get 404, so
 *     nothing reveals that the record exists;
 *   - what it serves is the stored file, with byte ranges.
 *
 * Test files are written to the local uploads directory (never anywhere
 * else) and removed at the end.
 */

const UPLOAD_DIR = path.join(STAFF_DIR, "public", "uploads");
const JPEG = Buffer.from(
  "ffd8ffe000104a46494600010100000100010000ffdb00430028171717171717171728282828282ff9f",
  "hex",
);
const MP4 = Buffer.alloc(64 * 1024, 7);

async function writeFile(name: string, bytes: Buffer): Promise<string> {
  await fs.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.writeFile(path.join(UPLOAD_DIR, name), bytes);
  return `/uploads/${name}`;
}

test.describe("media-source: reference only, authorised (C2, disk mode)", () => {
  let adminA: APIRequestContext;
  let adminB: APIRequestContext;
  let superadmin: APIRequestContext;
  let a1: number;
  let a2: number;
  let photoAttachment = 0;
  let videoAttachment = 0;
  let audioLog = 0;
  let a1Photo = "";
  let a2Photo = "";
  const files: string[] = [];
  let photoPath = "";
  let videoPath = "";
  let audioPath = "";
  let taskId = 0;

  test.beforeAll(async () => {
    adminA = await adminContext("adminA");
    adminB = await adminContext("adminB");
    superadmin = await adminContext("superadmin");
    a1 = await userIdByName(STAFF.a1);
    a2 = await userIdByName(STAFF.a2);

    // Leftovers of an interrupted earlier run (rows and files of this spec only).
    await exec(`DELETE FROM tasks WHERE task_number = 'media-e2e'`);
    for (const name of await fs.readdir(UPLOAD_DIR).catch(() => [] as string[])) {
      if (name.startsWith("tickets-e2e-")) await fs.unlink(path.join(UPLOAD_DIR, name)).catch(() => undefined);
    }

    // One ended task of A1 with a photo, a video and a recording. It has no
    // ticket (like every task that predates tickets), so this hook can be
    // repeated safely: Playwright re-runs beforeAll in a fresh worker after
    // a failed test.
    const task = await row<{ id: string }>(
      `INSERT INTO tasks (labor_id, status, start_location, end_location, start_time, end_time, task_number, department_id)
       SELECT $1, 'completed', '{"lat": 29.3, "lng": 47.9}', '{"lat": 29.3, "lng": 47.9}',
              now() - interval '3 hours', now() - interval '2 hours', 'media-e2e', department_id
       FROM users WHERE id = $1 RETURNING id::text AS id`,
      [a1],
    );
    taskId = Number(task!.id);

    const stamp = randomBytes(4).toString("hex");
    photoPath = await writeFile(`tickets-e2e-${stamp}-photo.jpg`, JPEG);
    videoPath = await writeFile(`tickets-e2e-${stamp}-video.mp4`, MP4);
    audioPath = await writeFile(`tickets-e2e-${stamp}-audio.webm`, MP4);
    files.push(`tickets-e2e-${stamp}-photo.jpg`, `tickets-e2e-${stamp}-video.mp4`, `tickets-e2e-${stamp}-audio.webm`);
    a1Photo = await writeFile(`tickets-e2e-${stamp}-a1-face.jpg`, JPEG);
    a2Photo = await writeFile(`tickets-e2e-${stamp}-a2-face.jpg`, JPEG);
    files.push(`tickets-e2e-${stamp}-a1-face.jpg`, `tickets-e2e-${stamp}-a2-face.jpg`);

    const attachments = await row<{ p: string; v: string }>(
      `WITH p AS (
         INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, $2, 'photo') RETURNING id
       ), v AS (
         INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, $3, 'video') RETURNING id
       )
       SELECT (SELECT id::text FROM p) AS p, (SELECT id::text FROM v) AS v`,
      [taskId, photoPath, videoPath],
    );
    const audio = await row<{ id: string }>(
      `INSERT INTO audio_logs (task_id, audio_file_path) VALUES ($1, $2) RETURNING id::text AS id`,
      [taskId, audioPath],
    );
    photoAttachment = Number(attachments!.p);
    videoAttachment = Number(attachments!.v);
    audioLog = Number(audio!.id);
    await exec(`UPDATE users SET photo_path = $2 WHERE id = $1`, [a1, a1Photo]);
    await exec(`UPDATE users SET photo_path = $2 WHERE id = $1`, [a2, a2Photo]);
  });

  test.afterAll(async () => {
    await exec(`UPDATE users SET photo_path = NULL WHERE id = ANY($1::int[])`, [[a1, a2]]);
    await exec(`DELETE FROM audio_logs WHERE task_id = $1`, [taskId]);
    await exec(`DELETE FROM attachments WHERE task_id = $1`, [taskId]);
    await exec(`DELETE FROM tasks WHERE id = $1`, [taskId]);
    for (const file of files) await fs.unlink(path.join(UPLOAD_DIR, file)).catch(() => undefined);
    await adminA.dispose();
    await adminB.dispose();
    await superadmin.dispose();
  });

  test("the reference is the only way in: no URL, no path, no arbitrary id", async () => {
    const anonymous = await anonymousContext();
    const owner = await staffClient(STAFF.a1);

    // A url parameter is refused, even for a signed-in owner and a valid ref.
    const withUrl = await owner.ctx.get("/api/media-source?ref=a" + photoAttachment + "&url=https%3A%2F%2Fexample.com%2Fx.jpg");
    expect(withUrl.status()).toBe(400);
    expect((await withUrl.json()).code).toBe("url_not_allowed");
    const onlyUrl = await owner.ctx.get("/api/media-source?url=https%3A%2F%2Fexample.com%2Fx.jpg");
    expect(onlyUrl.status()).toBe(400);
    const localhostUrl = await owner.ctx.get("/api/media-source?url=http%3A%2F%2Flocalhost%3A3302%2Fapi%2Fhealth");
    expect(localhostUrl.status()).toBe(400);

    // No reference, a malformed one, a path or a traversal attempt: 400.
    for (const query of ["", "?ref=", "?ref=abc", "?ref=a", "?ref=a0", "?ref=a-1", "?ref=a1e3", "?ref=a1%2F..%2F..%2F.env.local", "?ref=" + encodeURIComponent(photoPath), "?ref=%2Fuploads%2Fx.jpg", "?ref=https%3A%2F%2Fexample.com%2Fx.jpg", "?path=" + encodeURIComponent(photoPath), "?file=" + encodeURIComponent(photoPath), "?src=" + encodeURIComponent(photoPath)]) {
      const res = await owner.ctx.get("/api/media-source" + query);
      expect(res.status(), query || "(no query)").toBe(400);
    }

    // Without a session even a valid reference is refused.
    const anonymousValid = await anonymous.get(`/api/media-source?ref=a${photoAttachment}`);
    expect(anonymousValid.status()).toBe(401);
    await anonymous.dispose();

    // A reference that names no row is 404 (ids of different kinds are
    // independent sequences, so only ids that cannot exist are used here).
    for (const ref of [`a${2 ** 30}`, `o${photoAttachment}`, `l${2 ** 30}`, `p${2 ** 30}`, `p${a1 + 100000}`]) {
      const res = await owner.ctx.get(`/api/media-source?ref=${ref}`);
      expect(res.status(), ref).toBe(404);
    }
    await owner.ctx.dispose();
  });

  test("the owner, the department's Admin and the Superadmin can read; nobody else", async () => {
    const owner = await staffClient(STAFF.a1);
    const stranger = await staffClient(STAFF.a2);
    const refs = [`a${photoAttachment}`, `a${videoAttachment}`, `l${audioLog}`];

    for (const ref of refs) {
      // Another staff member: 404 — the record does not exist for them.
      const foreign = await stranger.ctx.get(`/api/media-source?ref=${ref}`);
      expect(foreign.status(), ref).toBe(404);
      // Another department's Admin: 404 as well.
      const otherDept = await adminB.get(`/api/media-source?ref=${ref}`);
      expect(otherDept.status(), ref).toBe(404);
      // Owner, own department's Admin, Superadmin: 200.
      expect((await owner.ctx.get(`/api/media-source?ref=${ref}`)).status(), ref).toBe(200);
      expect((await adminA.get(`/api/media-source?ref=${ref}`)).status(), ref).toBe(200);
      expect((await superadmin.get(`/api/media-source?ref=${ref}`)).status(), ref).toBe(200);
    }

    // Face photos: the member themself, or an Admin who can reach the member.
    expect((await owner.ctx.get(`/api/media-source?ref=p${a1}`)).status()).toBe(200);
    expect((await stranger.ctx.get(`/api/media-source?ref=p${a1}`)).status()).toBe(404);
    expect((await adminA.get(`/api/media-source?ref=p${a1}`)).status()).toBe(200);
    expect((await adminB.get(`/api/media-source?ref=p${a1}`)).status()).toBe(404);
    expect((await superadmin.get(`/api/media-source?ref=p${a1}`)).status()).toBe(200);
    // A Department Admin cannot read another department's face photo.
    const b1 = await userIdByName(STAFF.b1);
    await exec(`UPDATE users SET photo_path = $2 WHERE id = $1`, [b1, a2Photo]);
    try {
      expect((await adminB.get(`/api/media-source?ref=p${b1}`)).status()).toBe(200);
      expect((await adminA.get(`/api/media-source?ref=p${b1}`)).status()).toBe(404);
    } finally {
      await exec(`UPDATE users SET photo_path = NULL WHERE id = $1`, [b1]);
    }

    // A management session alone is not a staff session: staff endpoints stay closed to it.
    const session = await adminA.get("/api/staff/session");
    expect(session.status()).toBe(401);
    const start = await adminA.post(`/api/staff/tickets/1/start`, { data: { token: (await issueFaceToken(a1, "task_start")), location: LOCATION, expectedRevision: 1 } });
    expect(start.status()).toBe(401);

    await owner.ctx.dispose();
    await stranger.ctx.dispose();
  });

  test("what is served is the stored file, byte-exact, with ranges and a private cache", async () => {
    const owner = await staffClient(STAFF.a1);

    const photo = await owner.ctx.get(`/api/media-source?ref=a${photoAttachment}`);
    expect(photo.status()).toBe(200);
    expect(photo.headers()["content-type"]).toBe("image/jpeg");
    expect(photo.headers()["cache-control"]).toContain("private");
    expect(photo.headers()["content-disposition"]).toBe("inline");
    expect(Buffer.from(await photo.body())).toEqual(JPEG);

    const video = await owner.ctx.get(`/api/media-source?ref=a${videoAttachment}`);
    expect(video.status()).toBe(200);
    expect(video.headers()["content-type"]).toBe("video/mp4");
    expect(video.headers()["accept-ranges"]).toBe("bytes");
    expect((await video.body()).length).toBe(MP4.length);

    // A range request returns exactly that slice.
    const slice = await owner.ctx.get(`/api/media-source?ref=a${videoAttachment}`, { headers: { Range: "bytes=100-199" } });
    expect(slice.status()).toBe(206);
    expect(slice.headers()["content-range"]).toBe(`bytes 100-199/${MP4.length}`);
    // The development server streams with chunked encoding and may omit the
    // length; when present it must be right, and the body is always exact.
    expect(slice.headers()["content-length"] ?? "100").toBe("100");
    expect(Buffer.from(await slice.body())).toEqual(MP4.subarray(100, 200));

    const tail = await owner.ctx.get(`/api/media-source?ref=a${videoAttachment}`, { headers: { Range: "bytes=-16" } });
    expect(tail.status()).toBe(206);
    expect((await tail.body()).length).toBe(16);

    const beyond = await owner.ctx.get(`/api/media-source?ref=a${videoAttachment}`, { headers: { Range: `bytes=${MP4.length + 10}-` } });
    expect(beyond.status()).toBe(416);

    const audio = await owner.ctx.get(`/api/media-source?ref=l${audioLog}`);
    expect(audio.status()).toBe(200);
    expect(audio.headers()["content-type"]).toBe("audio/webm");

    // Downloading never echoes the stored path.
    const download = await owner.ctx.get(`/api/media-source?ref=a${photoAttachment}&download=1`);
    expect(download.headers()["content-disposition"]).toBe(`attachment; filename="attachment-${photoAttachment}.jpg"`);
    expect(download.headers()["content-disposition"]).not.toContain("/uploads/");

    // The response never carries a storage path either.
    const session = await getJson(owner.ctx, "/api/staff/session");
    expect(JSON.stringify(session.body)).not.toContain("/uploads/");
    await owner.ctx.dispose();
  });

  test("a stored value outside the uploads directory is never served", async () => {
    const owner = await staffClient(STAFF.a1);
    const taskId = await row<{ id: string }>(`SELECT t.id::text AS id FROM tasks t WHERE t.labor_id = $1 ORDER BY t.id DESC LIMIT 1`, [a1]);
    const outside = await row<{ id: string }>(
      `INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, $2, 'photo') RETURNING id::text AS id`,
      [Number(taskId!.id), "../../.env.local"],
    );
    const traversal = await row<{ id: string }>(
      `INSERT INTO attachments (task_id, file_path, file_type) VALUES ($1, $2, 'photo') RETURNING id::text AS id`,
      [Number(taskId!.id), `/uploads/../../.env.local`],
    );
    try {
      for (const id of [outside!.id, traversal!.id]) {
        const res = await owner.ctx.get(`/api/media-source?ref=a${id}`);
        expect(res.status()).toBe(404);
        expect(await res.text()).not.toContain("DATABASE_URL");
      }
    } finally {
      await exec(`DELETE FROM attachments WHERE id = ANY($1::int[])`, [[Number(outside!.id), Number(traversal!.id)]]);
      await owner.ctx.dispose();
    }
  });

  test("the scratch database is the only one these tests touch", async () => {
    const name = await row<{ name: string }>(`SELECT current_database() AS name`);
    expect(name!.name).toBe(SCRATCH_DB);
    // A token hash is never stored in clear.
    const token = await issueFaceToken(a2, "check_in");
    const stored = await row<{ token_hash: string }>(`SELECT token_hash FROM staff_face_verifications WHERE token_hash = $1`, [
      createHash("sha256").update(token, "utf8").digest("hex"),
    ]);
    expect(stored!.token_hash).toHaveLength(64);
    expect(stored!.token_hash).not.toContain(token);
  });
});
