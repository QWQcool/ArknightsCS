import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  Download,
  FileCheck2,
  Package,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { api, downloadJson, readFileAsText } from "../api/client";
import { useApp } from "../store/appStore";
import {
  Badge,
  Banner,
  Button,
  Field,
  Input,
  KpiCard,
  PageHeader,
  Panel,
  Select,
  ToggleSwitch,
} from "../components";

interface StudioSummaryData {
  packs: number;
  stories: number;
  activeStory: string;
  chars: number;
  levels: number;
  bindings: number;
  reports: number;
  techEnabled: number;
  techTotal: number;
  mods: number;
}

interface ExportSummaryMeta {
  filename: string;
  sha256: string;
  counts: Record<string, unknown>;
  omitted: string[];
  rawJson: string;
}

interface BundleAuditResult {
  kind: "validate" | "dry_run" | "import";
  ok: boolean;
  sha256_ok?: boolean;
  expected_sha256?: string;
  mode?: string;
  dry_run?: boolean;
  reloaded?: boolean;
  reload_queued?: boolean;
  counts: Record<string, unknown>;
  imported?: Record<string, unknown>;
  skipped?: Record<string, unknown>;
  errors: unknown[];
  conflicts: Array<{ kind?: string; id?: string; reason?: string } | string>;
  missing_refs: Array<{ kind?: string; id?: string; owner?: string } | string>;
  warnings: unknown[];
}

const SECTION_LABELS: Record<string, string> = {
  roguelike_packs: "肉鸽地图包",
  story_packs: "剧情事件包",
  custom_chars: "自定义干员",
  custom_levels: "自定义关卡",
  operator_mods: "干员魔改",
  tech_tree_enabled_ids: "科技树节点",
  runtime_rules: "规则配置",
  tech_tree: "科技树",
};

function summarizeImport(res: BundleAuditResult) {
  const imp = (res.imported && typeof res.imported === "object" ? res.imported : {}) as Record<string, any>;
  const skp = (res.skipped && typeof res.skipped === "object" ? res.skipped : {}) as Record<string, any>;
  const listKeys = ["roguelike_packs", "story_packs", "custom_chars", "custom_levels", "operator_mods"];
  let totalImported = 0;
  let totalSkipped = 0;
  const rows: Array<{ key: string; label: string; text: string }> = [];
  listKeys.forEach((k) => {
    const ic = Array.isArray(imp[k]) ? imp[k].length : 0;
    const sc = Array.isArray(skp[k]) ? skp[k].length : 0;
    totalImported += ic;
    totalSkipped += sc;
    rows.push({ key: k, label: SECTION_LABELS[k] || k, text: `导入 ${ic} / 跳过 ${sc}` });
  });
  if (Object.prototype.hasOwnProperty.call(imp, "tech_tree_updated")) {
    rows.push({
      key: "tech_tree",
      label: "科技树",
      text: imp.tech_tree_updated ? "已更新" : "未变更/未包含",
    });
  }
  if (Object.prototype.hasOwnProperty.call(imp, "runtime_rules_updated")) {
    rows.push({
      key: "runtime_rules",
      label: "规则配置",
      text: imp.runtime_rules_updated ? "已更新" : "未变更/未包含",
    });
  }
  return { totalImported, totalSkipped, rows };
}

function normalizeAuditResponse(
  res: any,
  kind: "validate" | "dry_run" | "import",
): BundleAuditResult {
  const a = (res && res.audit) || res || {};
  const ok =
    res && res.ok !== undefined
      ? Boolean(res.ok)
      : a.ok !== undefined
        ? Boolean(a.ok)
        : Boolean(res?.valid ?? a?.valid);
  return {
    kind,
    ok,
    sha256_ok: a.sha256_ok !== undefined ? a.sha256_ok : res?.sha256_ok,
    expected_sha256: a.expected_sha256 || res?.expected_sha256,
    mode: res?.mode,
    dry_run: Boolean(res?.dry_run),
    reloaded: res?.reloaded === true,
    reload_queued: res?.reload_queued === true,
    counts: (res?.counts || a.counts || res?.summary || a.summary || {}) as Record<string, unknown>,
    imported: res?.imported,
    skipped: res?.skipped,
    errors: Array.isArray(a.errors || res?.errors) ? a.errors || res.errors : [],
    conflicts: Array.isArray(a.conflicts || res?.conflicts) ? a.conflicts || res.conflicts : [],
    missing_refs: Array.isArray(a.missing_refs || res?.missing_refs)
      ? a.missing_refs || res.missing_refs
      : [],
    warnings: Array.isArray(a.warnings || res?.warnings) ? a.warnings || res.warnings : [],
  };
}

export default function StudioBundleView() {
  const { refreshTick, toast } = useApp();

  const [summary, setSummary] = useState<StudioSummaryData | null>(null);
  const [summaryLoading, setSummaryLoading] = useState<boolean>(false);

  // Export state
  const [bundleName, setBundleName] = useState<string>("rhodes_studio_bundle");
  const [incBuiltin, setIncBuiltin] = useState<boolean>(false);
  const [incMods, setIncMods] = useState<boolean>(true);
  const [incTech, setIncTech] = useState<boolean>(true);
  const [incRules, setIncRules] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportMeta, setExportMeta] = useState<ExportSummaryMeta | null>(null);

  // Import & Audit state
  const [bundleText, setBundleText] = useState<string>("");
  const [importMode, setImportMode] = useState<"merge" | "overwrite">("merge");
  const [triggerReload, setTriggerReload] = useState<boolean>(true);
  const [validating, setValidating] = useState<boolean>(false);
  const [dryRunning, setDryRunning] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [audit, setAudit] = useState<BundleAuditResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const loadSummary = useCallback(
    async (silent = false) => {
      setSummaryLoading(true);
      try {
        const data = await api<any>("/api/admin/studio/summary");
        const s = (data && (data.summary || data)) || {};
        const rawActive = String(s.active_story_id ?? s.active_story ?? "").trim();
        setSummary({
          packs: Number(s.pack_count ?? s.packs_count ?? 0),
          stories: Number(s.story_count ?? s.stories_count ?? 0),
          activeStory: rawActive === "__none__" ? "" : rawActive,
          chars: Number(s.custom_char_count ?? s.char_count ?? s.chars_count ?? 0),
          levels: Number(s.levels_count ?? s.level_count ?? 0),
          bindings: Number(s.level_bindings_count ?? s.bindings_count ?? 0),
          reports: Number(s.report_count ?? s.reports_count ?? 0),
          techEnabled: Number(s.tech_enabled_count ?? s.tech_enabled ?? s.tech_active ?? 0),
          techTotal: Number(s.tech_total ?? 20),
          mods: Number(s.mod_count ?? s.mods_count ?? s.active_mods_count ?? 0),
        });
      } catch (e: any) {
        if (!silent) toast(`加载工坊概览失败: ${e.message}`, "err");
      } finally {
        setSummaryLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void loadSummary(true);
  }, [refreshTick, loadSummary]);

  const handleExport = async () => {
    const name = bundleName.trim() || "rhodes_studio_bundle";
    setExporting(true);
    try {
      const body = {
        name,
        include_builtin: incBuiltin,
        include_mods: incMods,
        include_tech: incTech,
        include_rules: incRules,
      };
      const res = await api<any>("/api/admin/studio/bundle/export", { method: "POST", body });
      const bundleObj = res.bundle || res;
      const safeFile = `${name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "studio_bundle"}.akbundle.json`;
      const filename = String(res.filename || safeFile);
      const rawJson = JSON.stringify(bundleObj, null, 2);
      downloadJson(filename, rawJson);

      const payload = (bundleObj && bundleObj.payload) || {};
      const omitted: string[] = [];
      if (!incMods && !Object.prototype.hasOwnProperty.call(payload, "operator_mods")) {
        omitted.push("operator_mods");
      }
      if (!incTech && !Object.prototype.hasOwnProperty.call(payload, "tech_tree_enabled_ids")) {
        omitted.push("tech_tree_enabled_ids");
      }
      if (!incRules && !Object.prototype.hasOwnProperty.call(payload, "runtime_rules")) {
        omitted.push("runtime_rules");
      }

      const derivedCounts: Record<string, unknown> = res.counts || bundleObj.counts || {
        roguelike_packs: Array.isArray(payload.roguelike_packs) ? payload.roguelike_packs.length : 0,
        story_packs: Array.isArray(payload.story_packs) ? payload.story_packs.length : 0,
        custom_chars: Array.isArray(payload.custom_chars) ? payload.custom_chars.length : 0,
        custom_levels: Array.isArray(payload.custom_levels) ? payload.custom_levels.length : 0,
        operator_mods: Object.prototype.hasOwnProperty.call(payload, "operator_mods")
          ? Object.keys(payload.operator_mods || {}).length
          : null,
        tech_tree_enabled_ids: Object.prototype.hasOwnProperty.call(payload, "tech_tree_enabled_ids")
          ? (payload.tech_tree_enabled_ids || []).length
          : null,
        runtime_rules: Object.prototype.hasOwnProperty.call(payload, "runtime_rules")
          ? Object.keys(payload.runtime_rules || {}).length
          : null,
      };

      setExportMeta({
        filename,
        sha256: String(res.sha256 || bundleObj?.sha256 || ""),
        counts: derivedCounts,
        omitted,
        rawJson,
      });
      toast(`已导出 ${filename}`, "ok");
    } catch (e: any) {
      toast(`导出整合包失败: ${e.message}`, "err");
    } finally {
      setExporting(false);
    }
  };

  const parseBundleInput = (): Record<string, unknown> => {
    const raw = bundleText.trim();
    if (!raw) throw new Error("请先粘贴或读取 .akbundle.json 内容");
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.bundle &&
      typeof parsed.bundle === "object" &&
      !parsed.schema
    ) {
      return parsed.bundle;
    }
    return parsed;
  };

  const handleValidate = async () => {
    let bundle: Record<string, unknown>;
    try {
      bundle = parseBundleInput();
    } catch (e: any) {
      toast(`JSON 解析失败: ${e.message}`, "err");
      return;
    }
    setValidating(true);
    try {
      const res = await api<any>("/api/admin/studio/bundle/validate", {
        method: "POST",
        body: { bundle },
      });
      const norm = normalizeAuditResponse(res, "validate");
      setAudit(norm);
      toast(norm.ok ? "整合包 SHA256 与引用审计通过" : "审计发现阻断问题，请查看下方详情", norm.ok ? "ok" : "err");
    } catch (e: any) {
      toast(`校验整合包失败: ${e.message}`, "err");
    } finally {
      setValidating(false);
    }
  };

  const handleImport = async (dryRun: boolean) => {
    let bundle: Record<string, unknown>;
    try {
      bundle = parseBundleInput();
    } catch (e: any) {
      toast(`JSON 解析失败: ${e.message}`, "err");
      return;
    }
    if (dryRun) setDryRunning(true);
    else setImporting(true);
    try {
      const res = await api<any>("/api/admin/studio/bundle/import", {
        method: "POST",
        body: {
          bundle,
          mode: importMode,
          dry_run: dryRun,
          trigger_reload: dryRun ? false : triggerReload,
        },
      });
      const norm = normalizeAuditResponse(res, dryRun ? "dry_run" : "import");
      setAudit(norm);
      if (!norm.ok) {
        toast("整合包审计未通过，未执行导入，请查看下方详情", "err");
        return;
      }
      if (dryRun) {
        toast(`Dry-Run 演练通过 (${importMode} 模式，未写入文件)`, "ok");
      } else {
        const sum = summarizeImport(norm);
        const reloadSuffix = norm.reloaded
          ? "，已热重载"
          : norm.reload_queued
            ? "，热重载命令已排队"
            : "";
        toast(
          `整合包导入完成 (${importMode}：导入 ${sum.totalImported} 项，跳过 ${sum.totalSkipped} 项${reloadSuffix})`,
          "ok",
        );
        void loadSummary(true);
      }
    } catch (e: any) {
      toast(`${dryRun ? "演练" : "导入"}整合包失败: ${e.message}`, "err");
    } finally {
      setDryRunning(false);
      setImporting(false);
    }
  };

  const handleReadFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      setBundleText(text);
      toast(`已读取整合包文件: ${file.name}`, "ok");
    } catch (e: any) {
      toast(`读取文件失败: ${e.message}`, "err");
    }
  };

  const importSummary = audit && audit.kind === "import" && audit.ok && !audit.dry_run
    ? summarizeImport(audit)
    : null;

  return (
    <div className="flex flex-col gap-4 pb-6">
      <PageHeader
        code="STUDIO // S4 BUNDLE & INTEGRITY AUDIT"
        title="整合包导出与冲突审计"
        subtitle="将肉鸽地图包、原创剧情、自定义干员、自定义关卡、魔改数值、科技树与规则打包为带 SHA256 完整性校验的 .akbundle.json 整合包。"
        actions={
          <Button
            variant="secondary"
            size="sm"
            loading={summaryLoading}
            onClick={() => void loadSummary(false)}
          >
            <RefreshCw size={12} />
            刷新工坊统计
          </Button>
        }
      />

      {/* Studio Asset Overview KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2.5">
        <KpiCard label="肉鸽地图包" code="PACKS" value={summary?.packs ?? "--"} accent="yellow" />
        <KpiCard
          label="剧情事件包"
          code="STORY"
          value={summary?.stories ?? "--"}
          meta={summary?.activeStory ? `激活: ${summary.activeStory}` : "未激活"}
          accent="cyan"
        />
        <KpiCard label="自定义干员" code="CHARS" value={summary?.chars ?? "--"} accent="cyan" />
        <KpiCard
          label="自定义关卡"
          code="LEVELS"
          value={summary?.levels ?? "--"}
          meta={`载体挂载 ${summary?.bindings ?? 0}`}
          accent="yellow"
        />
        <KpiCard
          label="科技树激活"
          code="TECH"
          value={summary ? `${summary.techEnabled}/${summary.techTotal}` : "--"}
          accent="emerald"
        />
        <KpiCard label="干员魔改" code="MODS" value={summary?.mods ?? "--"} accent="neutral" />
        <KpiCard label="战斗战报" code="DPS" value={summary?.reports ?? "--"} accent="neutral" />
        <KpiCard label="载体绑定" code="BIND" value={summary?.bindings ?? "--"} accent="neutral" />
      </div>

      {/* Export Section */}
      <Panel
        title="整合包选择性导出"
        code="EXPORT · AKBUNDLE/V1"
        accent="cyan"
        bodyClassName="flex flex-col gap-3"
      >
        <div className="flex items-end gap-2.5 flex-wrap">
          <Field label="整合包名称 (bundle_name)" htmlFor="studio-bundle-name" className="flex-1 min-w-[240px]">
            <Input
              id="studio-bundle-name"
              mono
              value={bundleName}
              onChange={(e) => setBundleName(e.target.value)}
              placeholder="rhodes_studio_bundle"
            />
          </Field>
          <Button variant="primary" size="md" chamfer loading={exporting} onClick={() => void handleExport()}>
            <Download size={13} />
            导出 .akbundle.json
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {[
            {
              label: "包含内置模板",
              hint: "include_builtin",
              desc: "一并导出官方内置示例包",
              val: incBuiltin,
              set: setIncBuiltin,
            },
            {
              label: "包含干员魔改",
              hint: "include_mods",
              desc: "未勾选将从 payload 省略",
              val: incMods,
              set: setIncMods,
            },
            {
              label: "包含 20 节点科技树",
              hint: "include_tech",
              desc: "未勾选将从 payload 省略",
              val: incTech,
              set: setIncTech,
            },
            {
              label: "包含规则开关",
              hint: "include_rules",
              desc: "未勾选将从 payload 省略",
              val: incRules,
              set: setIncRules,
            },
          ].map((opt) => (
            <div
              key={opt.hint}
              className="flex items-center justify-between gap-2.5 px-3 py-2 bg-[var(--bg-inset)]/65 border border-[var(--border-default)] rounded-[2px]"
            >
              <div className="min-w-0">
                <div className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                  {opt.label}
                </div>
                <div className="text-[10.5px] text-[var(--text-dim)] truncate">{opt.desc}</div>
              </div>
              <ToggleSwitch
                checked={opt.val}
                onChange={opt.set}
                accent="cyan"
                ariaLabel={opt.label}
              />
            </div>
          ))}
        </div>

        {exportMeta && (
          <Banner
            tone="ok"
            title={`已生成 ${exportMeta.filename}`}
            actions={
              <Button
                variant="secondary"
                size="xs"
                onClick={() => {
                  setBundleText(exportMeta.rawJson);
                  toast("已载入到下方审计区", "ok");
                }}
              >
                <ArrowDownToLine size={11} />
                载入审计区
              </Button>
            }
          >
            <div className="flex items-center gap-2 flex-wrap ak-mono text-[11px] mt-1">
              {exportMeta.sha256 && (
                <Badge tone="emerald">SHA256: {exportMeta.sha256.slice(0, 16)}...</Badge>
              )}
              {Object.entries(exportMeta.counts).map(([k, v]) => (
                <Badge key={k} tone={v == null ? "neutral" : "cyan"}>
                  {SECTION_LABELS[k] || k}: {v == null ? "未包含" : String(v)}
                </Badge>
              ))}
              {exportMeta.omitted.length > 0 && (
                <Badge tone="amber">未包含区段: {exportMeta.omitted.join(", ")}</Badge>
              )}
            </div>
          </Banner>
        )}
      </Panel>

      {/* Import & Conflict Audit Gate */}
      <Panel
        title="整合包导入与冲突审计闸门"
        code="AUDIT GATE"
        accent="yellow"
        actions={
          <div className="flex items-center gap-1.5">
            <Button variant="secondary" size="xs" onClick={() => fileInputRef.current?.click()}>
              <Upload size={11} />
              读取 .akbundle.json
            </Button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleReadFile(e.target.files?.[0] || null);
                e.target.value = "";
              }}
            />
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                setBundleText("");
                setAudit(null);
              }}
            >
              <Trash2 size={11} />
              清空
            </Button>
          </div>
        }
        bodyClassName="flex flex-col gap-3"
      >
        <textarea
          rows={9}
          value={bundleText}
          onChange={(e) => setBundleText(e.target.value)}
          placeholder="粘贴 .akbundle.json 内容，或点击右上角「读取 .akbundle.json」..."
          className="ak-textarea ak-mono text-[12px]"
        />

        <div className="flex items-center justify-between gap-3 flex-wrap pt-1">
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="cyan" size="sm" loading={validating} onClick={() => void handleValidate()}>
              <ShieldCheck size={13} />
              校验与冲突审计
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={dryRunning}
              onClick={() => void handleImport(true)}
            >
              <FileCheck2 size={13} />
              Dry-Run 演练
            </Button>
          </div>

          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="flex items-center gap-1.5">
              <span className="text-[11.5px] text-[var(--text-muted)]">导入模式:</span>
              <Select
                mono
                compact
                value={importMode}
                onChange={(e) => setImportMode(e.target.value as "merge" | "overwrite")}
                className="!w-[160px]"
              >
                <option value="merge">merge · 合并跳过</option>
                <option value="overwrite">overwrite · 覆盖自制</option>
              </Select>
            </div>

            <div className="flex items-center gap-2 px-2.5 py-1 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
              <span className="text-[11.5px] text-[var(--text-secondary)]">触发热重载</span>
              <ToggleSwitch
                checked={triggerReload}
                onChange={setTriggerReload}
                accent="yellow"
                ariaLabel="导入后触发热重载"
              />
            </div>

            <Button
              variant="primary"
              size="sm"
              chamfer
              loading={importing}
              onClick={() => void handleImport(false)}
            >
              <Package size={13} />
              执行导入
            </Button>
          </div>
        </div>

        {/* Structured Audit Output */}
        {audit && (
          <div className="mt-2 pt-3 border-t border-[var(--border-default)] flex flex-col gap-3">
            {/* Status Badge Strip */}
            <div className="flex items-center gap-2 flex-wrap">
              <Badge tone={audit.ok ? "emerald" : "crimson"}>
                {audit.kind === "import"
                  ? "IMPORT"
                  : audit.kind === "dry_run"
                    ? "DRY-RUN"
                    : "AUDIT"}
                : {audit.ok ? "VALID" : "INVALID"}
              </Badge>
              {audit.sha256_ok === true ? (
                <Badge tone="emerald">SHA256 OK</Badge>
              ) : audit.sha256_ok === false ? (
                <Badge tone="crimson">SHA256 MISMATCH</Badge>
              ) : (
                <Badge tone="neutral">SHA256 未校验</Badge>
              )}
              {audit.mode && <Badge tone="amber">mode={audit.mode}</Badge>}
              {audit.dry_run && <Badge tone="cyan">演练模式（未写入）</Badge>}
              {audit.reloaded ? (
                <Badge tone="cyan">已热重载</Badge>
              ) : audit.reload_queued ? (
                <Badge tone="amber">热重载已排队</Badge>
              ) : null}
            </div>

            {/* Imported/Skipped Summary OR Counts Grid */}
            {importSummary ? (
              <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2">
                {importSummary.rows.map((r) => (
                  <div
                    key={r.key}
                    className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                  >
                    <div className="text-[10.5px] text-[var(--text-muted)]">{r.label}</div>
                    <div className="ak-mono text-[12px] font-semibold text-[var(--accent-cyan)] mt-0.5">
                      {r.text}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              Object.keys(audit.counts).length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-7 gap-2">
                  {Object.entries(audit.counts).map(([k, v]) => (
                    <div
                      key={k}
                      className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                    >
                      <div className="text-[10.5px] text-[var(--text-muted)]">
                        {SECTION_LABELS[k] || k}
                      </div>
                      <div className="ak-mono text-[14px] font-bold text-[var(--text-primary)] mt-0.5">
                        {v == null ? "未包含" : String(v)}
                      </div>
                    </div>
                  ))}
                </div>
              )
            )}

            {/* Blocking Errors & Warnings */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div
                className={`p-3 rounded-[2px] border ${
                  audit.errors.length
                    ? "bg-[var(--accent-crimson-soft)] border-[var(--accent-crimson-border)]"
                    : "bg-[var(--bg-inset)]/60 border-[var(--border-default)]"
                }`}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold mb-1.5">
                  {audit.errors.length ? (
                    <AlertTriangle size={13} className="text-[var(--accent-crimson)]" />
                  ) : (
                    <CheckCircle2 size={13} className="text-[var(--accent-emerald)]" />
                  )}
                  <span>阻断错误 (errors · {audit.errors.length})</span>
                </div>
                {audit.errors.length === 0 ? (
                  <div className="text-[11.5px] text-[var(--text-dim)]">无阻断错误</div>
                ) : (
                  <ul className="m-0 pl-4 text-[11.5px] text-[var(--text-primary)] space-y-1 ak-mono">
                    {audit.errors.map((err, i) => (
                      <li key={i}>{typeof err === "string" ? err : JSON.stringify(err)}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div
                className={`p-3 rounded-[2px] border ${
                  audit.warnings.length
                    ? "bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)]"
                    : "bg-[var(--bg-inset)]/60 border-[var(--border-default)]"
                }`}
              >
                <div className="flex items-center gap-1.5 text-[12px] font-semibold mb-1.5">
                  {audit.warnings.length ? (
                    <AlertTriangle size={13} className="text-[var(--accent-amber)]" />
                  ) : (
                    <CheckCircle2 size={13} className="text-[var(--accent-emerald)]" />
                  )}
                  <span>警告信息 (warnings · {audit.warnings.length})</span>
                </div>
                {audit.warnings.length === 0 ? (
                  <div className="text-[11.5px] text-[var(--text-dim)]">无警告信息</div>
                ) : (
                  <ul className="m-0 pl-4 text-[11.5px] text-[var(--text-primary)] space-y-1 ak-mono">
                    {audit.warnings.map((w, i) => (
                      <li key={i}>{typeof w === "string" ? w : JSON.stringify(w)}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Structured Conflicts & Missing Refs Tables */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {/* Conflicts Table */}
              <div className="border border-[var(--border-default)] rounded-[2px] overflow-hidden">
                <div className="px-3 py-2 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between">
                  <span className="text-[12px] font-semibold">冲突列表 (conflicts)</span>
                  <Badge tone={audit.conflicts.length ? "amber" : "emerald"}>
                    {audit.conflicts.length}
                  </Badge>
                </div>
                {audit.conflicts.length === 0 ? (
                  <div className="p-3 text-[11.5px] text-[var(--text-dim)]">无 ID 冲突</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11.5px]">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] text-[var(--text-muted)]">
                          <th className="py-1.5 px-2.5 font-medium">类型</th>
                          <th className="py-1.5 px-2.5 font-medium">目标 ID</th>
                          <th className="py-1.5 px-2.5 font-medium">冲突原因</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] ak-mono">
                        {audit.conflicts.map((c, i) => {
                          const obj = typeof c === "string" ? { kind: "--", id: c, reason: "conflict" } : c;
                          return (
                            <tr key={i} className="hover:bg-[var(--bg-hover)]/40">
                              <td className="py-1.5 px-2.5 text-[var(--text-secondary)]">
                                {obj.kind || "--"}
                              </td>
                              <td className="py-1.5 px-2.5 text-[var(--text-primary)]">{obj.id || "--"}</td>
                              <td className="py-1.5 px-2.5">
                                <Badge tone={obj.reason === "builtin" ? "crimson" : "amber"}>
                                  {obj.reason === "builtin"
                                    ? "builtin (受保护)"
                                    : obj.reason || "existing"}
                                </Badge>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Missing Refs Table */}
              <div className="border border-[var(--border-default)] rounded-[2px] overflow-hidden">
                <div className="px-3 py-2 bg-[var(--bg-elevated)] border-b border-[var(--border-subtle)] flex items-center justify-between">
                  <span className="text-[12px] font-semibold">缺失引用 (missing_refs)</span>
                  <Badge tone={audit.missing_refs.length ? "crimson" : "emerald"}>
                    {audit.missing_refs.length}
                  </Badge>
                </div>
                {audit.missing_refs.length === 0 ? (
                  <div className="p-3 text-[11.5px] text-[var(--text-dim)]">全部关卡 / 干员 / 技能 / 敌人引用有效</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-[11.5px]">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] text-[var(--text-muted)]">
                          <th className="py-1.5 px-2.5 font-medium">引用类型</th>
                          <th className="py-1.5 px-2.5 font-medium">缺失 ID</th>
                          <th className="py-1.5 px-2.5 font-medium">来源归属</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] ak-mono">
                        {audit.missing_refs.map((m, i) => {
                          const obj = typeof m === "string" ? { kind: "--", id: m, owner: "--" } : m;
                          return (
                            <tr key={i} className="hover:bg-[var(--bg-hover)]/40">
                              <td className="py-1.5 px-2.5 text-[var(--text-secondary)]">
                                {obj.kind || "--"}
                              </td>
                              <td className="py-1.5 px-2.5 text-[var(--accent-crimson)]">{obj.id || "--"}</td>
                              <td className="py-1.5 px-2.5 text-[var(--text-muted)]">{obj.owner || "--"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </Panel>
    </div>
  );
}
