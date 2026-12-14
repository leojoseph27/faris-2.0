"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, UserCog } from "lucide-react";
import { useAdminShell } from "@/components/AdminShell";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import {
  Badge,
  Btn,
  CopyButton,
  Field,
  Modal,
  ModalHeader,
  Notice,
  inputClass,
  selectClass,
} from "@/components/super/SuperUI";
import {
  ApiError,
  createAdmin,
  resetAdminPassword,
  type AdminAccount,
} from "@/lib/api";
import { Tooltip } from "@/components/Tooltip";

/**
 * Admin dialogs for the Superadmin.
 *
 * Passwords are write-only: the Superadmin sets or generates a TEMPORARY
 * password, which is returned exactly once so it can be passed on, and only
 * its bcrypt hash is ever stored. An existing password is never shown or
 * sent anywhere — a reset simply replaces it. Every temporary password must
 * be changed by the Admin at the next login, and a reset signs the Admin
 * out of any existing session.
 */

const PASSWORD_MIN = 8;

/** Shown once after a password is created or reset. */
function TemporaryPasswordPanel({ email, password }: { email: string; password: string }) {
  const { t, tn } = useAdminI18n();
  return (
    <div className="rounded-[16px] border border-[#BFE3CB] bg-[#E9F9EE] p-[16px]">
      <p className="text-[14px] font-bold text-[#15803D]">
          {t("authentication.temporaryPassword")} · {email}
        </p>
      <div className="mt-[10px] flex items-center gap-[10px]">
        <code
          data-testid="temporary-password"
          className="min-w-0 flex-1 select-all break-all rounded-[10px] bg-white px-[14px] py-[11px] font-mono text-[15px] font-bold text-charcoal"
        >
          {password}
        </code>
        <CopyButton text={password} />
      </div>
      <p className="mt-[10px] text-[13px] leading-relaxed text-[#146c34]">
        {t("admins.showOncePassOn")}
      </p>
    </div>
  );
}

/** "Generate" (server-side random) or "set my own" temporary password. */
function PasswordChoice({
  mode,
  setMode,
  value,
  setValue,
}: {
  mode: "generate" | "own";
  setMode: (m: "generate" | "own") => void;
  value: string;
  setValue: (v: string) => void;
}) {
  const { t, tn } = useAdminI18n();
  const [show, setShow] = useState(false);
  return (
    <fieldset className="space-y-[10px]">
      <legend className="mb-[6px] block text-[15px] font-bold text-charcoal">
        {t("authentication.temporaryPassword")}
      </legend>
      <label className="flex cursor-pointer items-center gap-[10px] text-[14px] font-semibold text-charcoal">
        <input
          type="radio"
          name="password-mode"
          checked={mode === "generate"}
          onChange={() => setMode("generate")}
          className="h-[16px] w-[16px] accent-[#7C5CFF]"
        />
        {t("authentication.generateSecurePassword")}
      </label>
      <label className="flex cursor-pointer items-center gap-[10px] text-[14px] font-semibold text-charcoal">
        <input
          type="radio"
          name="password-mode"
          checked={mode === "own"}
          onChange={() => setMode("own")}
          className="h-[16px] w-[16px] accent-[#7C5CFF]"
        />
        {t("authentication.setOneMyself")}
      </label>
      {mode === "own" && (
        <div className="relative">
          <input
            type={show ? "text" : "password"}
            aria-label={t("authentication.temporaryPassword")}
            data-testid="admin-password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            placeholder={t("authentication.passwordMinLength", { min: PASSWORD_MIN })}
            className={`${inputClass} pe-[46px]`}
          />
          <Tooltip label={show ? t("authentication.hidePassword") : t("authentication.showPassword")}>
            <button
              type="button"
              aria-label={show ? t("authentication.hidePassword") : t("authentication.showPassword")}
              onClick={() => setShow((s) => !s)}
              className="absolute end-3 top-1/2 -translate-y-1/2 text-charcoal/50 transition hover:text-charcoal"
            >
              {show ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
            </button>
          </Tooltip>
        </div>
      )}
    </fieldset>
  );
}

export function AdminFormDialog({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  /** Called after the dialog closes, once the password has been handed over. */
  onCreated: (message: string) => void;
}) {
  const { departments, departmentFilter } = useAdminShell();
  const { t, tn } = useAdminI18n();
  const active = departments.filter((d) => d.status === "active");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [mode, setMode] = useState<"generate" | "own">("generate");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);

  // Preselect, so the form is usable immediately: the department chosen in
  // the top-bar filter when it is active, else the first one. A choice
  // already made is never overridden.
  useEffect(() => {
    setDepartmentId(
      (current) =>
        current || String(active.find((d) => d.id === departmentFilter)?.id ?? active[0]?.id ?? ""),
    );
  }, [active, departmentFilter]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!name.trim()) {
      setError(t("faceCapture.nameRequired"));
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError(t("admins.enterValidEmail"));
      return;
    }
    if (!departmentId) {
      setError(t("admins.selectDepartmentForAdmin"));
      return;
    }
    if (mode === "own" && password.length < PASSWORD_MIN) {
      setError(t("authentication.passwordMinLengthError", { min: PASSWORD_MIN }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await createAdmin({
        name: name.trim(),
        email: cleanEmail,
        departmentId: Number(departmentId),
        password: mode === "own" ? password : undefined,
      });
      setCreated({ email: res.admin.email, password: res.temporaryPassword });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    const msg = t("admins.accountCreatedInfo", { email: created?.email ?? email });
    onClose();
    onCreated(msg);
  }

  return (
    <Modal label={t("admins.newAdmin")} onClose={created ? finish : onClose} busy={busy}>
      <ModalHeader title={t("admins.newAdmin")} onClose={created ? finish : onClose} busy={busy} />
      {created ? (
        <div className="mt-[18px] space-y-[14px]">
          <Notice tone="success">{t("admins.accountCreatedHeading")}</Notice>
          <TemporaryPasswordPanel email={created.email} password={created.password} />
          <Btn onClick={finish} className="w-full" data-testid="admin-created-done">
            {t("authentication.doneSavedPassword")}
          </Btn>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-[20px] space-y-[16px]">
          <Field label={t("common.name")} htmlFor="admin-name" error={error}>
            <input
              id="admin-name"
              data-testid="admin-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("admins.namePlaceholderEgSara")}
              maxLength={120}
              autoFocus
              className={inputClass}
            />
          </Field>
          <Field label={t("admins.emailUsedToSignIn")} htmlFor="admin-email">
            <input
              id="admin-email"
              data-testid="admin-email"
              type="email"
              dir="ltr"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.com"
              maxLength={254}
              className={inputClass}
            />
          </Field>
          <Field
            label={t("common.department")}
            htmlFor="admin-department"
            hint={t("admins.sameDepartmentNote")}
          >
            <select
              id="admin-department"
              data-testid="admin-department"
              value={departmentId}
              onChange={(e) => setDepartmentId(e.target.value)}
              className={selectClass}
            >
              {/* An enabled placeholder: a disabled one is dropped by the
                  browser, which then shows the first department while the
                  form still holds none. */}
              <option value="">
                {active.length ? t("staff.selectDepartment") : t("admins.noActiveDepartments")}
              </option>
              {active.map((d) => (
                <option key={d.id} value={String(d.id)}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
          <PasswordChoice mode={mode} setMode={setMode} value={password} setValue={setPassword} />
          <Notice tone="info">
            {t("admins.seesOnlyDepartment")}
          </Notice>
          <div className="flex gap-[10px] pt-[4px]">
            <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn type="submit" busy={busy} disabled={!active.length} className="flex-1" data-testid="admin-create-submit">
              {t("admins.createAdmin")}
            </Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

export function ResetPasswordDialog({
  admin,
  onClose,
  onDone,
}: {
  admin: AdminAccount;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const { t, tn } = useAdminI18n();
  const [mode, setMode] = useState<"generate" | "own">("generate");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "own" && password.length < PASSWORD_MIN) {
      setError(t("authentication.passwordMinLengthError", { min: PASSWORD_MIN }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await resetAdminPassword(admin.id, mode === "own" ? password : undefined);
      setResult(res.temporaryPassword);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("reports.couldNotReachServerTryAgain"));
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    const msg = t("admins.passwordResetSuccess", { email: admin.email });
    onClose();
    onDone(msg);
  }

  return (
    <Modal label={t("admins.resetPassword")} onClose={result ? finish : onClose} busy={busy}>
      <ModalHeader title={t("admins.resetPassword")} onClose={result ? finish : onClose} busy={busy} />
      {result ? (
        <div className="mt-[18px] space-y-[14px]">
          <Notice tone="success">
            {tn("admins.signedOutEverywhere", { email: <bdi className="ltr-isolate">{admin.email}</bdi> })}
          </Notice>
          <TemporaryPasswordPanel email={admin.email} password={result} />
          <Btn onClick={finish} className="w-full" data-testid="reset-done">
            {t("authentication.doneSavedPassword")}
          </Btn>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-[18px] space-y-[16px]">
          <p className="text-[15px] leading-relaxed text-charcoal">
            {tn("admins.setNewTemporaryFor", {
              who: (
                <span className="font-bold">
                  {admin.name} (<bdi className="ltr-isolate">{admin.email}</bdi>)
                </span>
              ),
            })}
          </p>
          <PasswordChoice mode={mode} setMode={setMode} value={password} setValue={setPassword} />
          {error && <Notice tone="error">{error}</Notice>}
          <p className="flex items-start gap-[10px] rounded-[12px] bg-[var(--g-surface-inset)] p-[12px] text-[13px] leading-relaxed text-charcoal/65">
            <KeyRound className="mt-[2px] h-[16px] w-[16px] shrink-0" strokeWidth={2.1} />
            <span>{t("admins.resetNote")}</span>
          </p>
          <div className="flex gap-[10px]">
            <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
              {t("common.cancel")}
            </Btn>
            <Btn type="submit" busy={busy} className="flex-1" data-testid="reset-submit">
              {t("admins.resetPassword")}
            </Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Status pills used in the Admins list. */
export function AdminStatusBadges({ admin }: { admin: AdminAccount }) {
  const { t, tn } = useAdminI18n();
  return (
    <span className="flex flex-wrap items-center gap-[6px]">
      <Badge tone={admin.isActive ? "success" : "error"}>
        {admin.isActive ? t("statuses.active") : t("statuses.deactivated")}
      </Badge>
      {admin.mustChangePassword && (
        <Badge tone="warning">{t("authentication.temporaryPassword")}</Badge>
      )}
      {admin.departmentStatus === "archived" && (
        <Badge tone="neutral">
          <UserCog className="h-[13px] w-[13px]" strokeWidth={2.2} />
          {t("statuses.departmentDeletedInfo")}
        </Badge>
      )}
    </span>
  );
}
