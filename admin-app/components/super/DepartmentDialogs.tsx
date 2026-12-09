"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, CircleAlert, Loader2, Trash2, TriangleAlert } from "lucide-react";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";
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
  const { t, tn } = useAdminI18n();
  const [name, setName] = useState(department?.name ?? "");
  const [description, setDescription] = useState(department?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError(t("departments.departmentNameRequired"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (department) {
        await updateDepartment(department.id, { name: trimmed, description: description.trim() });
        onSaved(t("departments.departmentUpdated", { name: trimmed }));
      } else {
        await createDepartment({ name: trimmed, description: description.trim() });
        onSaved(t("departments.departmentCreated", { name: trimmed.replace(/\s+/g, " ") }));
      }
    } catch (err) {
      // "Department already exists." comes straight from the backend.
      setError(err instanceof ApiError ? err.message : t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={department ? t("departments.editDepartment") : t("departments.newDepartmentDialog")} onClose={onClose} busy={busy}>
      <ModalHeader
        title={department ? t("departments.editDepartment") : t("departments.newDepartmentDialog")}
        onClose={onClose}
        busy={busy}
      />
      <form onSubmit={submit} className="mt-[20px] space-y-[16px]">
        <Field label={t("departments.departmentNameLabel")} htmlFor="department-name" error={error}>
          <input
            id="department-name"
            data-testid="department-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("departments.namePlaceholderEgSales")}
            maxLength={120}
            autoFocus
            className={inputClass}
          />
        </Field>
        <Field
          label={t("common.description")}
          htmlFor="department-description"
          optional
          hint={t("departments.whatDepartmentDoes")}
        >
          <textarea
            id="department-description"
            data-testid="department-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            maxLength={1000}
            className="w-full rounded-[12px] border border-[var(--g-line)] bg-white px-[14px] py-[11px] text-[15px] text-charcoal placeholder:text-charcoal/35 focus:outline-none focus:ring-2 focus:ring-accent/40"
          />
        </Field>
        {department && (
          <p className="text-[13px] leading-relaxed text-charcoal/55">{t("departments.renamingNote")}</p>
        )}
        <div className="flex gap-[10px] pt-[4px]">
          <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
            {t("common.cancel")}
          </Btn>
          <Btn type="submit" busy={busy} className="flex-1">
            {department ? t("common.saveChanges") : t("departments.createDepartment")}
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
  const { t, tn } = useAdminI18n();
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
        if (!cancelled) setPreviewError(t("departments.couldNotLoadDetails"));
      });
    return () => {
      cancelled = true;
    };
  }, [department.id]);

  // The phrase is checked by the server exactly as written, so it stays in
  // English in both languages (shown and typed left-to-right).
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
      setError(err instanceof ApiError ? err.message : t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={t("departments.deleteDepartmentLabel")} onClose={onClose} busy={busy} wide>
      {step === 1 ? (
        <>
          <ModalHeader title={t("departments.deleteDepartmentTitle")} onClose={onClose} />
          <div className="mt-[18px] rounded-[16px] border border-[#F3C2C2] bg-[#FDEEEE] p-[16px]">
            <p className="flex items-start gap-[10px] text-[15px] font-semibold leading-relaxed text-[#B42318]">
              <TriangleAlert className="mt-[2px] h-[19px] w-[19px] shrink-0" strokeWidth={2.2} />
              <span>
                {tn("departments.aboutToDelete", {
                  name: (
                    <span data-testid="delete-target-name" className="font-bold">
                      {department.name}
                    </span>
                  ),
                })}
              </span>
            </p>
          </div>

          <div className="mt-[16px] space-y-[12px] text-[15px] leading-relaxed text-charcoal">
            <div>
              <p className="font-bold">{t("departments.whoIsAffected")}</p>
              {previewError ? (
                <Notice tone="error">{previewError}</Notice>
              ) : !preview ? (
                <p className="mt-[4px] flex items-center gap-2 text-[14px] text-charcoal/55">
                  <Loader2 className="h-[16px] w-[16px] animate-spin" /> {t("departments.checkingDepartment")}
                </p>
              ) : (
                <ul className="mt-[6px] space-y-[6px] text-[14px]">
                  <li>
                    {tn("departments.adminsCount", { count: <span className="font-semibold text-charcoal">{admins.length}</span> })}
                    {admins.length > 0 && (
                      <span className="text-charcoal/65">
                        {" "}
                        — {admins.map((a) => a.email).join(", ")}
                      </span>
                    )}
                  </li>
                  <li>
                    {tn("departments.staffCount", { count: <span className="font-semibold text-charcoal">{staff.length}</span> })}
                    {staff.length > 0 && (
                      <span className="text-charcoal/65">
                        {" "}
                        — {staff.slice(0, 4).map((s) => s.name).join(", ")}
                        {staff.length > 4 ? ` ${t("departments.moreCount", { count: staff.length - 4 })}` : ""}
                      </span>
                    )}
                  </li>
                  <li>
                    {tn("departments.tasksInProgressCount", {
                      count: <span className="font-semibold text-charcoal">{preview.tasksActive}</span>,
                    })}
                  </li>
                </ul>
              )}
            </div>

            <div>
              <p className="font-bold">{t("departments.whatHappensNext")}</p>
              <ul className="mt-[6px] list-disc space-y-[6px] ps-[20px] text-[14px] text-charcoal/80">
                <li>
                  {tn("departments.noLongerAvailable", { name: <span className="font-semibold">{department.name}</span> })}
                </li>
                <li>
                  {t("departments.adminsLoseAccess")}
                </li>
                <li>
                  <span className="font-semibold">{t("departments.historicalDataKept")}</span>{" "}
                  {t("departments.historicalDataDetail")}
                </li>
              </ul>
            </div>
          </div>

          <div className="mt-[20px] flex gap-[10px]">
            <Btn variant="secondary" onClick={onClose} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn
              variant="dangerOutline"
              icon={<Trash2 className="h-[18px] w-[18px]" strokeWidth={2.2} />}
              onClick={() => setStep(2)}
              disabled={!preview && !previewError}
              className="flex-1"
              data-testid="delete-continue"
            >
              {t("common.continue")}
            </Btn>
          </div>
        </>
      ) : (
        <>
          <ModalHeader title={t("departments.confirmDeletionTitle")} onClose={onClose} busy={busy} />
          <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
            {t("departments.toConfirmTypeExactly")}
          </p>
          <p className="mt-[8px] select-all rounded-[12px] border border-[var(--g-line)] bg-[var(--g-surface-inset)] px-[14px] py-[11px] text-[15px] font-bold break-words text-charcoal" dir="ltr">
            {expected}
          </p>
          <div className="mt-[14px]">
            <Field
              label={t("departments.confirmationPhrase")}
              htmlFor="delete-phrase"
              error={error}
              hint={
                matches
                  ? t("departments.phraseMatches")
                  : t("departments.phraseSpacingNote")
              }
            >
              <input
                id="delete-phrase"
                data-testid="delete-phrase"
                value={phrase}
                onChange={(e) => setPhrase(e.target.value)}
                autoFocus
                autoComplete="off"
                dir="ltr"
                className={`${inputClass} font-mono text-[14px]`}
              />
            </Field>
          </div>

          {hasMembers && (
            <div className="mt-[16px] rounded-[16px] border border-[var(--g-hairline)] bg-[var(--g-surface-inset)] p-[16px]">
              <p className="text-[15px] font-bold text-charcoal">
                {admins.length + staff.length === 1
                  ? t("departments.membersRemain", { count: admins.length + staff.length })
                  : t("departments.membersRemainPlural", { count: admins.length + staff.length })}{" "}
                {t("departments.inThisDepartmentSuffix")}
              </p>
              <p className="mt-[4px] text-[13px] leading-relaxed text-charcoal/60">
                {t("departments.neverMovedWithoutSay")}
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
                  {t("departments.leaveInDeleted")}{hasMembers ? ` ${t("departments.theyLoseAccessUntilReassigned")}` : ""}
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
                    {t("departments.moveAllTo")}
                    <select
                      aria-label={t("departments.moveMembersToDepartment")}
                      data-testid="move-members-to"
                      disabled={!targets.length}
                      value={moveTo === "keep" ? "" : moveTo}
                      onChange={(e) => setMoveTo(e.target.value)}
                      className="h-[38px] min-w-0 rounded-[10px] border border-[var(--g-line)] bg-white px-[10px] text-[14px] font-semibold text-charcoal focus:outline-none focus:ring-2 focus:ring-accent/40"
                    >
                      <option value="">{targets.length ? t("staff.selectDepartment") : t("departments.noOtherActiveDepartment")}</option>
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
              {t("common.back")}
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
              {t("common.delete")} {department.name}
            </Btn>
          </div>
          {!matches && (
            <p className="mt-[8px] flex items-center gap-[6px] text-[13px] font-semibold text-charcoal/50">
              <CircleAlert className="h-[14px] w-[14px]" strokeWidth={2.2} />
              {t("departments.deleteUnavailableUntilPhrase")}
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
  const { t, tn } = useAdminI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await restoreDepartment(department.id);
      await refreshDepartments();
      onSaved(t("departments.departmentRestored", { name: department.name }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={t("departments.restoreDepartmentLabel")} onClose={onClose} busy={busy}>
      <ModalHeader title={t("departments.restoreDepartmentTitle", { name: department.name })} onClose={onClose} busy={busy} />
      <p className="mt-[16px] text-[15px] leading-relaxed text-charcoal">
        {t("departments.restoreExplanation")}
      </p>
      {error && (
        <div className="mt-[12px]">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <div className="mt-[20px] flex gap-[10px]">
        <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
          {t("common.cancel")}
        </Btn>
        <Btn busy={busy} onClick={() => void submit()} className="flex-1">
          {t("departments.restoreDepartmentLabel")}
        </Btn>
      </div>
    </Modal>
  );
}

