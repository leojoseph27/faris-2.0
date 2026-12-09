import pool from "@/lib/db";

export interface TaskRow {
  id: number;
  labor_id: number;
  status: "active" | "completed";
  start_location: { lat: number; lng: number };
  end_location: { lat: number; lng: number } | null;
  start_time: string;
  end_time: string | null;
  user_name: string;
  photo_path: string | null;
}

export interface AttachmentRow {
  id: number;
  file_path: string;
  optimized_path: string | null;
  file_type: string;
  duration_secs: number | null;
  timestamp: string;
}

export interface AudioLogRow {
  id: number;
  audio_file_path: string;
  duration_secs: number | null;
  raw_transcript: string;
  english_translation: string;
  arabic_translation: string;
  timestamp: string;
}

export async function getTasks(): Promise<TaskRow[]> {
  const res = await pool.query(
    `SELECT t.id, t.labor_id, t.status, t.start_location, t.end_location,
            t.start_time, t.end_time, u.name AS user_name, u.photo_path
     FROM tasks t JOIN users u ON u.id = t.labor_id
     ORDER BY t.start_time DESC`,
  );
  return res.rows as TaskRow[];
}

export async function getTaskWithDetails(taskId: number): Promise<{
  task: TaskRow;
  attachments: AttachmentRow[];
  audioLogs: AudioLogRow[];
} | null> {
  const tasks = await pool.query(
    `SELECT t.id, t.labor_id, t.status, t.start_location, t.end_location,
            t.start_time, t.end_time, u.name AS user_name, u.photo_path
     FROM tasks t JOIN users u ON u.id = t.labor_id WHERE t.id = $1`,
    [taskId],
  );
  if (tasks.rows.length === 0) return null;

  const attachments = await pool.query(
    `SELECT id, file_path, optimized_path, file_type, duration_secs, timestamp FROM attachments
     WHERE task_id = $1 ORDER BY timestamp`,
    [taskId],
  );
  const audioLogs = await pool.query(
    `SELECT id, audio_file_path, duration_secs, raw_transcript, english_translation,
            arabic_translation, timestamp FROM audio_logs
     WHERE task_id = $1 ORDER BY timestamp`,
    [taskId],
  );

  return {
    task: tasks.rows[0] as TaskRow,
    attachments: attachments.rows as AttachmentRow[],
    audioLogs: audioLogs.rows as AudioLogRow[],
  };
}
