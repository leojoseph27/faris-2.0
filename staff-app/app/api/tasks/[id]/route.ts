import { NextResponse } from "next/server";
import { getTaskWithDetails } from "@/lib/queries";
import { callerOwnsTask, resolveCaller } from "@/lib/staffAuth";
import { attachmentDto, audioDto, staffPhotoUrl } from "@/lib/mediaDto";

/** GET /api/tasks/[id] → task details (attachments + audio logs). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const caller = await resolveCaller();
  if (!caller.ok) return caller.response;
  const { id } = await params;
  const taskId = Number(id);
  if (!taskId || Number.isNaN(taskId)) {
    return NextResponse.json({ error: "Invalid task id." }, { status: 400 });
  }
  // Owner (staff session) or an Admin whose department reaches the task;
  // anybody else gets 404, which never reveals the task exists (Part 16).
  if (!(await callerOwnsTask(caller.caller, taskId))) {
    return NextResponse.json({ error: "Task not found." }, { status: 404 });
  }
  const details = await getTaskWithDetails(taskId);
  if (!details) {
    return NextResponse.json({ error: "Task not found." }, { status: 404 });
  }
  // Stored paths and storage URLs stay on the server: media is described by
  // authorised /api/media-source references (survive refreshes, work with
  // private storage, re-checked on every request).
  const { photo_path, ...task } = details.task;
  return NextResponse.json({
    task: { ...task, photoUrl: staffPhotoUrl(task.labor_id, photo_path) },
    attachments: details.attachments.map((a) => ({ ...attachmentDto(a), timestamp: a.timestamp })),
    audioLogs: details.audioLogs.map((a) => ({
      ...audioDto(a),
      timestamp: a.timestamp,
      rawTranscript: a.raw_transcript,
      englishTranslation: a.english_translation,
      arabicTranslation: a.arabic_translation,
    })),
  });
}
