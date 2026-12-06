"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, CircleAlert, Loader2, Trash2, TriangleAlert } from "lucide-react";
import { useAdminShell } from "@/components/AdminShell";
import {
  Btn,
  Field,
  Modal,
  ModalHeader,
  Notice,
  inputClass,
} from "@/components/super/SuperUI";
import {
  ApiError,
  archiveDepartment,
  createDepartment,
  fetchArchivePreview,
  restoreDepartment,
  updateDepartment,
  type ArchivePreview,
  type ArchiveSummary,
  type Department,
} from "@/lib/api";

/** Create or edit a department. The name must be unique. */
export function DepartmentFormDialog({
  department,
  onClose,
  onSaved,
}: {
  /** null = create a new department. */
  department: Department | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [name, setName] = useState(department?.name ?? "");
  const [description, setDescription] = useState(department?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Department name is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (department) {
        await updateDepartment(department.id, { name: trimmed, description: description.trim() });
        onSaved(`"${trimmed}" was updated.`);
      } else {
        await createDepartment({ name: trimmed, description: description.trim() });
        onSaved(`"${trimmed.replace(/\s+/g, " ")}" was created.`);
      }
    } catch (err) {
      // "Department already exists." comes straight from the backend.
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={department ? "Edit department" : "New department"} onClose={onClose} busy={busy}>
      <ModalHeader
        title={department ? "Edit department" : "New department"}
        onClose={onClose}
        busy={busy}
      />
      <form onSubmit={submit} className="mt-[20px] space-y-[16px]">
        <Field label="Department name" htmlFor="department-name" error={error}>
          <input
            id="department-name"
            data-testid="department-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Sales"
            maxLength={120}
            autoFocus
            className={inputClass}
          />
        </Field>
        <Field
          label="Description"
          htmlFor="department-description"
          optional
          hint="What this department does — shown only here."
        >
          <textarea
            id="department-description"
            data-testid="department-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            maxLength={1000}
            className="w-full rounded-[12px] border border-[#D8DCE8] bg-white px-[14px] py-[11px] text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
        </Field>
        {department && (
          <p className="text-[13px] leading-relaxed text-charcoal/55">
            Renaming updates the department everywhere. Existing staff accounts, face
            registrations and historical reports are not affected.
          </p>
        )}
        <div className="flex gap-[10px] pt-[4px]">
          <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
            Cancel
          </Btn>
          <Btn type="submit" busy={busy} className="flex-1">
            {department ? "Save changes" : "Create department"}
          </Btn>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Department deletion — two mandatory steps.
 *
 *   1. A warning naming the department and spelling out what happens to its
 *      Admins, Staff and historical data. Cancel / Continue.
 *   2. The Superadmin must type exactly "I want to delete {name}". Delete
 *      stays disabled until it matches (only surrounding spaces are
 *      ignored). The same phrase is verified again on the server.
 *
 * The department is archived, never erased: reports, recordings and
 * transcriptions stay attached to it and remain available in Reports.
 * Members are never moved silently — if any are still in the department,
 * the Superadmin either moves them all to another active department here, or
 * leaves them and reassigns them later.
 */
export function DeleteDepartmentDialog({
  department,
  onClose,
  onDone,
}: {
  department: Department;
  onClose: () => void;
  onDone: (summary: ArchiveSummary) => void;
}) {
  const { departments, refreshDepartments } = useAdminShell();
  const [step, setStep] = useState<1 | 2>(1);
  const [preview, setPreview] = useState<ArchivePreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [phrase, setPhrase] = useState("");
  const [moveTo, setMoveTo] = useState<string>("keep");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // What (and who) is still inside the department — loaded fresh every time.
  useEffect(() => {
    let cancelled = false;
    fetchArchivePreview(department.id)
      .then((p) => {
        if (!cancelled) setPreview(p);
      })
      .catch(() => {
        if (!cancelled) setPreviewError("Could not load the department's details. Close and try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [department.id]);

  const expected = `I want to delete ${department.name}`;
  // Only leading/trailing spaces are ignored; everything else must be exact.
  const matches = phrase.trim() === expected;
  const admins = preview?.admins ?? [];
  const staff = preview?.staff ?? [];
  const hasMembers = admins.length > 0 || staff.length > 0;
  const targets = departments.filter((d) => d.status === "active" && d.id !== department.id);

  async function submit() {
    if (!matches) return;
    setBusy(true);
    setError(null);
    try {
      const summary = await archiveDepartment(
        department.id,
        phrase.trim(),
        moveTo === "keep" ? null : Number(moveTo),
      );
      await refreshDepartments();
      onDone(summary);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label="Delete department" onClose={onClose} busy={busy} wide>
      {step === 1 ? (
        <>
          <ModalHeader title="Delete department?" onClose={onClose} />
          <div className="mt-[18px] rounded-[16px] border border-[#F3C2C2] bg-[#FDEEEE] p-[16px]">
            <p className="flex items-start gap-[10px] text-[15px] font-semibold leading-relaxed text-[#B42318]">
              <TriangleAlert className="mt-[2px] h-[19px] w-[19px] shrink-0" strokeWidth={2.2} />
              <span>
                You are about to delete{" "}
                <span data-testid="delete-target-name" className="font-bold">
                  {department.name}
                </span>
                . This cannot be undone from this screen.
              </span>
            </p>
          </div>

          <div className="mt-[16px] space-y-[12px] text-[15px] leading-relaxed text-charcoal">
            <div>
              <p className="font-bold">Who is affected</p>
              {previewError ? (
                <Notice tone="error">{previewError}</Notice>
              ) : !preview ? (
                <p className="mt-[4px] flex items-center gap-2 text-[14px] text-charcoal/55">
                  <Loader2 className="h-[16px] w-[16px] animate-spin" /> Checking the department…
                </p>
              ) : (
                <ul className="mt-[6px] space-y-[6px] text-[14px]">
                  <li>
                    <span className="font-semibold text-charcoal">{admins.length}</span>{" "}
                    {admins.length === 1 ? "Admin" : "Admins"}
                    {admins.length > 0 && (
                      <span className="text-charcoal/65">
                        {" "}
                        — {admins.map((a) => a.email).join(", ")}
                      </span>
                    )}
                  </li>
                  <li>
                    <span className="font-semibold text-charcoal">{staff.length}</span>{" "}
                    {staff.length === 1 ? "Staff member" : "Staff members"}
                    {staff.length > 0 && (
                      <span className="text-charcoal/65">
                        {" "}
                        — {staff.slice(0, 4).map((s) => s.name).join(", ")}
                        {staff.length > 4 ? ` +${staff.length - 4} more` : ""}
                      </span>
                    )}
                  </li>
                  <li>
                    <span className="font-semibold text-charcoal">{preview.tasksActive}</span>{" "}
                    {preview.tasksActive === 1 ? "task" : "tasks"} in progress
                  </li>
                </ul>
              )}
            </div>

            <div>
              <p className="font-bold">What happens next</p>
              <ul className="mt-[6px] list-disc space-y-[6px] pl-[20px] text-[14px] text-charcoal/80">
                <li>
                  <span className="font-semibold">{department.name}</span> will no longer be
                  available for normal assignment — no Admin or Staff member can be added to it.
                </li>
                <li>
                  Its Admins will no longer be able to access this department. Its Staff members
                  will not be able to start new tasks. A task already in progress can still be
                  finished.
                </li>
                <li>
                  <span className="font-semibold">Historical data is kept.</span> Existing reports,
                  task records, audio recordings, videos, images, transcriptions and translations
                  stay attached to this department and remain available to you under Reports.
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-[20px] flex gap-[10px]">
            <Btn variant="secondary" onClick={onClose} className="flex-1">
              Cancel
            </Btn>
            <Btn
              variant="dangerOutline"
              icon={<Trash2 className="h-[18px] w-[18px]" strokeWidth={2.2} />}
              onClick={() => setStep(2)}
              disabled={!preview && !previewError}
              className="flex-1"
              data-testid="delete-continue"
            >
              Continue
            </Btn>
          </div>
        </>
      ) : (
        <>
          <ModalHeader title="Confirm deletion" onClose={onClose} busy={busy} />
          <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
            To confirm, type exactly:
          </p>
          <p className="mt-[8px] select-all rounded-[12px] border border-[#E4E6F0] bg-[#F7F8FC] px-[14px] py-[11px] text-[15px] font-bold break-words text-charcoal">
            {expected}
          </p>
          <div className="mt-[14px]">
            <Field
              label="Confirmation phrase"
              htmlFor="delete-phrase"
              error={error}
              hint={
                matches
                  ? "The phrase matches — the department can now be deleted."
                  : "Only spaces at the start or end are ignored. Case must match."
              }
            >
              <input
                id="delete-phrase"
                data-testid="delete-phrase"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                autoFocus
                autoComplete="off"
                className={`${inputClass} font-mono text-[14px]`}
              />
            </Field>
          </div>

          {hasMembers && (
            <div className="mt-[16px] rounded-[16px] border border-[#E7E9F1] bg-[#F7F8FC] p-[16px]">
              <p className="text-[15px] font-bold text-charcoal">
                {admins.length + staff.length} {admins.length + staff.length === 1 ? "member remains" : "members remain"} in this department
              </p>
              <p className="mt-[4px] text-[13px] leading-relaxed text-charcoal/60">
                They are never moved or deleted without your say-so. Choose what should happen to
                them, or leave them and reassign them later from Admins and Staff.
              </p>
              <div className="mt-[12px] space-y-[8px] text-[14px] font-semibold text-charcoal">
                <label className="flex cursor-pointer items-center gap-[10px]">
                  <input
                    type="radio"
                    name="delete-members"
                    checked={moveTo === "keep"}
                    onChange={() => setMoveTo("keep")}
                    className="h-[16px] w-[16px] accent-[#7C5CFF]"
                  />
                  Leave them in the deleted department{hasMembers ? " (they lose access until reassigned)" : ""}
                </label>
                <label className={`flex items-center gap-[10px] ${targets.length ? "cursor-pointer" : "cursor-not-allowed opacity-55"}`}>
                  <input
                    type="radio"
                    name="delete-members"
                    checked={moveTo !== "keep"}
                    disabled={!targets.length}
                    onChange={() => moveTo === "keep" && setMoveTo(String(targets[0]?.id ?? "keep"))}
                    className="h-[16px] w-[16px] accent-[#7C5CFF]"
                  />
                  <span className="flex min-w-0 flex-wrap items-center gap-[8px]">
                    Move all of them to
                    <select
                      aria-label="Move members to department"
                      data-testid="move-members-to"
                      disabled={!targets.length}
                      value={moveTo === "keep" ? "" : moveTo}
                      onChange={(e) => setMoveTo(e.target.value)}
                      className="h-[38px] min-w-0 rounded-[10px] border border-[#D8DCE8] bg-white px-[10px] text-[14px] font-semibold text-charcoal focus:outline-none focus:ring-2 focus:ring-accent/40"
                    >
                      <option value="">{targets.length ? "choose a department" : "no other active department"}</option>
                      {targets.map((d) => (
                        <option key={d.id} value={String(d.id)}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </span>
                </label>
              </div>
            </div>
          )}

          <div className="mt-[20px] flex gap-[10px]">
            <Btn
              variant="secondary"
              onClick={() => {
                setStep(1);
                setError(null);
              }}
              disabled={busy}
              icon={<ArrowLeft className="h-[18px] w-[18px]" strokeWidth={2.2} />}
            >
              Back
            </Btn>
            <Btn
              variant="danger"
              busy={busy}
              disabled={!matches}
              onClick={() => void submit()}
              icon={<Trash2 className="h-[18px] w-[18px]" strokeWidth={2.2} />}
              className="flex-1"
              data-testid="confirm-delete-department"
            >
              Delete {department.name}
            </Btn>
          </div>
          {!matches && (
            <p className="mt-[8px] flex items-center gap-[6px] text-[13px] font-semibold text-charcoal/50">
              <CircleAlert className="h-[14px] w-[14px]" strokeWidth={2.2} />
              Delete is unavailable until the phrase matches exactly.
            </p>
          )}
        </>
      )}
    </Modal>
  );
}

/** Bringing an archived department back. */
export function RestoreDepartmentDialog({
  department,
  onClose,
  onSaved,
}: {
  department: Department;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const { refreshDepartments } = useAdminShell();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await restoreDepartment(department.id);
      await refreshDepartments();
      onSaved(`"${department.name}" was restored and is available for assignment again.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label="Restore department" onClose={onClose} busy={busy}>
      <ModalHeader title={`Restore ${department.name}?`} onClose={onClose} busy={busy} />
      <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
        The department becomes active again and can be assigned to Admins and Staff. Members who
        were never reassigned get their access back automatically. Nothing is moved or duplicated.
      </p>
      {error && (
        <div className="mt-[12px]">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className="mt-[20px] flex gap-[10px]">
        <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
          Cancel
        </Btn>
        <Btn busy={busy} onClick={() => void submit()} className="flex-1">
          Restore department
        </Btn>
      </div>
    </Modal>
  );
}

