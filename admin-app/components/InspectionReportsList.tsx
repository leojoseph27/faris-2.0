"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ClipboardCheck, Eye, Search } from "lucide-react";
import Sidebar from "@/components/Sidebar";
import { Spinner } from "@/components/super/SuperUI";
import { InspectionOverlay } from "@/components/InspectionReports";
import { useAdminI18n } from "@/components/AdminI18nProvider";
import { fetchInspections, inspectionsKey, type InspectionSummary } from "@/lib/api";
import { peek } from "@/lib/apiCache";
import { outcomeOf } from "@/lib/inspectionForm";
import { fmtDate } from "@/lib/data";
import { kuwaitClock, kuwaitDay } from "@/lib/tickets";

/**
 * Reports -> Maintenance Inspection Reports: every SUBMITTED inspection the
 * viewer may see, newest first, with search and filters. Drafts never reach
 * this page - the API only returns submitted reports - and who may see which
 * report is decided by the backend (a Department Admin: own department;
 * Superadmin: all, or the department chosen in the shell). Filters here only
 * narrow what the backend already allowed.
 */

export default function InspectionReportsList({
  basePath,
  departmentId,
  superadmin = false,
}: {
  basePath: string;
  departmentId?: number | null;
  superadmin?: boolean;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { t } = useAdminI18n();
  const inspectionParam = Number(searchParams.get("inspection"));
  const openId = Number.isInteger(inspectionParam) && inspectionParam > 0 ? inspectionParam : null;

  const [rows, setRows] = useState<InspectionSummary[] | null>(() => peek<InspectionSummary[]>(inspectionsKey(departmentId)) ?? null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [dept, setDept] = useState("");
  const [tech, setTech] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");

  const load = useCallback(() => {
    setFailed(false);
    fetchInspections(departmentId)
      .then(setRows)
      .catch(() => setFailed(true));
  }, [departmentId]);
  useEffect(() => {
    load();
  }, [load]);

  const departments = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of rows ?? []) if (r.departmentId != null && r.departmentName) m.set(r.departmentId, r.departmentName);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows]);
  const technicians = useMemo(() => {
    const m = new Map<number, string>();
    for (const r of rows ?? []) if (!dept || String(r.departmentId) === dept) m.set(r.staffId, r.staffName);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [rows, dept]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/^#/, "");
    return (rows ?? []).filter((r) => {
      if (dept && String(r.departmentId) !== dept) return false;
      if (tech && String(r.staffId) !== tech) return false;
      const day = kuwaitDay(r.submittedAt);
      if (from && day < from) return false;
      if (to && day > to) return false;
      if (!q) return true;
      return [String(r.id), r.contractNo, r.client, r.location, r.staffName, `${r.taskSeq}`].some((v) => (v ?? "").toLowerCase().includes(q));
    });
  }, [rows, query, dept, tech, from, to]);

  const filtered = !!(query.trim() || dept || tech || from || to);
  const open = (id: number) => router.push(`${basePath}?inspection=${id}`);
  const close = () => router.push(basePath);

  return (
    <div className="min-h-screen">
      <Sidebar />
      <div className="flex min-h-screen flex-col p-[14px_16px] md:p-[18px_22px]">
        <div className="flex flex-col items-stretch gap-[12px] md:flex-row md:items-center md:justify-between md:gap-[20px]">
          <h1 data-testid="inspection-list-title" className="flex flex-wrap items-center gap-[10px] text-[24px] font-bold tracking-[-0.022em] text-charcoal md:text-[28px]">
            <ClipboardCheck className="h-[26px] w-[26px] text-[#1B305C]" strokeWidth={2.1} />
            {t("inspections.title")}
          </h1>
          <div className="flex flex-1 items-center md:justify-center md:px-[16px]">
            <div className="field flex h-[44px] w-full max-w-[560px] items-center gap-[10px] focus-within:border-[rgba(124,92,255,0.6)] focus-within:bg-white focus-within:shadow-[0_0_0_4px_rgba(124,92,255,0.18)]">
              <Search className="h-[17px] w-[17px] shrink-0 text-charcoal/45" strokeWidth={2.2} />
              <input
                data-testid="inspection-search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("inspections.searchPlaceholder")}
                className="h-full w-full border-0 bg-transparent text-[15px] text-charcoal placeholder:text-charcoal/40 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {/* Filters: department (Superadmin only), technician, submission date */}
        <div className="mt-[12px] flex flex-wrap items-end gap-[10px]" data-testid="inspection-filters">
          {superadmin && (
            <label className="flex flex-col gap-[3px] text-[12px] font-semibold text-charcoal/60">
              {t("inspections.department")}
              <select data-testid="inspection-filter-department" className="field h-[38px] min-w-[170px] text-[14px]" value={dept} onChange={(e) => { setDept(e.target.value); setTech(""); }}>
                <option value="">{t("inspections.allDepartments")}</option>
                {departments.map(([id, name]) => (
                  <option key={id} value={id}>{name}</option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-[3px] text-[12px] font-semibold text-charcoal/60">
            {t("inspections.technician")}
            <select data-testid="inspection-filter-technician" className="field h-[38px] min-w-[170px] text-[14px]" value={tech} onChange={(e) => setTech(e.target.value)}>
              <option value="">{t("inspections.allTechnicians")}</option>
              {technicians.map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-[3px] text-[12px] font-semibold text-charcoal/60">
            {t("inspections.from")}
            <input data-testid="inspection-filter-from" type="date" className="field h-[38px] text-[14px]" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="flex flex-col gap-[3px] text-[12px] font-semibold text-charcoal/60">
            {t("inspections.to")}
            <input data-testid="inspection-filter-to" type="date" className="field h-[38px] text-[14px]" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          {filtered && (
            <button
              type="button"
              data-testid="inspection-filter-clear"
              onClick={() => { setQuery(""); setDept(""); setTech(""); setFrom(""); setTo(""); }}
              className="h-[38px] rounded-[10px] px-[10px] text-[13px] font-semibold text-accent hover:underline"
            >
              {t("inspections.clear")}
            </button>
          )}
          <p className="ms-auto text-[12.5px] text-charcoal/50" data-testid="inspection-count">
            {rows ? (shown.length === 1 ? t("inspections.countOne") : t("inspections.count", { count: shown.length })) : ""} · {t("inspections.scopeNote")}
          </p>
        </div>

        <div className="mt-[12px] min-h-0 flex-1">
          {rows === null && !failed && (
            <div className="surface w-full max-w-[900px] p-[18px]"><Spinner label={t("common.loading")} rows={4} /></div>
          )}
          {failed && rows === null && (
            <div className="flex flex-col items-center gap-3 pt-[40px]" data-testid="inspection-list-error">
              <p className="text-[15px] font-semibold text-charcoal/70">{t("inspections.loadError")}</p>
              <button type="button" onClick={load} className="btn btn-md btn-primary">{t("common.retry")}</button>
            </div>
          )}
          {rows !== null && shown.length === 0 && (
            <p data-testid="inspection-empty" className="pt-[40px] text-center text-[15px] text-charcoal/55">
              {filtered ? t("inspections.emptyFiltered") : t("inspections.empty")}
            </p>
          )}
          {rows !== null && shown.length > 0 && (
            <div className="surface overflow-x-auto rounded-[14px]">
              <table data-testid="inspection-table" className="w-full min-w-[1080px] border-collapse text-start text-[13.5px]">
                <thead>
                  <tr className="bg-[#1B305C]/[0.05] text-[11.5px] font-bold uppercase tracking-[0.04em] text-charcoal/60">
                    {["colReportNo", "colContract", "colClient", "colLocation", "colTechnician", "colDepartment", "colTask", "colSubmitted", "colStatus", "colResult", ""].map((k, i) => (
                      <th key={i} scope="col" className="px-[10px] py-[9px] text-start">{k ? t(`inspections.${k}`) : ""}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => {
                    const attention = outcomeOf(r.notOkCount) === "attention";
                    return (
                      <tr key={r.id} data-testid={`inspection-row-${r.id}`} className="border-t border-[var(--g-hairline)] align-top hover:bg-[#F6F8FC]">
                        <td className="whitespace-nowrap px-[10px] py-[10px] font-bold tabular-nums text-[#1B305C]">#{r.id}</td>
                        <td dir="auto" className="px-[10px] py-[10px] font-semibold text-charcoal">{r.contractNo}</td>
                        <td dir="auto" className="px-[10px] py-[10px]">{r.client}</td>
                        <td dir="auto" className="max-w-[240px] px-[10px] py-[10px] text-charcoal/75">{r.location}</td>
                        <td className="px-[10px] py-[10px]">{r.staffName}</td>
                        <td className="px-[10px] py-[10px]">{r.departmentName ?? "-"}</td>
                        <td className="whitespace-nowrap px-[10px] py-[10px]">#{r.taskSeq} · {fmtDate(`${r.taskDate}T12:00:00Z`)}</td>
                        <td className="whitespace-nowrap px-[10px] py-[10px]">{fmtDate(`${kuwaitDay(r.submittedAt)}T12:00:00Z`)}, {kuwaitClock(r.submittedAt)}</td>
                        <td className="px-[10px] py-[10px]">
                          <span className="inline-block rounded-full bg-[#1B305C]/[0.08] px-[9px] py-[2px] text-[12px] font-semibold text-[#1B305C]">{t("inspections.statusSubmitted")}</span>
                        </td>
                        <td className="px-[10px] py-[10px]">
                          <span
                            data-testid={`inspection-outcome-${r.id}`}
                            className={`inline-block whitespace-nowrap rounded-full px-[9px] py-[2px] text-[12px] font-semibold ring-1 ring-inset ${
                              attention ? "bg-[#FDECEA] text-[#B3261E] ring-[#B3261E]/20" : "bg-[#E3F6EA] text-[#13773A] ring-[#15803D]/15"
                            }`}
                          >
                            {attention ? t("inspections.resultAttention", { count: r.notOkCount }) : t("inspections.resultOk")}
                          </span>
                        </td>
                        <td className="px-[10px] py-[8px]">
                          <button
                            type="button"
                            data-testid={`inspection-view-${r.id}`}
                            onClick={() => open(r.id)}
                            className="inline-flex h-[34px] items-center gap-[6px] rounded-[10px] border border-[#C9D1E3] bg-white px-[12px] text-[13px] font-semibold text-[#1B305C] transition hover:bg-[#F3F6FC]"
                          >
                            <Eye className="h-[15px] w-[15px]" strokeWidth={2.2} /> {t("inspections.view")}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      {openId !== null && <InspectionOverlay inspectionId={openId} onClose={close} />}
    </div>
  );
}
