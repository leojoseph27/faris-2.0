import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { fmtClock } from "@/lib/time";
import {
  TASK_DEPARTMENT_SQL,
  resolveAdmin,
  resolveDepartmentScope,
} from "@/lib/adminGuard";
import {
  OFFLINE_THRESHOLD_SECS,
  detectExpiredHeartbeats,
} from "@/lib/heartbeat";
import { attachmentDto, audioDto, staffPhotoUrl } from "@/lib/mediaDto";

/**
 * Admin API — all tasks with their complete collected data, shaped for
 * the desktop admin dashboard (blk-users and admin-app share this).
 *
 * Everything the staff app actually collects is returned:
 * registered name + face photo, start/end timestamps and GPS, duration,
 * photos/videos (with durations), every audio recording with its verbatim
 * transcript + English/Arabic translations, and the stored consolidated
 * AI report (English + Arabic). No invented fields.
 *
 * Department isolation is enforced HERE, in SQL: a Department Admin only
 * ever receives tasks of their own department, regardless of any
 * ?departmentId= the client sends (another department → 403). The
 * Superadmin receives every department, or one with ?departmentId=. Each
 * report carries the department it was started under, so attachments,
 * recordings, transcriptions and translations follow the same scope.
 */

function fmtDuration(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** Maps stored section ids onto the admin dashboard's icon set. */
function iconFor(id: string): string {
  if (id.includes("summar")) return "summary";
  if (id.includes("work") || id.includes("perform")) return "work";
  if (id.includes("observ")) return "observations";
  if (id.includes("issue") || id.includes("concern") || id.includes("warn")) return "warning";
  if (id.includes("action") || id.includes("recommend")) return "action";
  return "notes";
}

export async function GET(request: Request) {
  // Management roles only (replaces the old Edge middleware guard).
  const auth = await resolveAdmin();
  if (!auth.ok) return auth.response;
  const scoped = await resolveDepartmentScope(
    auth.admin,
    new URL(request.url).searchParams.get("departmentId"),
  );
  if (!scoped.ok) return scoped.response;
  const { scope } = scoped;

  try {
    // Detect expired heartbeats BEFORE fetching report data, so offline
    // periods are recorded (server-side) as part of this poll. A failure
    // here must not silently return stale connectivity data.
    // The task list itself does not depend on the events written here, so
    // both start together; the connectivity events (read further below,
    // after both finish) still include anything recorded by this poll.
    const heartbeatCheck = detectExpiredHeartbeats();

    // A task's department is the one it was started under (stamped at
    // start); the member's current department is only the fallback for rows
    // that predate migration 007. Historical reports therefore never follow
    // a member who is moved to another department.
    const taskQuery = pool.query(
      `SELECT t.id, t.status, t.start_time, t.end_time,
              t.start_location, t.end_location, t.last_heartbeat_at,
              t.task_number, t.ended_by_admin_id,
              EXISTS (SELECT 1 FROM ai_reports ar WHERE ar.task_id = t.id) AS has_report,
              tt.id AS ticket_id, tt.seq AS ticket_seq, tt.description AS ticket_description,
              tt.scheduled_start AS ticket_scheduled_start, tt.scheduled_end AS ticket_scheduled_end,
              tt.status AS ticket_status,
              u.id AS user_id, u.name AS user_name, u.photo_path,
              d.id AS department_id, d.name AS department_name
       FROM tasks t JOIN users u ON u.id = t.labor_id
       LEFT JOIN departments d ON d.id = ${TASK_DEPARTMENT_SQL}
       LEFT JOIN task_tickets tt ON tt.id = t.ticket_id
       WHERE true${scope.all ? "" : ` AND ${TASK_DEPARTMENT_SQL} = $1`}
       ORDER BY t.start_time DESC`,
      scope.all ? [] : [scope.departmentId],
    );
    const [, taskRes] = await Promise.all([heartbeatCheck, taskQuery]);

    // Batched: fetch ALL child rows for every task in one round-trip each
    // (the DB is remote — per-task queries made this endpoint take
    // minutes with dozens of tasks).
    const ids = taskRes.rows.map((r) => r.id as number);
    // The five child reads are independent of each other: send them
    // together, so the remote database costs one round trip, not five.
    const none = Promise.resolve({ rows: [] as any[] });
    const [attRes, audRes, procRes, aiRes, connRes] = await Promise.all([
      ids.length
        ? pool.query(
            `SELECT id, task_id, file_path, optimized_path, file_type, duration_secs FROM attachments
             WHERE task_id = ANY($1) ORDER BY id`,
            [ids],
          )
        : none,
      ids.length
        ? pool.query(
            `SELECT id, task_id, audio_file_path, duration_secs, raw_transcript,
                    english_translation, arabic_translation
             FROM audio_logs WHERE task_id = ANY($1) ORDER BY id`,
            [ids],
          )
        : none,
      ids.length
        ? pool.query(
            `SELECT audio_log_id, status, stage, original_transcript, stt_provider, detected_language,
                    language_confidence, multi_language, transcript_en, transcript_ar,
                    report_en, report_ar, mock, error, created_at, updated_at, stt_provider
             FROM audio_processing WHERE task_id = ANY($1)`,
            [ids],
          )
        : none,
      ids.length
        ? pool.query(`SELECT task_id, report_en, report_ar FROM ai_reports WHERE task_id = ANY($1)`, [ids])
        : none,
      ids.length
        ? pool.query(
            `SELECT id, task_id, event, offline_since, duration_secs, detected_at
             FROM task_connectivity_events WHERE task_id = ANY($1) ORDER BY id`,
            [ids],
          )
        : none,
    ]);
    const procByLog = new Map<number, (typeof procRes.rows)[number]>();
    for (const r of procRes.rows) procByLog.set(r.audio_log_id, r);

    const attByTask = new Map<number, typeof attRes.rows>();
    for (const a of attRes.rows) {
      (attByTask.get(a.task_id) ?? attByTask.set(a.task_id, []).get(a.task_id)!).push(a);
    }
    const audByTask = new Map<number, typeof audRes.rows>();
    for (const a of audRes.rows) {
      (audByTask.get(a.task_id) ?? audByTask.set(a.task_id, []).get(a.task_id)!).push(a);
    }
    const aiByTask = new Map<number, (typeof aiRes.rows)[number]>();
    for (const a of aiRes.rows) aiByTask.set(a.task_id, a);
    const connByTask = new Map<number, typeof connRes.rows>();
    for (const c of connRes.rows) {
      (connByTask.get(c.task_id) ?? connByTask.set(c.task_id, []).get(c.task_id)!).push(c);
    }

    const reports = [];
    for (const row of taskRes.rows) {
      const taskId = row.id as number;
      const startedAt = new Date(row.start_time).toISOString();
      const endedAt = row.end_time ? new Date(row.end_time).toISOString() : null;
      const durationSec = Math.max(
        0,
        Math.round(
          ((endedAt ? new Date(endedAt).getTime() : Date.now()) -
            new Date(startedAt).getTime()) / 1000,
        ),
      );
      const taskAtts = attByTask.get(taskId) ?? [];
      const taskAud = audByTask.get(taskId) ?? [];
      const taskAi = aiByTask.get(taskId);

      // Connectivity: live status is derived from last_heartbeat_at.
      // NULL means the device never checked in — never counted offline.
      // Open offline periods compute duration against the current time;
      // closed periods use the stored duration_secs (offline_since →
      // reconnect heartbeat, independent of detection timing).
      const lastHeartbeatAt = row.last_heartbeat_at
        ? new Date(row.last_heartbeat_at).toISOString()
        : null;
      const isOffline =
        row.status === "active" &&
        lastHeartbeatAt !== null &&
        (Date.now() - new Date(lastHeartbeatAt).getTime()) / 1000 >
          OFFLINE_THRESHOLD_SECS;
      const offlineForSecs = isOffline
        ? Math.max(
            0,
            Math.round((Date.now() - new Date(lastHeartbeatAt!).getTime()) / 1000),
          )
        : 0;

      reports.push({
        id: `task-${taskId}`,
        isAssignment: false,
        hasReport: Boolean(row.has_report),
        ticketId: row.ticket_id == null ? null : Number(row.ticket_id),
        ticketSeq: row.ticket_seq == null ? null : Number(row.ticket_seq),
        description: (row.ticket_description as string | null) ?? null,
        scheduledStart: row.ticket_scheduled_start
          ? new Date(row.ticket_scheduled_start).toISOString()
          : null,
        scheduledEnd: row.ticket_scheduled_end
          ? new Date(row.ticket_scheduled_end).toISOString()
          : null,
        ticketStatus: (row.ticket_status as string | null) ?? null,
        staffId: row.user_id,
        staffName: row.user_name,
        // Media is described by authorised references, never by a stored
        // path or a (private) storage URL the browser could not load.
        staffPhoto: staffPhotoUrl(row.user_id, row.photo_path),
        // Department the task was started under (Superadmin view/filter).
        departmentId: row.department_id == null ? null : Number(row.department_id),
        departmentName: row.department_name == null ? null : String(row.department_name),
        startedAt,
        endedAt,
        durationSec,
        status: row.status,
        taskNumber: (row.task_number as string | null) ?? null,
        // The Superadmin ended this task from the dashboard (no end location).
        endedByAdmin: row.ended_by_admin_id != null,
        lastHeartbeatAt,
        isOffline,
        offlineForSecs,
        connectivityEvents: (connByTask.get(taskId) ?? []).map((c) => {
          const offlineSince = c.offline_since
            ? new Date(c.offline_since).toISOString()
            : null;
          const closed = c.event === "came_online";
          return {
            event: c.event,
            offlineSince,
            // Closed: stored gap. Open: live against the current time.
            durationSecs: closed
              ? (c.duration_secs ?? 0)
              : offlineSince
                ? Math.max(
                    0,
                    Math.round((Date.now() - new Date(offlineSince).getTime()) / 1000),
                  )
                : 0,
            detectedAt: new Date(c.detected_at).toISOString(),
          };
        }),
        startLocation: {
          ...(row.start_location as { lat: number; lng: number }),
          time: fmtClock(startedAt),
        },
        endLocation: row.end_location
          ? {
              ...(row.end_location as { lat: number; lng: number }),
              time: endedAt ? fmtClock(endedAt) : "",
            }
          : null,
        media: taskAtts.map((a) => {
          const dto = attachmentDto(a);
          return { ...dto, id: `m${a.id}`, attachmentId: Number(a.id) };
        }),
        audio: taskAud.map((a, i) => {
          const proc = procByLog.get(a.id);
          const dto = audioDto(a);
          return {
            id: `a${a.id}`,
            name: `Audio ${i + 1}`,
            durationSec: a.duration_secs ?? 0,
            url: dto.url,
            downloadUrl: dto.downloadUrl,
            mime: dto.mime,
            originalTranscript: proc?.original_transcript ?? a.raw_transcript,
            transcriptEn: proc?.transcript_en ?? a.english_translation,
            transcriptAr: proc?.transcript_ar ?? a.arabic_translation,
            processing: proc
              ? {
                  audioLogId: a.id,
                  status: proc.status,
                  stage: proc.stage,
                  detectedLanguage: proc.detected_language,
                  sttProvider: proc.stt_provider,
                  languageConfidence: proc.language_confidence,
                  multiLanguage: proc.multi_language,
                  reportEn: proc.report_en,
                  reportAr: proc.report_ar,
                  mock: proc.mock,
                  error: proc.error,
                  updatedAt: proc.updated_at,
                }
              : null,
          };
        }),
        aiSections: taskAi
          ? (taskAi.report_en as Array<Record<string, unknown>>).map((s) => ({
              id: String(s.id ?? "section"),
              icon: iconFor(String(s.id ?? "")),
              titleEn: String(s.titleEn ?? ""),
              titleAr: String(s.titleAr ?? ""),
              bodyEn: s.bodyEn as string | undefined,
              bodyAr: s.bodyAr as string | undefined,
              bulletsEn: s.bulletsEn as string[] | undefined,
              bulletsAr: s.bulletsAr as string[] | undefined,
            }))
          : [],
      });
    }

    // Assigned tickets with no work session yet (scheduled / delayed /
    // overdue / cancelled, never started). Emitted in the same shape so the
    // dashboard can list them alongside executed tasks — an assignment is
    // not hidden just because no report exists for it. The ticket's own
    // department_id scopes it (same isolation rules as the session query);
    // tickets already linked to a task are skipped (their task row carries
    // them, including historical sessions whose ticket was later cancelled).
    const ticketRes = await pool.query(
      `SELECT tt.id, tt.seq, tt.description, tt.scheduled_start, tt.scheduled_end, tt.status,
              tt.department_id, d.name AS department_name,
              u.id AS user_id, u.name AS user_name, u.photo_path
       FROM task_tickets tt
       JOIN users u ON u.id = tt.staff_id
       LEFT JOIN departments d ON d.id = tt.department_id
       WHERE NOT EXISTS (SELECT 1 FROM tasks k WHERE k.ticket_id = tt.id)
         ${scope.all ? "" : " AND tt.department_id = $1"}
       ORDER BY tt.scheduled_start DESC`,
      scope.all ? [] : [scope.departmentId],
    );
    for (const row of ticketRes.rows) {
      const scheduledStart = new Date(row.scheduled_start).toISOString();
      reports.push({
        id: `ticket-${row.id}`,
        isAssignment: true,
        hasReport: false,
        ticketId: Number(row.id),
        ticketSeq: Number(row.seq),
        description: String(row.description ?? ""),
        scheduledStart,
        scheduledEnd: new Date(row.scheduled_end).toISOString(),
        ticketStatus: String(row.status ?? "scheduled"),
        staffId: row.user_id,
        staffName: row.user_name,
        // Media is described by authorised references, never by a stored
        // path or a (private) storage URL the browser could not load.
        staffPhoto: staffPhotoUrl(row.user_id, row.photo_path),
        departmentId: row.department_id == null ? null : Number(row.department_id),
        departmentName: row.department_name == null ? null : String(row.department_name),
        // Timelines: an assignment has no actual start/end yet — the
        // scheduled window stands in so grouping and date filtering work.
        startedAt: scheduledStart,
        endedAt: null,
        durationSec: 0,
        status: "active" as const,
        endedByAdmin: false,
        taskNumber: null,
        lastHeartbeatAt: null,
        isOffline: false,
        offlineForSecs: 0,
        connectivityEvents: [],
        startLocation: { lat: 0, lng: 0, time: "" },
        endLocation: null,
        media: [],
        audio: [],
        aiSections: [],
      });
    }

    return NextResponse.json({ reports, durationFmt: fmtDuration(0) === "00:00" ? "mmss" : "hms" });
  } catch (e) {
    console.error("[admin/tasks] failed:", e);
    return NextResponse.json({ error: "Failed to load tasks." }, { status: 500 });
  }
}
