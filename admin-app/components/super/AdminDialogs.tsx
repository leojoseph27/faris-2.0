"use client";

import { useEffect, useState } from "react";
import { Eye, EyeOff, KeyRound, UserCog } from "lucide-react";
import { useAdminShell } from "@/components/AdminShell";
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
  return (
    <div className="rounded-[16px] border border-[#BFE3CB] bg-[#E9F9EE] p-[16px]">
      <p className="text-[14px] font-bold text-[#15803D]">Temporary password for {email}</p>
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
        Show it once and pass it on. It cannot be displayed again, and the Admin must choose a
        new password the first time they sign in.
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
  const [show, setShow] = useState(false);
  return (
    <fieldset className="space-y-[10px]">
      <legend className="mb-[6px] block text-[15px] font-bold text-charcoal">
        Temporary password
      </legend>
      <label className="flex cursor-pointer items-center gap-[10px] text-[14px] font-semibold text-charcoal">
        <input
          type="radio"
          name="password-mode"
          checked={mode === "generate"}
          onChange={() => setMode("generate")}
          className="h-[16px] w-[16px] accent-[#7C5CFF]"
        />
        Generate a secure password
      </label>
      <label className="flex cursor-pointer items-center gap-[10px] text-[14px] font-semibold text-charcoal">
        <input
          type="radio"
          name="password-mode"
          checked={mode === "own"}
          onChange={() => setMode("own")}
          className="h-[16px] w-[16px] accent-[#7C5CFF]"
        />
        Set one myself
      </label>
      {mode === "own" && (
        <div className="relative">
          <input
            type={show ? "text" : "password"}
            aria-label="Temporary password"
            data-testid="admin-password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="new-password"
            minLength={PASSWORD_MIN}
            placeholder={`At least ${PASSWORD_MIN} characters`}
            className={`${inputClass} pr-[46px]`}
          />
          <button
            type="button"
            aria-label={show ? "Hide password" : "Show password"}
            onClick={() => setShow((s) => !s)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-charcoal/50 transition hover:text-charcoal"
          >
            {show ? <EyeOff className="h-[18px] w-[18px]" /> : <Eye className="h-[18px] w-[18px]" />}
          </button>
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
      setError("Name is required.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setError("Enter a valid email address.");
      return;
    }
    if (!departmentId) {
      setError("Select a department for this Admin.");
      return;
    }
    if (mode === "own" && password.length < PASSWORD_MIN) {
      setError(`Password must be at least ${PASSWORD_MIN} characters.`);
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
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    const msg = `${created?.email ?? email} can now sign in and will be asked to change the temporary password.`;
    onClose();
    onCreated(msg);
  }

  return (
    <Modal label="New Admin" onClose={created ? finish : onClose} busy={busy}>
      <ModalHeader title="New Admin" onClose={created ? finish : onClose} busy={busy} />
      {created ? (
        <div className="mt-[18px] space-y-[14px]">
          <Notice tone="success">The Admin account was created.</Notice>
          <TemporaryPasswordPanel email={created.email} password={created.password} />
          <Btn onClick={finish} className="w-full" data-testid="admin-created-done">
            Done — I have saved the password
          </Btn>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-[20px] space-y-[16px]">
          <Field label="Name" htmlFor="admin-name" error={error}>
            <input
              id="admin-name"
              data-testid="admin-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Sara Ahmed"
              maxLength={120}
              autoFocus
              className={inputClass}
            />
          </Field>
          <Field label="Email address (used to sign in)" htmlFor="admin-email">
            <input
              id="admin-email"
              data-testid="admin-email"
              type="email"
              autoComplete="off"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@company.com"
              maxLength={254}
              className={inputClass}
            />
          </Field>
          <Field
            label="Department"
            htmlFor="admin-department"
            hint="Several Admins may belong to the same department. Only you can change an Admin's department."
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
                {active.length ? "Select a department" : "No active departments — create one first"}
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
            The Admin sees only this department: its Staff, reports, recordings and statistics.
            They never see other departments or any Superadmin options.
          </Notice>
          <div className="flex gap-[10px] pt-[4px]">
            <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
              Cancel
            </Btn>
            <Btn type="submit" busy={busy} disabled={!active.length} className="flex-1" data-testid="admin-create-submit">
              Create Admin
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
  const [mode, setMode] = useState<"generate" | "own">("generate");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === "own" && password.length < PASSWORD_MIN) {
      setError(`Password must be at least ${PASSWORD_MIN} characters.`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await resetAdminPassword(admin.id, mode === "own" ? password : undefined);
      setResult(res.temporaryPassword);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the server. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function finish() {
    const msg = `The password for ${admin.email} was reset. They must change it at their next login.`;
    onClose();
    onDone(msg);
  }

  return (
    <Modal label="Reset password" onClose={result ? finish : onClose} busy={busy}>
      <ModalHeader title="Reset password" onClose={result ? finish : onClose} busy={busy} />
      {result ? (
        <div className="mt-[18px] space-y-[14px]">
          <Notice tone="success">
            {admin.email} was signed out of every device and must change this password at the next
            login.
          </Notice>
          <TemporaryPasswordPanel email={admin.email} password={result} />
          <Btn onClick={finish} className="w-full" data-testid="reset-done">
            Done — I have saved the password
          </Btn>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-[18px] space-y-[16px]">
          <p className="text-[15px] leading-relaxed text-charcoal">
            Set a new temporary password for{" "}
            <span className="font-bold">
              {admin.name} ({admin.email})
            </span>
            . The current password is never shown or needed.
          </p>
          <PasswordChoice mode={mode} setMode={setMode} value={password} setValue={setPassword} />
          {error && <Notice tone="error">{error}</Notice>}
          <p className="flex items-start gap-[10px] rounded-[12px] bg-[#F7F8FC] p-[12px] text-[13px] leading-relaxed text-charcoal/65">
            <KeyRound className="mt-[2px] h-[16px] w-[16px] shrink-0" strokeWidth={2.1} />
            <span>
              The Admin must change this password the next time they sign in, and any session they
              currently have open ends immediately. This reset is written to the audit log — without
              the password.
            </span>
          </p>
          <div className="flex gap-[10px]">
            <Btn variant="secondary" onClick={onClose} disabled={busy} className="flex-1">
              Cancel
            </Btn>
            <Btn type="submit" busy={busy} className="flex-1" data-testid="reset-submit">
              Reset password
            </Btn>
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Status pills used in the Admins list. */
export function AdminStatusBadges({ admin }: { admin: AdminAccount }) {
  return (
    <span className="flex flex-wrap items-center gap-[6px]">
      <Badge tone={admin.isActive ? "success" : "error"}>
        {admin.isActive ? "Active" : "Deactivated"}
      </Badge>
      {admin.mustChangePassword && <Badge tone="warning">Temporary password</Badge>}
      {admin.departmentStatus === "archived" && (
        <Badge tone="neutral">
          <UserCog className="h-[13px] w-[13px]" strokeWidth={2.2} />
          Department deleted
        </Badge>
      )}
    </span>
  );
}
