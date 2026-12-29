import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  BookOpen,
  CheckCircle2,
  Download,
  FileCheck2,
  Layers,
  Package,
  Play,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Sparkles,
  Swords,
  Trash2,
  Upload,
} from "lucide-react";
import { api, downloadJson, readFileAsText } from "../api/client";
import {
  activateCampaign,
  exportCampaign,
  inspectCampaign,
  type CampaignActivateResp,
  type CampaignInspectResp,
} from "../api/extApi";
import { useApp } from "../store/appStore";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  Input,
  KpiCard,
  PageHeader,
  Panel,
  SegmentedControl,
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

interface MapPackOption {
  id: string;
  name: string;
  theme: string;
  builtin: boolean;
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

function unwrapBundleJson(rawText: string): Record<string, unknown> {
  const raw = rawText.trim();
  if (!raw) throw new Error("请先粘贴或读取 .akbundle.json 内容");
  const parsed = JSON.parse(raw);
  if (
    parsed &&
    typeof parsed === "object" &&
    parsed.bundle &&
    typeof parsed.bundle === "object" &&
    !parsed.schema
  ) {
    return parsed.bundle as Record<string, unknown>;
  }
  return parsed as Record<string, unknown>;
}

export default function StudioBundleView() {
  const { playerId, refreshTick, toast } = useApp();

  const [summary, setSummary] = useState<StudioSummaryData | null>(null);
  const [summaryLoading, setSummaryLoading] = useState<boolean>(false);

  // --- Ext 5: Unified S2 x S3 x S5 Campaign Mod Builder State ---
  const [campaignTab, setCampaignTab] = useState<"export" | "activate">("export");
  const [mapPacks, setMapPacks] = useState<MapPackOption[]>([]);
  const [selectedPackId, setSelectedPackId] = useState<string>("");
  const [campaignInspect, setCampaignInspect] = useState<CampaignInspectResp | null>(null);
  const [inspectLoading, setInspectLoading] = useState<boolean>(false);
  const [campaignName, setCampaignName] = useState<string>("");
  const [campaignDesc, setCampaignDesc] = useState<string>("");
  const [campaignIncTech, setCampaignIncTech] = useState<boolean>(true);
  const [campaignIncRules, setCampaignIncRules] = useState<boolean>(true);
  const [campaignExporting, setCampaignExporting] = useState<boolean>(false);
  const [campaignExportedJson, setCampaignExportedJson] = useState<{
    filename: string;
    sha256: string;
    rawJson: string;
  } | null>(null);

  // Campaign Import & 1-Click Activate
  const [campaignBundleText, setCampaignBundleText] = useState<string>("");
  const [campaignApplyLive, setCampaignApplyLive] = useState<boolean>(true);
  const [campaignActivating, setCampaignActivating] = useState<boolean>(false);
  const [campaignActivateResult, setCampaignActivateResult] =
    useState<CampaignActivateResp | null>(null);

  const campaignFileInputRef = useRef<HTMLInputElement | null>(null);
  const inspectSeqRef = useRef<number>(0);

  // --- Existing Full-Workspace Bundle Export & Audit State ---
  const [bundleName, setBundleName] = useState<string>("rhodes_studio_bundle");
  const [incBuiltin, setIncBuiltin] = useState<boolean>(false);
  const [incMods, setIncMods] = useState<boolean>(true);
  const [incTech, setIncTech] = useState<boolean>(true);
  const [incRules, setIncRules] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportMeta, setExportMeta] = useState<ExportSummaryMeta | null>(null);

  const [bundleText, setBundleText] = useState<string>("");
  const [importMode, setImportMode] = useState<"merge" | "overwrite">("merge");
  const [triggerReload, setTriggerReload] = useState<boolean>(true);
  const [validating, setValidating] = useState<boolean>(false);
  const [dryRunning, setDryRunning] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [audit, setAudit] = useState<BundleAuditResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const runInspectPack = useCallback(
    async (packId: string, silent = false) => {
      if (!packId) {
        setCampaignInspect(null);
        return;
      }
      const reqSeq = ++inspectSeqRef.current;
      setInspectLoading(true);
      try {
        const res = await inspectCampaign(packId);
        if (reqSeq !== inspectSeqRef.current) return;
        setCampaignInspect(res);
      } catch (e: any) {
        if (reqSeq !== inspectSeqRef.current) return;
        setCampaignInspect(null);
        if (!silent) toast(`剧本依赖检测失败: ${e.message}`, "err");
      } finally {
        if (reqSeq === inspectSeqRef.current) setInspectLoading(false);
      }
    },
    [toast],
  );

  const loadSummary = useCallback(
    async (silent = false) => {
      setSummaryLoading(true);
      try {
        const [data, packsData] = await Promise.all([
          api<any>("/api/admin/studio/summary"),
          api<any>("/api/admin/studio/packs").catch(() => null),
        ]);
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

        if (packsData) {
          const rawPacks: any[] = Array.isArray(packsData)
            ? packsData
            : packsData.packs || packsData.items || [];
          const normalized: MapPackOption[] = rawPacks
            .map((p) => ({
              id: String(p?.id || ""),
              name: String(p?.name || p?.id || ""),
              theme: String(p?.theme || "rogue_5"),
              builtin: Boolean(p?.builtin ?? p?.is_builtin),
            }))
            .filter((p) => Boolean(p.id));
          setMapPacks(normalized);

          setSelectedPackId((prev) => {
            if (prev && normalized.some((p) => p.id === prev)) return prev;
            const preferred = normalized.find((p) => !p.builtin) || normalized[0];
            return preferred?.id || "";
          });
        }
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

  // Auto-inspect whenever selected map pack changes
  useEffect(() => {
    if (!selectedPackId) {
      setCampaignInspect(null);
      return;
    }
    const found = mapPacks.find((p) => p.id === selectedPackId);
    if (found) {
      setCampaignName((prev) => prev || `${found.name} 剧本整合包`);
    }
    void runInspectPack(selectedPackId, true);
  }, [selectedPackId, mapPacks, runInspectPack]);

  const handleCampaignExport = async () => {
    if (!selectedPackId) {
      toast("请先选择一个肉鸽地图包 (.akrogue.json)", "warn");
      return;
    }
    setCampaignExporting(true);
    try {
      const selectedMeta = mapPacks.find((p) => p.id === selectedPackId);
      const effName = campaignName.trim() || selectedMeta?.name || selectedPackId;
      const res = await exportCampaign({
        pack_id: selectedPackId,
        name: effName,
        description: campaignDesc.trim(),
        include_tech: campaignIncTech,
        include_rules: campaignIncRules,
      });
      const bundleObj = res.bundle || (res as unknown as Record<string, unknown>);
      const safeSlug = selectedPackId.replace(/[^a-zA-Z0-9_-]+/g, "_") || "campaign";
      const filename = String(res.filename || `${safeSlug}.campaign.akbundle.json`);
      const rawJson = JSON.stringify(bundleObj, null, 2);
      downloadJson(filename, rawJson);
      setCampaignExportedJson({
        filename,
        sha256: String(res.sha256 || (bundleObj as any)?.sha256 || ""),
        rawJson,
      });
      toast(`已导出原创肉鸽剧本包: ${filename}`, "ok");
    } catch (e: any) {
      toast(`导出原创剧本包失败: ${e.message}`, "err");
    } finally {
      setCampaignExporting(false);
    }
  };

  const handleReadCampaignFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      setCampaignBundleText(text);
      setCampaignActivateResult(null);
      toast(`已读取剧本包文件: ${file.name}`, "ok");
    } catch (e: any) {
      toast(`读取剧本文件失败: ${e.message}`, "err");
    }
  };

  const handleCampaignActivate = async () => {
    let bundle: Record<string, unknown>;
    try {
      bundle = unwrapBundleJson(campaignBundleText);
    } catch (e: any) {
      toast(`剧本包 JSON 解析失败: ${e.message}`, "err");
      return;
    }
    setCampaignActivating(true);
    try {
      const res = await activateCampaign({
        bundle,
        player_id: playerId,
        apply_live: campaignApplyLive,
      });
      setCampaignActivateResult(res);
      if (res.ok === false) {
        const errText =
          (Array.isArray(res.errors) && res.errors.length > 0 ? res.errors.join("; ") : "") ||
          res.message ||
          "剧本包未通过审计，未执行激活";
        toast(`剧本激活失败: ${errText}`, "err");
        return;
      }
      toast(
        res.message ||
          `剧本包「${res.pack_name || res.pack_id || "Campaign"}」已导入并激活！`,
        "ok",
      );
      void loadSummary(true);
    } catch (e: any) {
      toast(`导入激活剧本失败: ${e.message}`, "err");
    } finally {
      setCampaignActivating(false);
    }
  };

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

  const handleValidate = async () => {
    let bundle: Record<string, unknown>;
    try {
      bundle = unwrapBundleJson(bundleText);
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
      toast(
        norm.ok ? "整合包 SHA256 与引用审计通过" : "审计发现阻断问题，请查看下方详情",
        norm.ok ? "ok" : "err",
      );
    } catch (e: any) {
      toast(`校验整合包失败: ${e.message}`, "err");
    } finally {
      setValidating(false);
    }
  };

  const handleImport = async (dryRun: boolean) => {
    let bundle: Record<string, unknown>;
    try {
      bundle = unwrapBundleJson(bundleText);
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

  const importSummary =
    audit && audit.kind === "import" && audit.ok && !audit.dry_run ? summarizeImport(audit) : null;

  const missingStorySet = new Set(campaignInspect?.missing_story_ids ?? []);
  const missingLevelSet = new Set(campaignInspect?.missing_level_ids ?? []);

  return (
    <div className="flex flex-col gap-4 pb-6">
      <PageHeader
        code="STUDIO // S4 BUNDLE & CAMPAIGN MOD PACKAGER"
        title="原创剧本打包与整合包审计"
        subtitle="一键将 S2 肉鸽地图、S3 剧情事件与 S5 自定义关卡自动关联打包为可分享的原创剧本 (.akbundle.json)，并支持全量工坊整合包 SHA256 冲突审计。"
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

      {/* Ext 5: Unified S2 x S3 x S5 Campaign Mod Builder Flagship Panel */}
      <Panel
        title="原创肉鸽剧本打包器 (Campaign Mod: S2×S3×S5)"
        code="CAMPAIGN MOD"
        subtitle="以 S2 地图包为主干，自动收集关联的 S3 剧情与 S5 自定义关卡，1 键导出或导入激活"
        accent="yellow"
        reticle
        actions={
          <SegmentedControl
            size="xs"
            value={campaignTab}
            onChange={setCampaignTab}
            options={[
              {
                value: "export",
                label: (
                  <span className="inline-flex items-center gap-1">
                    <Rocket size={11} />
                    检测依赖 &amp; 导出剧本
                  </span>
                ),
              },
              {
                value: "activate",
                label: (
                  <span className="inline-flex items-center gap-1">
                    <Play size={11} />
                    导入并一键激活
                  </span>
                ),
              },
            ]}
          />
        }
        bodyClassName="flex flex-col gap-3.5"
      >
        {campaignTab === "export" ? (
          <>
            {/* Pack selector + re-inspect */}
            <div className="flex items-end gap-2.5 flex-wrap">
              <Field
                label="选择核心 S2 肉鸽地图包 (.akrogue.json)"
                hint="切换后自动分析 S3 剧情与 S5 关卡依赖"
                className="flex-1 min-w-[260px]"
              >
                <Select
                  mono
                  value={selectedPackId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setSelectedPackId(nextId);
                    const found = mapPacks.find((p) => p.id === nextId);
                    setCampaignName(found ? `${found.name} 剧本整合包` : "");
                    setCampaignExportedJson(null);
                  }}
                >
                  {!mapPacks.length && <option value="">(暂无可用地图包)</option>}
                  {mapPacks.map((p) => (
                    <option key={p.id} value={p.id}>
                      {`${p.builtin ? "[内置]" : "[自制]"} ${p.name} (${p.id} · ${p.theme})`}
                    </option>
                  ))}
                </Select>
              </Field>
              <Button
                variant="secondary"
                size="md"
                loading={inspectLoading}
                disabled={!selectedPackId}
                onClick={() => void runInspectPack(selectedPackId, false)}
              >
                <RefreshCw size={12} />
                重新检测依赖
              </Button>
            </div>

            {/* Visual Dependency Checklist */}
            {!selectedPackId ? (
              <EmptyState
                icon={<Layers size={22} />}
                title="未选择肉鸽地图包"
                description="请先在 S2 肉鸽地图工坊创建或保存任意地图包，即可自动聚合依赖并打包分享"
                className="py-6"
              />
            ) : inspectLoading && !campaignInspect ? (
              <div className="py-6 text-center ak-mono text-[12px] text-[var(--text-muted)] border border-dashed border-[var(--border-default)] rounded-[2px]">
                INSPECTING CAMPAIGN DEPENDENCIES (S2 × S3 × S5)...
              </div>
            ) : campaignInspect ? (
              <div className="space-y-3 p-3.5 bg-[var(--bg-elevated)]/65 border border-[var(--border-default)] rounded-[2px]">
                {/* Header Summary */}
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Badge tone={campaignInspect.ready ? "emerald" : "crimson"}>
                      {campaignInspect.ready ? (
                        <CheckCircle2 size={10} />
                      ) : (
                        <AlertTriangle size={10} />
                      )}
                      {campaignInspect.ready ? "依赖完备 · READY" : "存在缺失依赖"}
                    </Badge>
                    <span className="text-[13.5px] font-bold text-[var(--text-primary)]">
                      {campaignInspect.pack_name}
                    </span>
                    <Badge tone="neutral">{campaignInspect.theme || "--"}</Badge>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap ak-mono text-[11px]">
                    <Badge tone="cyan">
                      {campaignInspect.zone_count} 层 · {campaignInspect.node_count} 节点
                    </Badge>
                    <Badge tone={campaignInspect.custom_reward_nodes > 0 ? "yellow" : "neutral"}>
                      <Sparkles size={10} />
                      自定义奖励节点 {campaignInspect.custom_reward_nodes}
                    </Badge>
                    <Badge tone={campaignInspect.boss_clear_nodes > 0 ? "amber" : "neutral"}>
                      <Swords size={10} />
                      Boss 通关结算节点 {campaignInspect.boss_clear_nodes}
                    </Badge>
                  </div>
                </div>

                {/* S3 Stories & S5 Levels Dependency Checklist Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {/* S3 Story Packs */}
                  <div className="p-3 bg-[var(--bg-inset)]/70 border border-[var(--border-subtle)] rounded-[2px] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <BookOpen size={13} className="text-[var(--accent-cyan)]" />
                        关联 S3 剧情事件包
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge tone="cyan">{campaignInspect.story_ids.length} 引用</Badge>
                        {campaignInspect.missing_story_ids.length > 0 && (
                          <Badge tone="crimson">
                            缺失 {campaignInspect.missing_story_ids.length}
                          </Badge>
                        )}
                      </div>
                    </div>
                    {campaignInspect.story_ids.length === 0 &&
                    campaignInspect.missing_story_ids.length === 0 ? (
                      <div className="text-[11.5px] text-[var(--text-dim)]">
                        此地图包未显式引用 S3 自定义剧情事件包
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {Array.from(
                          new Set([
                            ...campaignInspect.story_ids,
                            ...campaignInspect.missing_story_ids,
                          ]),
                        ).map((sid) => {
                          const isMissing = missingStorySet.has(sid);
                          return (
                            <Badge key={sid} tone={isMissing ? "crimson" : "emerald"}>
                              {isMissing ? <AlertTriangle size={10} /> : <CheckCircle2 size={10} />}
                              {sid}
                              {isMissing ? " (缺失)" : " (OK)"}
                            </Badge>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {/* S5 Custom Levels */}
                  <div className="p-3 bg-[var(--bg-inset)]/70 border border-[var(--border-subtle)] rounded-[2px] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <Layers size={13} className="text-[var(--accent-yellow)]" />
                        关联 S5 自定义关卡
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Badge tone="yellow">{campaignInspect.level_ids.length} 引用</Badge>
                        {campaignInspect.missing_level_ids.length > 0 && (
                          <Badge tone="crimson">
                            缺失 {campaignInspect.missing_level_ids.length}
                          </Badge>
                        )}
                      </div>
                    </div>
                    {campaignInspect.level_ids.length === 0 &&
                    campaignInspect.missing_level_ids.length === 0 ? (
                      <div className="text-[11.5px] text-[var(--text-dim)]">
                        此地图包未显式绑定 S5 自定义关卡
                      </div>
                    ) : (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {Array.from(
                          new Set([
                            ...campaignInspect.level_ids,
                            ...campaignInspect.missing_level_ids,
                          ]),
                        ).map((lid) => {
                          const isMissing = missingLevelSet.has(lid);
                          return (
                            <Badge key={lid} tone={isMissing ? "crimson" : "emerald"}>
                              {isMissing ? <AlertTriangle size={10} /> : <CheckCircle2 size={10} />}
                              {lid}
                              {isMissing ? " (缺失)" : " (OK)"}
                            </Badge>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {campaignInspect.warnings && campaignInspect.warnings.length > 0 && (
                  <Banner tone="warn" title="依赖检查提示">
                    <ul className="m-0 pl-4 text-[11.5px] space-y-0.5 ak-mono">
                      {campaignInspect.warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </Banner>
                )}
              </div>
            ) : null}

            {/* Campaign Metadata + Export Options */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <Field label="剧本包标题 (name)">
                <Input
                  compact
                  value={campaignName}
                  onChange={(e) => setCampaignName(e.target.value)}
                  placeholder="如：界园隐藏终局原创剧本"
                />
              </Field>
              <Field label="剧本简介 (description)">
                <Input
                  compact
                  value={campaignDesc}
                  onChange={(e) => setCampaignDesc(e.target.value)}
                  placeholder="说明玩法特色、推荐难度与机制亮点"
                />
              </Field>
            </div>

            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2.5 flex-wrap">
                <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">
                    附带 20 节点科技树
                  </span>
                  <ToggleSwitch
                    checked={campaignIncTech}
                    accent="cyan"
                    onChange={setCampaignIncTech}
                    ariaLabel="剧本导出包含科技树"
                  />
                </div>
                <div className="flex items-center gap-2 px-3 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
                  <span className="text-[11.5px] text-[var(--text-secondary)]">
                    附带无尽/混沌规则
                  </span>
                  <ToggleSwitch
                    checked={campaignIncRules}
                    accent="cyan"
                    onChange={setCampaignIncRules}
                    ariaLabel="剧本导出包含规则配置"
                  />
                </div>
              </div>

              <Button
                variant="primary"
                size="md"
                chamfer
                loading={campaignExporting}
                disabled={!selectedPackId}
                onClick={() => void handleCampaignExport()}
              >
                <Download size={13} />
                一键导出原创剧本包 (.akbundle.json)
              </Button>
            </div>

            {campaignExportedJson && (
              <Banner
                tone="ok"
                title={`已导出剧本包 ${campaignExportedJson.filename}`}
                actions={
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => {
                      setCampaignBundleText(campaignExportedJson.rawJson);
                      setCampaignTab("activate");
                      toast("已载入至一键激活区", "ok");
                    }}
                  >
                    <Play size={11} />
                    前往一键激活测试
                  </Button>
                }
              >
                <div className="flex items-center gap-2 flex-wrap ak-mono text-[11px] mt-0.5">
                  {campaignExportedJson.sha256 && (
                    <Badge tone="emerald">
                      SHA256: {campaignExportedJson.sha256.slice(0, 16)}...
                    </Badge>
                  )}
                  <span>可直接分享给其他玩家，一键导入激活即可开玩。</span>
                </div>
              </Banner>
            )}
          </>
        ) : (
          /* Campaign Tab 2: Import & 1-Click Activate */
          <>
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[12px] text-[var(--text-secondary)]">
                读取任意分享的原创剧本包 (.akbundle.json)，自动导入地图、剧情、关卡绑定并一步激活！
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => campaignFileInputRef.current?.click()}
                >
                  <Upload size={11} />
                  选择剧本 .akbundle.json
                </Button>
                <input
                  ref={campaignFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    void handleReadCampaignFile(e.target.files?.[0] || null);
                    e.target.value = "";
                  }}
                />
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => {
                    setCampaignBundleText("");
                    setCampaignActivateResult(null);
                  }}
                >
                  <Trash2 size={11} />
                  清空
                </Button>
              </div>
            </div>

            <textarea
              rows={7}
              value={campaignBundleText}
              onChange={(e) => setCampaignBundleText(e.target.value)}
              placeholder="粘贴原创剧本 .akbundle.json 内容，或点击右上角「选择剧本 .akbundle.json」..."
              className="ak-textarea ak-mono text-[12px]"
            />

            <div className="flex items-center justify-between gap-3 flex-wrap">
              <label className="inline-flex items-center gap-2.5 px-3 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={campaignApplyLive}
                  onChange={(e) => setCampaignApplyLive(e.target.checked)}
                  className="accent-[var(--accent-yellow)] w-3.5 h-3.5 cursor-pointer"
                />
                <span className="text-[12px] font-medium text-[var(--text-primary)]">
                  若当前在肉鸽局内则立即套用 (apply_live)
                </span>
                <Badge tone="neutral">玩家: {playerId || "default"}</Badge>
              </label>

              <Button
                variant="primary"
                size="md"
                chamfer
                loading={campaignActivating}
                onClick={() => void handleCampaignActivate()}
              >
                <Rocket size={13} />
                导入并一键激活剧本
              </Button>
            </div>

            {campaignActivateResult && (
              <Banner
                tone={campaignActivateResult.ok !== false ? "ok" : "danger"}
                title={
                  campaignActivateResult.ok !== false
                    ? `剧本激活成功：${campaignActivateResult.pack_name || campaignActivateResult.entry_pack_id || campaignActivateResult.pack_id || "Campaign"}`
                    : "剧本激活失败 / 未通过审计"
                }
              >
                {campaignActivateResult.ok !== false ? (
                  <div className="flex items-center gap-2 flex-wrap ak-mono text-[11px] mt-1">
                    {(campaignActivateResult.entry_pack_id || campaignActivateResult.pack_id) && (
                      <Badge tone="yellow">
                        地图包: {campaignActivateResult.entry_pack_id || campaignActivateResult.pack_id}
                      </Badge>
                    )}
                    {campaignActivateResult.story_activated && (
                      <Badge tone="cyan">已激活剧情: {campaignActivateResult.story_activated}</Badge>
                    )}
                    {(campaignActivateResult.bound_carriers !== undefined ||
                      campaignActivateResult.levels_bound !== undefined) && (
                      <Badge tone="emerald">
                        关卡绑定:{" "}
                        {Array.isArray(campaignActivateResult.bound_carriers)
                          ? campaignActivateResult.bound_carriers.length
                          : Array.isArray(campaignActivateResult.levels_bound)
                            ? campaignActivateResult.levels_bound.length
                            : campaignActivateResult.levels_bound}
                      </Badge>
                    )}
                    <Badge
                      tone={
                        campaignActivateResult.applied_live || campaignActivateResult.live_applied
                          ? "emerald"
                          : "neutral"
                      }
                    >
                      {campaignActivateResult.applied_live || campaignActivateResult.live_applied
                        ? `已实时注入局内 (${campaignActivateResult.live_zone_count ?? 0}层/${campaignActivateResult.live_node_count ?? 0}节点)`
                        : "已设为下一局默认剧本"}
                    </Badge>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 flex-wrap ak-mono text-[11px] mt-1">
                    <Badge tone="crimson">未激活 · 审计未通过</Badge>
                    {campaignActivateResult.message && (
                      <span className="text-[var(--accent-crimson)]">
                        {campaignActivateResult.message}
                      </span>
                    )}
                  </div>
                )}
                {campaignActivateResult.errors && campaignActivateResult.errors.length > 0 && (
                  <ul className="m-0 mt-1.5 pl-4 text-[11px] text-[var(--accent-crimson)] ak-mono">
                    {campaignActivateResult.errors.map((err, idx) => (
                      <li key={idx}>{err}</li>
                    ))}
                  </ul>
                )}
                {campaignActivateResult.warnings && campaignActivateResult.warnings.length > 0 && (
                  <ul className="m-0 mt-1.5 pl-4 text-[11px] text-[var(--accent-amber)] ak-mono">
                    {campaignActivateResult.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
              </Banner>
            )}
          </>
        )}
      </Panel>

      {/* Existing Full-Workspace Export Section (Preserved Intact) */}
      <Panel
        title="整合包选择性导出"
        code="EXPORT · AKBUNDLE/V1"
        accent="cyan"
        bodyClassName="flex flex-col gap-3"
      >
        <div className="flex items-end gap-2.5 flex-wrap">
          <Field
            label="整合包名称 (bundle_name)"
            htmlFor="studio-bundle-name"
            className="flex-1 min-w-[240px]"
          >
            <Input
              id="studio-bundle-name"
              mono
              value={bundleName}
              onChange={(e) => setBundleName(e.target.value)}
              placeholder="rhodes_studio_bundle"
            />
          </Field>
          <Button
            variant="primary"
            size="md"
            chamfer
            loading={exporting}
            onClick={() => void handleExport()}
          >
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

      {/* Existing Import & Conflict Audit Gate (Preserved Intact) */}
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
            <Button
              variant="cyan"
              size="sm"
              loading={validating}
              onClick={() => void handleValidate()}
            >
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
                          const obj =
                            typeof c === "string" ? { kind: "--", id: c, reason: "conflict" } : c;
                          return (
                            <tr key={i} className="hover:bg-[var(--bg-hover)]/40">
                              <td className="py-1.5 px-2.5 text-[var(--text-secondary)]">
                                {obj.kind || "--"}
                              </td>
                              <td className="py-1.5 px-2.5 text-[var(--text-primary)]">
                                {obj.id || "--"}
                              </td>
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
                  <div className="p-3 text-[11.5px] text-[var(--text-dim)]">
                    全部关卡 / 干员 / 技能 / 敌人引用有效
                  </div>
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
                          const obj =
                            typeof m === "string" ? { kind: "--", id: m, owner: "--" } : m;
                          return (
                            <tr key={i} className="hover:bg-[var(--bg-hover)]/40">
                              <td className="py-1.5 px-2.5 text-[var(--text-secondary)]">
                                {obj.kind || "--"}
                              </td>
                              <td className="py-1.5 px-2.5 text-[var(--accent-crimson)]">
                                {obj.id || "--"}
                              </td>
                              <td className="py-1.5 px-2.5 text-[var(--text-muted)]">
                                {obj.owner || "--"}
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
          </div>
        )}
      </Panel>
    </div>
  );
}
