"use client";

import { useRef, useState } from "react";
import AudioRecorder from "./AudioRecorder";
import MicrophonePermission from "./MicrophonePermission";

/**
 * Record button → microphone permission → recorder.
 *
 * MicrophonePermission reads the stored permission first (querying never
 * shows a prompt): granted goes straight to the recorder with no dialog;
 * denied opens the dialog on its blocked message; anything else shows the
 * explanation, and the native prompt appears only after "Allow Microphone".
 *
 * The recorder itself (AudioRecorder) is unchanged and still opens and
 * releases its own stream.
 */
export default function AudioRecorderGate({
  onSaveCapture,
  onDone,
  taskId,
  onProtection,
}: {
  onSaveCapture: (payload: { blob: Blob; duration: number; uploadId: string }) => void;
  onDone: () => void;
  /** The running task the recording belongs to (chunks persist per task). */
  taskId: number;
  /** Storage-protection warnings surfaced by the recorder (S2/C4). */
  onProtection?: (warnings: import("@/lib/pendingMedia").ProtectionWarning[]) => void;
}) {
  const [allowed, setAllowed] = useState(false);
  /** The parent passes a new inline callback on every render. */
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  if (allowed) return <AudioRecorder onSaveCapture={onSaveCapture} onDone={onDone} taskId={taskId} onProtection={onProtection} />;
  return (
    <MicrophonePermission
      onGranted={() => setAllowed(true)}
      onNotNow={() => onDoneRef.current()}
    />
  );
}
