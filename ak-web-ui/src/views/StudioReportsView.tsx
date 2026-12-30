import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Archive,
  Award,
  BarChart3,
  Clock,
  Compass,
  ExternalLink,
  Gem,
  RefreshCw,
  Trash2,
  Trophy,
  Users,
} from "lucide-react";
import { api, fmtNum, fmtTime, safeNum } from "../api/client";
import {
  getDirectorReportCard,
  getStageLeaderboard,
  listDirectorArchives,
  type DirectorArchiveSummary,
  type RunReportCard,
  type StageLeaderboardEntry,
  type StageLeaderboardStageOption,
} from "../api/extApi";
import { useApp } from "../store/appStore";
import {
  Badge,
  Button,
  EmptyState,
  KpiCard,
  OperatorClassIcon,
  PageHeader,
  Panel,
  SegmentedControl,
} from "../components";
import {
  BattleTimelineAndSkillAxis,
  DamageCompositionPanel,
  StageLeaderboardPanel,
  normalizeSkillWindows,
  normalizeTimelinePoints,
} from "./studio/BattleTelemetryCharts";

interface ReportSummaryItem {
  id: string;
  stage_id?: string;
  stage_code?: string;
  stage_name?: string;
  mode?: string;
  source?: string;
  note?: string;
  duration_sec?: number;
  duration?: number;
  victory?: boolean;
  is_victory?: boolean;
  result?: string;
  outcome?: string;
  total_damage?: number;
  damage?: number;
  total_dps?: number;
  dps?: number;
  total_heal?: number;
  total_taken?: number;
  created_at?: number;
  timestamp?: number;
  ts?: number;
  operators?: unknown[];
  [key: string]: unknown;
}

interface NormalizedReportOp {
  char_id: string;
  name: string;
  profession: string;
  phys: number;
  arts: number;
  trueDmg: number;
  elem: number;
  dmg: number;
  heal: number;
  taken: number;
  hits: number;
  dps: number;
  skillDmg: number;
  skillSec: number;
  effDmg: number;
  overkill: number;
  barSum: number;
}

function isVictory(r: ReportSummaryItem | null | undefined): boolean {
  if (!r) return false;
  if (typeof r.victory === "boolean") return r.victory;
  if (typeof r.is_victory === "boolean") return r.is_victory;
  const res = String(r.result || r.outcome || "").toUpperCase();
  return res === "WIN" || res === "VICTORY" || res === "PASS" || res === "CLEAR";
}

function resolveEndingBadge(item: {
  victory?: boolean;
  outcome?: string;
  ending?: string;
  ending_id?: string;
  ending_name?: string;
  ending_label?: string;
}): { label: string; tone: "emerald" | "crimson" | "amber" | "cyan" } {
  const endingText = String(item.ending_name || item.ending_label || item.ending || item.ending_id || "").trim();
  const outcome = String(item.outcome || "").trim().toLowerCase();
  const up = endingText.toUpperCase();
  if (
    item.victory === true ||
    outcome === "victory" ||
    up.includes("WIN") ||
    up.includes("CLEAR") ||
    up.includes("结局") ||
    up.includes("通关")
  ) {
    return { label: endingText || "胜利通关", tone: "emerald" };
  }
  if (
    item.victory === false ||
    outcome === "defeat" ||
    outcome === "give_up" ||
    up.includes("FAIL") ||
    up.includes("DEFEAT") ||
    up.includes("阵亡") ||
    up.includes("败北")
  ) {
    return {
      label: endingText || (outcome === "give_up" ? "主动放弃" : "探索终止"),
      tone: "crimson",
    };
  }
  if (endingText) {
    return { label: endingText, tone: "amber" };
  }
  return { label: outcome === "in_progress" ? "进行中归档" : "肉鸽档案", tone: "cyan" };
}

function extractReportOps(rep: any): NormalizedReportOp[] {
  const raw = (rep && (rep.operators || rep.units || rep.chars || rep.entries)) || [];
  const list = Array.isArray(raw) ? raw : Object.values(raw);
  const dur = Math.max(0.01, safeNum(rep && (rep.duration_sec ?? rep.duration), 1));
  return list
    .map((op: any) => {
      const bd = op?.damage_breakdown || op?.breakdown || {};
      const phys = safeNum(op?.physical ?? op?.phys_damage ?? op?.phys_dmg ?? bd.physical ?? bd.phys, 0);
      const arts = safeNum(
        op?.arts_dmg ?? op?.magic ?? op?.arts_damage ?? op?.magic_damage ?? op?.magic_dmg ?? bd.magic ?? bd.arts,
        0,
      );
      const trueDmg = safeNum(op?.true_damage ?? op?.pure_damage ?? op?.true_dmg ?? bd.true ?? bd.pure, 0);
      const elem = safeNum(
        op?.elem_dmg ?? op?.element ?? op?.elemental_damage ?? op?.elem_damage ?? bd.element ?? bd.elemental,
        0,
      );
      const totalSum = phys + arts + trueDmg + elem;
      const dmg = safeNum(op?.total_dmg ?? op?.total_damage ?? op?.damage, totalSum);
      const heal = safeNum(op?.heal ?? op?.total_heal ?? op?.healing, 0);
      const taken = safeNum(op?.dmg_taken ?? op?.taken ?? op?.damage_taken ?? op?.total_taken, 0);
      const hits = safeNum(op?.hits, 0);
      const dps = safeNum(op?.dps, dmg / dur);
      const skillDmg = safeNum(op?.skill_dmg, 0);
      const skillSec = safeNum(op?.skill_sec, 0);
      const effDmg = safeNum(op?.eff_dmg, 0);
      const overkill = safeNum(op?.overkill, 0);
      return {
        char_id: String(op?.char_id || op?.charId || op?.id || ""),
        name: String(op?.name || op?.char_name || op?.char_id || op?.id || "未知干员"),
        profession: String(op?.profession || ""),
        phys,
        arts,
        trueDmg,
        elem,
        dmg,
        heal,
        taken,
        hits,
        dps,
        skillDmg,
        skillSec,
        effDmg,
        overkill,
        barSum: Math.max(dmg, totalSum) + heal,
      };
    })
    .sort((a, b) => b.dmg - a.dmg || b.heal - a.heal);
}

const SEG_COLORS = {
  phys: "#f59e0b",
  arts: "#18b8e8",
  trueDmg: "#94a3b8",
  elem: "#a855f7",
  heal: "#19c37d",
};

export default function StudioReportsView() {
  const { refreshTick, toast, setActiveView } = useApp();

  const [activeTab, setActiveTab] = useState<"battle" | "leaderboard" | "archives">("battle");

  // --- Stage Squad Leaderboard (Module 2B) State ---
  const [lbStages, setLbStages] = useState<StageLeaderboardStageOption[]>([]);
  const [lbEntries, setLbEntries] = useState<StageLeaderboardEntry[]>([]);
  const [lbStageId, setLbStageId] = useState<string>("");
  const [lbVictoryOnly, setLbVictoryOnly] = useState<boolean>(false);
  const [loadingLb, setLoadingLb] = useState<boolean>(false);

  // --- Single-Battle DPS Reports State ---
  const [reports, setReports] = useState<ReportSummaryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [selectedReport, setSelectedReport] = useState<ReportSummaryItem | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);

  const detailSeqRef = useRef<number>(0);
  const selectedIdRef = useRef<string>("");
  selectedIdRef.current = selectedId;

  // --- Ext 3 (Link): Director Run Archives & Report Cards State ---
  const [archives, setArchives] = useState<DirectorArchiveSummary[]>([]);
  const [selectedArchiveId, setSelectedArchiveId] = useState<string>("");
  const [selectedCard, setSelectedCard] = useState<RunReportCard | null>(null);
  const [loadingArchives, setLoadingArchives] = useState<boolean>(false);
  const [loadingCard, setLoadingCard] = useState<boolean>(false);

  const cardSeqRef = useRef<number>(0);
  const selectedArchiveIdRef = useRef<string>("");
  selectedArchiveIdRef.current = selectedArchiveId;

  const loadReportDetail = useCallback(
    async (reportId: string, silent = false) => {
      if (!reportId) return;
      const targetId = String(reportId);
      const reqSeq = ++detailSeqRef.current;
      const selectionChanged = selectedIdRef.current !== targetId;
      setSelectedId(targetId);
      selectedIdRef.current = targetId;
      if (selectionChanged) {
        setSelectedReport(null);
      }
      setLoadingDetail(true);
      try {
        const data = await api<any>(`/api/admin/reports/${encodeURIComponent(targetId)}`);
        if (reqSeq !== detailSeqRef.current || selectedIdRef.current !== targetId) return;
        const reportObj = data.report || data;
        setSelectedReport(reportObj ? { ...reportObj, id: String(reportObj.id || reportObj.report_id || targetId) } : null);
      } catch (e: any) {
        if (reqSeq !== detailSeqRef.current || selectedIdRef.current !== targetId) return;
        setSelectedReport(null);
        if (!silent) toast(`读取战报详情失败: ${e.message}`, "err");
      } finally {
        if (reqSeq === detailSeqRef.current) setLoadingDetail(false);
      }
    },
    [toast],
  );

  const loadReports = useCallback(
    async (silent = false) => {
      setLoadingList(true);
      try {
        const data = await api<any>("/api/admin/reports");
        const list: ReportSummaryItem[] = (
          Array.isArray(data) ? data : data.reports || data.items || []
        ).map((r: any) => ({ ...r, id: String(r.id || r.report_id || "") }));
        setReports(list);

        const curId = selectedIdRef.current;
        const stillExists = list.some((r) => r.id === curId);
        const nextId = stillExists ? curId : list[0]?.id || "";
        if (!nextId) {
          detailSeqRef.current++;
          setSelectedId("");
          setSelectedReport(null);
        } else {
          await loadReportDetail(nextId, true);
        }
      } catch (e: any) {
        if (!silent) toast(`加载战报失败: ${e.message}`, "err");
      } finally {
        setLoadingList(false);
      }
    },
    [loadReportDetail, toast],
  );

  const loadArchiveCard = useCallback(
    async (archiveId: string, silent = false) => {
      if (!archiveId) return;
      const targetId = String(archiveId);
      const reqSeq = ++cardSeqRef.current;
      const selectionChanged = selectedArchiveIdRef.current !== targetId;
      setSelectedArchiveId(targetId);
      selectedArchiveIdRef.current = targetId;
      if (selectionChanged) {
        setSelectedCard(null);
      }
      setLoadingCard(true);
      try {
        const card = await getDirectorReportCard(targetId);
        if (reqSeq !== cardSeqRef.current || selectedArchiveIdRef.current !== targetId) return;
        setSelectedCard(card);
      } catch (e: any) {
        if (reqSeq !== cardSeqRef.current || selectedArchiveIdRef.current !== targetId) return;
        setSelectedCard(null);
        if (!silent) toast(`读取整局战报卡失败: ${e.message}`, "err");
      } finally {
        if (reqSeq === cardSeqRef.current) setLoadingCard(false);
      }
    },
    [toast],
  );

  const loadArchives = useCallback(
    async (silent = false) => {
      setLoadingArchives(true);
      try {
        const list = await listDirectorArchives();
        setArchives(list);
        const curId = selectedArchiveIdRef.current;
        const stillExists = list.some((a) => a.archive_id === curId);
        const nextId = stillExists ? curId : list[0]?.archive_id || "";
        if (!nextId) {
          cardSeqRef.current++;
          setSelectedArchiveId("");
          setSelectedCard(null);
        } else {
          await loadArchiveCard(nextId, true);
        }
      } catch (e: any) {
        if (!silent) toast(`加载肉鸽整局档案失败: ${e.message}`, "err");
      } finally {
        setLoadingArchives(false);
      }
    },
    [loadArchiveCard, toast],
  );

  const loadLeaderboard = useCallback(
    async (silent = false, stageOverride?: string, winOverride?: boolean) => {
      setLoadingLb(true);
      try {
        const res = await getStageLeaderboard({
          stage_id: stageOverride !== undefined ? stageOverride : lbStageId,
          victory_only: winOverride !== undefined ? winOverride : lbVictoryOnly,
          limit: 30,
        });
        setLbStages(res.stages);
        setLbEntries(res.entries);
      } catch (e: any) {
        if (!silent) toast(`加载同关卡排行榜失败: ${e.message}`, "err");
      } finally {
        setLoadingLb(false);
      }
    },
    [lbStageId, lbVictoryOnly, toast],
  );

  useEffect(() => {
    void loadReports(true);
    void loadArchives(true);
    void loadLeaderboard(true);
  }, [refreshTick, loadReports, loadArchives, loadLeaderboard]);

  const handleDeleteReport = async (reportId: string) => {
    if (!reportId || !selectedReport || selectedReport.id !== selectedId || reportId !== selectedId) {
      return;
    }
    try {
      await api(`/api/admin/reports/${encodeURIComponent(reportId)}`, { method: "DELETE" });
      toast("已删除战报", "ok");
      if (selectedIdRef.current === reportId) {
        detailSeqRef.current++;
        setSelectedId("");
        setSelectedReport(null);
      }
      await loadReports(true);
      await loadLeaderboard(true);
    } catch (e: any) {
      toast(`删除战报失败: ${e.message}`, "err");
    }
  };

  const handleClearReports = async () => {
    if (!reports.length) return;
    if (!window.confirm(`确定清空全部 ${reports.length} 份战斗战报吗？`)) return;
    try {
      await api("/api/admin/reports/clear", { method: "POST", body: {} });
      detailSeqRef.current++;
      setReports([]);
      setLbStages([]);
      setLbEntries([]);
      setSelectedId("");
      setSelectedReport(null);
      toast("已清空全部战报", "ok");
    } catch (e: any) {
      toast(`清空战报失败: ${e.message}`, "err");
    }
  };

  const detailComputed = useMemo(() => {
    if (!selectedReport) return null;
    const ops = extractReportOps(selectedReport);
    const dur = safeNum(selectedReport.duration_sec ?? selectedReport.duration, 0);
    const totalDmg = safeNum(
      selectedReport.total_damage,
      ops.reduce((s, o) => s + o.dmg, 0),
    );
    const totalDps = safeNum(selectedReport.total_dps, dur > 0 ? totalDmg / dur : 0);
    const totalHeal = safeNum(
      selectedReport.total_heal,
      ops.reduce((s, o) => s + o.heal, 0),
    );
    const totalTaken = safeNum(
      selectedReport.total_taken,
      ops.reduce((s, o) => s + o.taken, 0),
    );
    const maxBar = Math.max(1, ...ops.map((o) => o.barSum));
    const bdRaw = (selectedReport.damage_breakdown as Record<string, unknown>) || {};
    const physTotal = safeNum(bdRaw.phys_dmg, ops.reduce((s, o) => s + o.phys, 0));
    const artsTotal = safeNum(bdRaw.arts_dmg, ops.reduce((s, o) => s + o.arts, 0));
    const trueTotal = safeNum(bdRaw.true_dmg, ops.reduce((s, o) => s + o.trueDmg, 0));
    const elemTotal = safeNum(bdRaw.elem_dmg, ops.reduce((s, o) => s + o.elem, 0));
    const effTotal = safeNum(
      selectedReport.total_eff_dmg,
      ops.reduce((s, o) => s + o.effDmg, 0),
    );
    const overkillTotal = safeNum(
      selectedReport.total_overkill,
      ops.reduce((s, o) => s + o.overkill, 0),
    );
    const skillTotal = safeNum(
      selectedReport.total_skill_dmg,
      ops.reduce((s, o) => s + o.skillDmg, 0),
    );
    const timeline = normalizeTimelinePoints(selectedReport.timeline);
    const skillWindows = normalizeSkillWindows(selectedReport.skill_windows, dur);
    const peakDps = safeNum(
      selectedReport.peak_dps,
      timeline.length > 0
        ? Math.max(...timeline.map((p) => Math.max(p.dps5, p.dps)))
        : totalDps,
    );
    return {
      ops,
      dur,
      totalDmg,
      totalDps,
      peakDps,
      totalHeal,
      totalTaken,
      maxBar,
      physTotal,
      artsTotal,
      trueTotal,
      elemTotal,
      effTotal,
      overkillTotal,
      skillTotal,
      timeline,
      skillWindows,
    };
  }, [selectedReport]);

  const cardComputed = useMemo(() => {
    if (!selectedCard) return null;
    const dpsSummary = selectedCard.dps_summary || null;
    const rawOps =
      (Array.isArray(dpsSummary?.operators) && dpsSummary.operators.length > 0
        ? dpsSummary.operators
        : selectedCard.operators || selectedCard.dps_breakdown) || [];
    const ops = (Array.isArray(rawOps) ? rawOps : [])
      .map((op) => {
        const dmg = safeNum(op.total_damage ?? op.total_dmg ?? op.damage, 0);
        const dps = safeNum(op.avg_dps ?? op.dps, 0);
        return {
          char_id: String(op.char_id || ""),
          name: String(op.char_name || op.name || op.char_id || "未知干员"),
          profession: String(op.profession || ""),
          dmg,
          dps,
          heal: safeNum(op.heal, 0),
          battles: safeNum(op.battles, 0),
        };
      })
      .sort((a, b) => b.dmg - a.dmg || b.dps - a.dps);

    const maxOpDmg = Math.max(1, ...ops.map((o) => o.dmg));
    const totalDmg = safeNum(
      dpsSummary?.total_damage ?? selectedCard.total_damage,
      ops.reduce((s, o) => s + o.dmg, 0),
    );
    const battlesCount = safeNum(
      dpsSummary?.battles_count ?? dpsSummary?.battle_count ?? selectedCard.battles_cleared,
      0,
    );
    const zoneCount = safeNum(
      selectedCard.zones_count ?? selectedCard.zone_reached ?? selectedCard.max_zone,
      0,
    );
    const avgDps = safeNum(
      dpsSummary?.total_dps ?? selectedCard.avg_dps,
      ops.reduce((s, o) => s + o.dps, 0),
    );
    const rawMvp = dpsSummary?.mvp_char || selectedCard.mvp || (ops[0] ? ops[0] : null);
    const mvp = rawMvp
      ? {
          char_id: String(rawMvp.char_id || ""),
          name: String(
            ("char_name" in rawMvp ? rawMvp.char_name : undefined) ||
              rawMvp.name ||
              rawMvp.char_id ||
              "--",
          ),
          dmg: safeNum(
            ("total_damage" in rawMvp ? rawMvp.total_damage : undefined) ??
              ("dmg" in rawMvp ? (rawMvp as { dmg?: number }).dmg : undefined) ??
              ("damage" in rawMvp ? rawMvp.damage : undefined),
            0,
          ),
          dps: safeNum(
            ("avg_dps" in rawMvp ? rawMvp.avg_dps : undefined) ??
              ("dps" in rawMvp ? rawMvp.dps : undefined),
            0,
          ),
        }
      : null;

    const relics = (selectedCard.core_relics || selectedCard.relics || []).map((r, i) =>
      typeof r === "string"
        ? { id: r, name: r, description: "" }
        : {
            id: String(r.id || r.relic_id || `relic_${i}`),
            name: String(r.name || r.id || r.relic_id || `藏品 #${i + 1}`),
            description: String(r.description || ""),
          },
    );
    const rawSquad = selectedCard.squad_roster || selectedCard.squad || selectedCard.troop || [];
    const squad = rawSquad.map((m, i) =>
      typeof m === "string"
        ? { char_id: m, name: m, profession: "", level: undefined, evolve: undefined }
        : {
            char_id: String(m.char_id || m.charId || `op_${i}`),
            name: String(m.name || m.char_id || m.charId || `干员 #${i + 1}`),
            profession: String(m.profession || ""),
            level: m.level,
            evolve: m.evolve_phase ?? m.evolvePhase,
          },
    );
    const zoneMvps = Array.isArray(selectedCard.zone_mvps) ? selectedCard.zone_mvps : [];
    const zoneBattles = Array.isArray(dpsSummary?.zone_battles) ? dpsSummary.zone_battles : [];
    const endingMeta = resolveEndingBadge(selectedCard);
    return {
      ops,
      maxOpDmg,
      totalDmg,
      battlesCount,
      zoneCount,
      avgDps,
      mvp,
      relics,
      squad,
      zoneMvps,
      zoneBattles,
      endingMeta,
    };
  }, [selectedCard]);

  const matchedReport =
    selectedReport && selectedReport.id === selectedId ? selectedReport : null;

  return (
    <div className="flex flex-col gap-4 pb-6">
      <PageHeader
        code="STUDIO // S1 COMBAT TELEMETRY & RUN ARCHIVES"
        title="战斗 DPS 战报墙与整局档案"
        subtitle="实时记录客户端单场战斗伤害构成（物理 / 法术 / 真实 / 元素），并汇总集成战略整局战报卡（结局、种子、楼层 MVP 与核心藏品）。"
        badge={
          <div className="flex items-center gap-1.5">
            <Badge tone="neutral">{reports.length} 份单场战报</Badge>
            <Badge tone="cyan">{archives.length} 份整局档案</Badge>
          </div>
        }
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <SegmentedControl
              size="sm"
              value={activeTab}
              onChange={setActiveTab}
              options={[
                {
                  value: "battle",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <BarChart3 size={12} />
                      单场 DPS 战报
                    </span>
                  ),
                },
                {
                  value: "leaderboard",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <Trophy size={12} />
                      同关卡阵容排行榜
                    </span>
                  ),
                },
                {
                  value: "archives",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <Archive size={12} />
                      肉鸽整局战报档案 (Run Cards)
                    </span>
                  ),
                },
              ]}
            />
            {activeTab === "battle" ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={loadingList}
                  onClick={() => void loadReports(false)}
                >
                  <RefreshCw size={12} />
                  刷新战报
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={!reports.length}
                  onClick={() => void handleClearReports()}
                >
                  <Trash2 size={12} />
                  清空全部
                </Button>
              </>
            ) : activeTab === "leaderboard" ? (
              <Button
                variant="secondary"
                size="sm"
                loading={loadingLb}
                onClick={() => void loadLeaderboard(false)}
              >
                <RefreshCw size={12} />
                刷新排行榜
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                loading={loadingArchives}
                onClick={() => void loadArchives(false)}
              >
                <RefreshCw size={12} />
                刷新档案
              </Button>
            )}
          </div>
        }
      />

      {activeTab === "battle" ? (
        /* ==================== Single-Battle DPS Reports (Preserved Intact) ==================== */
        <div className="grid grid-cols-1 lg:grid-cols-[310px_minmax(0,1fr)] gap-4 items-start">
          {/* Left: Report List */}
          <Panel
            title="历史战报列表"
            code={`${reports.length} LOGS`}
            bodyClassName="flex flex-col gap-2 max-h-[740px] overflow-y-auto ak-scroll !p-2.5"
          >
            {reports.length === 0 ? (
              <EmptyState
                icon={<BarChart3 size={22} />}
                title="暂无战斗战报"
                description="通过游戏内战斗结算或 POST /api/admin/reports 写入战报后将显示在此处。"
              />
            ) : (
              reports.map((r) => {
                const win = isVictory(r);
                const selected = r.id === selectedId;
                const code = r.stage_code || r.stage_id || "--";
                const name = r.stage_name && r.stage_name !== code ? r.stage_name : "";
                const dur = safeNum(r.duration_sec ?? r.duration, 0);
                const dmg = safeNum(r.total_damage ?? r.damage, 0);
                const dps = safeNum(r.total_dps ?? r.dps, dur > 0 ? dmg / dur : 0);
                const ts = r.timestamp ?? r.created_at ?? r.ts ?? 0;

                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => void loadReportDetail(r.id)}
                    className={`relative w-full text-left p-2.5 pl-3.5 rounded-[2px] border transition-colors cursor-pointer ${
                      selected
                        ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--border-strong)]"
                        : "bg-[var(--bg-inset)]/60 text-[var(--text-primary)] border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span
                      className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                        win ? "bg-[var(--accent-emerald)]" : "bg-[var(--accent-crimson)]"
                      }`}
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold truncate">
                        {code}
                        {name ? ` · ${name}` : ""}
                      </span>
                      <Badge tone={win ? "emerald" : "crimson"}>{win ? "胜利" : "失败"}</Badge>
                    </div>

                    <div
                      className={`ak-mono text-[10.5px] flex items-center gap-3 mt-1.5 ${
                        selected ? "text-[var(--active-text)]/80" : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <span className="inline-flex items-center gap-1">
                        <Clock size={10} />
                        {fmtNum(dur, 1)}s
                      </span>
                      <span>伤 {fmtNum(dmg)}</span>
                      <span>DPS {fmtNum(dps, 1)}</span>
                    </div>

                    <div
                      className={`ak-mono text-[9.5px] mt-1 ${
                        selected ? "text-[var(--active-text)]/60" : "text-[var(--text-dim)]"
                      }`}
                    >
                      {fmtTime(ts)}
                    </div>
                  </button>
                );
              })
            )}
          </Panel>

          {/* Right: Report Detail Breakdown */}
          <Panel
            title={
              matchedReport
                ? `${matchedReport.stage_code || matchedReport.stage_id || "--"}${
                    matchedReport.stage_name &&
                    matchedReport.stage_name !==
                      (matchedReport.stage_code || matchedReport.stage_id)
                      ? ` · ${matchedReport.stage_name}`
                      : ""
                  }`
                : "干员 DPS 构成与治疗 / 承伤明细"
            }
            code={matchedReport ? matchedReport.mode || "NORMAL" : "DETAIL"}
            accent={matchedReport ? (isVictory(matchedReport) ? "emerald" : "crimson") : "none"}
            actions={
              matchedReport && (
                <div className="flex items-center gap-2">
                  <Badge tone={isVictory(matchedReport) ? "emerald" : "crimson"}>
                    {isVictory(matchedReport) ? "MISSION ACCOMPLISHED" : "MISSION FAILED"}
                  </Badge>
                  <Button
                    variant="danger"
                    size="xs"
                    disabled={loadingDetail || matchedReport.id !== selectedId}
                    onClick={() => void handleDeleteReport(matchedReport.id)}
                  >
                    <Trash2 size={11} />
                    删除此战报
                  </Button>
                </div>
              )
            }
            bodyClassName="flex flex-col gap-4"
          >
            {!matchedReport || !detailComputed ? (
              <EmptyState
                icon={<BarChart3 size={24} />}
                title={
                  loadingDetail
                    ? "正在读取战报详情..."
                    : selectedId
                      ? "战报详情加载失败"
                      : "未选择战报"
                }
                description={
                  selectedId && !loadingDetail
                    ? "未能加载当前选中战报的详情，请重试或选择其他战报。"
                    : "请从左侧列表选择一份战斗战报，查看每位干员的伤害类型分布、治疗量与承伤数据。"
                }
              />
            ) : (
              <>
                {/* 6 KPI Summary Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
                  <KpiCard
                    label="团队总伤害"
                    code="DMG"
                    value={fmtNum(detailComputed.totalDmg)}
                    accent="yellow"
                  />
                  <KpiCard
                    label="团队 DPS"
                    code="DPS"
                    value={fmtNum(detailComputed.totalDps, 1)}
                    accent="cyan"
                  />
                  <KpiCard
                    label="5s 峰值 DPS"
                    code="PEAK"
                    value={fmtNum(detailComputed.peakDps, 1)}
                    accent="yellow"
                  />
                  <KpiCard
                    label="总治疗量"
                    code="HEAL"
                    value={fmtNum(detailComputed.totalHeal)}
                    accent="emerald"
                  />
                  <KpiCard
                    label="总承伤"
                    code="TAKEN"
                    value={fmtNum(detailComputed.totalTaken)}
                    accent="crimson"
                  />
                  <KpiCard
                    label="战斗时长"
                    code="TIME"
                    value={`${fmtNum(detailComputed.dur, 1)}s`}
                    accent="neutral"
                  />
                </div>

                {/* 4-Type Damage Composition + Effective vs Overkill Bar */}
                <DamageCompositionPanel
                  physDmg={detailComputed.physTotal}
                  artsDmg={detailComputed.artsTotal}
                  trueDmg={detailComputed.trueTotal}
                  elemDmg={detailComputed.elemTotal}
                  totalDmg={detailComputed.totalDmg}
                  effDmg={detailComputed.effTotal}
                  overkillDmg={detailComputed.overkillTotal}
                  skillDmg={detailComputed.skillTotal}
                />

                {/* 1Hz Interactive SVG Timeline Replay + Aligned Skill Axis Gantt Track */}
                <BattleTimelineAndSkillAxis
                  timeline={detailComputed.timeline}
                  skillWindows={detailComputed.skillWindows}
                  durationSec={detailComputed.dur}
                  peakDps={detailComputed.peakDps}
                />

                {/* Legend */}
                <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="flex items-center gap-4 flex-wrap text-[11.5px] text-[var(--text-secondary)]">
                    {[
                      { label: "物理伤害", color: SEG_COLORS.phys },
                      { label: "法术伤害", color: SEG_COLORS.arts },
                      { label: "真实伤害", color: SEG_COLORS.trueDmg },
                      { label: "元素伤害", color: SEG_COLORS.elem },
                      { label: "治疗量", color: SEG_COLORS.heal },
                    ].map((item) => (
                      <span key={item.label} className="inline-flex items-center gap-1.5">
                        <span
                          className="inline-block w-2.5 h-2.5 rounded-[1px]"
                          style={{ backgroundColor: item.color }}
                        />
                        <span>{item.label}</span>
                      </span>
                    ))}
                  </div>
                  {matchedReport.note && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                      备注：{matchedReport.note}
                    </span>
                  )}
                </div>

                {/* Stacked Horizontal Damage Bars */}
                {detailComputed.ops.length === 0 ? (
                  <div className="py-8 text-center text-[12px] text-[var(--text-dim)] border border-dashed border-[var(--border-default)] rounded-[2px]">
                    此战报暂无干员明细数据
                  </div>
                ) : (
                  <div className="flex flex-col gap-2">
                    {detailComputed.ops.map((o, idx) => {
                      const pW = (o.phys / detailComputed.maxBar) * 100;
                      const aW = (o.arts / detailComputed.maxBar) * 100;
                      const tW = (o.trueDmg / detailComputed.maxBar) * 100;
                      const eW = (o.elem / detailComputed.maxBar) * 100;
                      const hW = (o.heal / detailComputed.maxBar) * 100;
                      const fallbackDmg = o.phys + o.arts + o.trueDmg + o.elem === 0 && o.dmg > 0;
                      const fbW = fallbackDmg ? (o.dmg / detailComputed.maxBar) * 100 : 0;

                      return (
                        <div
                          key={`${o.char_id}-${idx}`}
                          className="grid grid-cols-[140px_minmax(0,1fr)_96px] sm:grid-cols-[164px_minmax(0,1fr)_124px] items-center gap-3 px-2.5 py-1.5 bg-[var(--bg-elevated)]/60 border border-[var(--border-subtle)] rounded-[2px]"
                        >
                          <div className="flex items-center gap-2 min-w-0" title={o.char_id || o.name}>
                            {o.profession && o.profession !== "UNKNOWN" ? (
                              <OperatorClassIcon profession={o.profession} size={13} boxed />
                            ) : (
                              <span className="ak-mono text-[10px] text-[var(--text-dim)] w-4 text-center">
                                {String(idx + 1).padStart(2, "0")}
                              </span>
                            )}
                            <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                              {o.name}
                            </span>
                          </div>

                          <div
                            className="h-4 w-full bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[1px] overflow-hidden flex"
                            title={`物理 ${fmtNum(o.phys)} / 法术 ${fmtNum(o.arts)} / 真实 ${fmtNum(o.trueDmg)} / 元素 ${fmtNum(o.elem)} / 治疗 ${fmtNum(o.heal)}`}
                          >
                            {fallbackDmg && (
                              <div
                                style={{ width: `${fbW.toFixed(2)}%`, backgroundColor: SEG_COLORS.phys }}
                                className="h-full"
                              />
                            )}
                            {pW > 0 && (
                              <div
                                style={{ width: `${pW.toFixed(2)}%`, backgroundColor: SEG_COLORS.phys }}
                                className="h-full"
                              />
                            )}
                            {aW > 0 && (
                              <div
                                style={{ width: `${aW.toFixed(2)}%`, backgroundColor: SEG_COLORS.arts }}
                                className="h-full"
                              />
                            )}
                            {tW > 0 && (
                              <div
                                style={{ width: `${tW.toFixed(2)}%`, backgroundColor: SEG_COLORS.trueDmg }}
                                className="h-full"
                              />
                            )}
                            {eW > 0 && (
                              <div
                                style={{ width: `${eW.toFixed(2)}%`, backgroundColor: SEG_COLORS.elem }}
                                className="h-full"
                              />
                            )}
                            {hW > 0 && (
                              <div
                                style={{ width: `${hW.toFixed(2)}%`, backgroundColor: SEG_COLORS.heal }}
                                className="h-full"
                              />
                            )}
                          </div>

                          <div className="ak-mono text-right leading-tight">
                            <div className="text-[12px] font-bold text-[var(--text-primary)]">
                              {fmtNum(o.dmg)}
                            </div>
                            <div className="text-[10px] text-[var(--accent-cyan)]">
                              {fmtNum(o.dps, 1)} /s
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Detailed Table */}
                {detailComputed.ops.length > 0 && (
                  <div className="overflow-x-auto border border-[var(--border-default)] rounded-[2px]">
                    <table className="w-full text-left border-collapse text-[12px]">
                      <thead>
                        <tr className="bg-[var(--bg-elevated)] border-b border-[var(--border-default)] text-[var(--text-muted)] text-[11px]">
                          <th className="py-2 px-3 font-medium">干员</th>
                          <th className="py-2 px-2.5 font-medium text-right">总伤害</th>
                          <th className="py-2 px-2.5 font-medium text-right">DPS</th>
                          <th className="py-2 px-2.5 font-medium text-right">物理</th>
                          <th className="py-2 px-2.5 font-medium text-right">法术</th>
                          <th className="py-2 px-2.5 font-medium text-right">真实</th>
                          <th className="py-2 px-2.5 font-medium text-right">元素</th>
                          <th className="py-2 px-2.5 font-medium text-right">技能期伤害</th>
                          <th className="py-2 px-2.5 font-medium text-right">有效 / 过量</th>
                          <th className="py-2 px-2.5 font-medium text-right">治疗</th>
                          <th className="py-2 px-2.5 font-medium text-right">承伤</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)] ak-mono">
                        {detailComputed.ops.map((o, idx) => (
                          <tr key={`row-${o.char_id}-${idx}`} className="hover:bg-[var(--bg-hover)]/45">
                            <td className="py-2 px-3 font-sans font-semibold text-[var(--text-primary)]">
                              {o.name}
                            </td>
                            <td className="py-2 px-2.5 text-right font-semibold text-[var(--text-primary)]">
                              {fmtNum(o.dmg)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--accent-cyan)]">
                              {fmtNum(o.dps, 1)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--text-secondary)]">
                              {fmtNum(o.phys)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--text-secondary)]">
                              {fmtNum(o.arts)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--text-secondary)]">
                              {fmtNum(o.trueDmg)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--text-secondary)]">
                              {fmtNum(o.elem)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--accent-cyan)]">
                              {o.skillDmg > 0
                                ? `${fmtNum(o.skillDmg)}${o.skillSec > 0 ? ` (${fmtNum(o.skillSec, 1)}s)` : ""}`
                                : "--"}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--text-secondary)]">
                              {o.effDmg > 0 || o.overkill > 0
                                ? `${fmtNum(o.effDmg)} / ${fmtNum(o.overkill)}`
                                : "--"}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--accent-emerald)]">
                              {fmtNum(o.heal)}
                            </td>
                            <td className="py-2 px-2.5 text-right text-[var(--accent-amber)]">
                              {fmtNum(o.taken)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </Panel>
        </div>
      ) : activeTab === "leaderboard" ? (
        /* ==================== Module 2B: Stage Squad Leaderboard ==================== */
        <StageLeaderboardPanel
          stages={lbStages}
          entries={lbEntries}
          selectedStageId={lbStageId}
          victoryOnly={lbVictoryOnly}
          loading={loadingLb}
          onChangeStage={(sid) => {
            setLbStageId(sid);
            void loadLeaderboard(false, sid, lbVictoryOnly);
          }}
          onChangeVictoryOnly={(vo) => {
            setLbVictoryOnly(vo);
            void loadLeaderboard(false, lbStageId, vo);
          }}
          onRefresh={() => void loadLeaderboard(false)}
          onInspectReport={(rid) => {
            setActiveTab("battle");
            void loadReportDetail(rid);
          }}
        />
      ) : (
        /* ==================== Ext 3 (Link): Run Archives & Battle Report Cards ==================== */
        <div className="grid grid-cols-1 lg:grid-cols-[315px_minmax(0,1fr)] gap-4 items-start">
          {/* Left: Saved Run Archives List */}
          <Panel
            title="肉鸽整局档案列表"
            code={`${archives.length} RUNS`}
            accent="cyan"
            bodyClassName="flex flex-col gap-2 max-h-[760px] overflow-y-auto ak-scroll !p-2.5"
          >
            {archives.length === 0 ? (
              <EmptyState
                icon={<Archive size={22} />}
                title={loadingArchives ? "正在读取整局档案..." : "暂无整局战报档案"}
                description="在肉鸽导演台归档一局集成战略对局后，即可在此查看整局 MVP、伤害榜、核心藏品与复刻入口。"
                action={
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => setActiveView("studio-map")}
                  >
                    <Compass size={12} />
                    前往 S2 地图工坊
                  </Button>
                }
              />
            ) : (
              archives.map((arc) => {
                const selected = arc.archive_id === selectedArchiveId;
                const endMeta = resolveEndingBadge(arc);
                const zoneNum = arc.zones_count ?? arc.zone_reached ?? arc.max_zone ?? 0;
                const battleNum = arc.battles_count ?? arc.battles_cleared;

                return (
                  <button
                    key={arc.archive_id}
                    type="button"
                    onClick={() => void loadArchiveCard(arc.archive_id)}
                    className={`relative w-full text-left p-2.5 pl-3.5 rounded-[2px] border transition-colors cursor-pointer ${
                      selected
                        ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--border-strong)]"
                        : "bg-[var(--bg-inset)]/60 text-[var(--text-primary)] border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <span
                      className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                        endMeta.tone === "emerald"
                          ? "bg-[var(--accent-emerald)]"
                          : endMeta.tone === "crimson"
                            ? "bg-[var(--accent-crimson)]"
                            : "bg-[var(--accent-yellow)]"
                      }`}
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold truncate">
                        {arc.title || arc.theme_name || arc.theme || arc.archive_id}
                      </span>
                      <Badge tone={endMeta.tone}>{endMeta.label}</Badge>
                    </div>
                    <div
                      className={`ak-mono text-[10.5px] flex items-center gap-2.5 flex-wrap mt-1.5 ${
                        selected ? "text-[var(--active-text)]/80" : "text-[var(--text-secondary)]"
                      }`}
                    >
                      <span>Z{zoneNum}</span>
                      {arc.seed !== undefined && arc.seed !== "" && (
                        <span>SEED {String(arc.seed)}</span>
                      )}
                      {battleNum !== undefined && <span>{battleNum} 战</span>}
                      {arc.relic_count !== undefined && <span>藏品 {arc.relic_count}</span>}
                    </div>
                    <div
                      className={`ak-mono text-[9.5px] mt-1 ${
                        selected ? "text-[var(--active-text)]/60" : "text-[var(--text-dim)]"
                      }`}
                    >
                      {fmtTime(arc.created_at ?? arc.updated_at)}
                    </div>
                  </button>
                );
              })
            )}
          </Panel>

          {/* Right: Full Run Report Card */}
          <Panel
            title={
              selectedCard
                ? selectedCard.title ||
                  selectedCard.theme_name ||
                  selectedCard.theme ||
                  selectedCard.archive_id
                : "肉鸽整局战报卡 (Run Report Card)"
            }
            code={selectedCard ? selectedCard.theme || "RUN CARD" : "REPORT CARD"}
            accent={cardComputed?.endingMeta.tone === "crimson" ? "crimson" : "yellow"}
            reticle
            actions={
              <div className="flex items-center gap-2 flex-wrap">
                {cardComputed && (
                  <Badge tone={cardComputed.endingMeta.tone}>
                    {cardComputed.endingMeta.label}
                  </Badge>
                )}
                {selectedCard?.seed !== undefined && selectedCard.seed !== "" && (
                  <Badge tone="neutral">SEED: {String(selectedCard.seed)}</Badge>
                )}
                <Button
                  variant="primary"
                  size="xs"
                  chamfer
                  onClick={() => setActiveView("studio-map")}
                >
                  <ExternalLink size={11} />
                  前往地图工坊编辑 / 复刻
                </Button>
              </div>
            }
            bodyClassName="flex flex-col gap-4"
          >
            {!selectedCard || !cardComputed ? (
              <EmptyState
                icon={<Trophy size={24} />}
                title={loadingCard ? "正在读取整局战报卡..." : "未选择整局档案"}
                description="请从左侧列表选择一份肉鸽整局档案，查看完整结局徽章、随机种子、楼层 MVP、干员伤害占比、核心藏品与编队阵容。"
              />
            ) : (
              <>
                {/* Run Overview KPI Cards */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                  <KpiCard
                    label="探索楼层"
                    code="ZONE"
                    value={`${cardComputed.zoneCount} 层`}
                    accent="yellow"
                  />
                  <KpiCard
                    label="作战场次"
                    code="BATTLES"
                    value={fmtNum(cardComputed.battlesCount)}
                    accent="cyan"
                  />
                  <KpiCard
                    label="整局总伤害"
                    code="DMG"
                    value={fmtNum(cardComputed.totalDmg)}
                    accent="emerald"
                  />
                  <KpiCard
                    label="核心藏品"
                    code="RELICS"
                    value={cardComputed.relics.length}
                    accent="neutral"
                  />
                  <KpiCard
                    label="小队规模"
                    code="SQUAD"
                    value={`${cardComputed.squad.length} 名`}
                    accent="neutral"
                  />
                </div>

                {/* Overall MVP & Zone MVP / Zone Battles Strip */}
                {(cardComputed.mvp ||
                  cardComputed.zoneMvps.length > 0 ||
                  cardComputed.zoneBattles.length > 0) && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                      <Trophy size={13} className="text-[var(--accent-yellow)]" />
                      <span>整局 MVP &amp; 关键战役记录 (MVP &amp; Battles)</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
                      {cardComputed.mvp && (
                        <div className="p-2.5 bg-[var(--accent-yellow-soft)] border border-[var(--accent-yellow-border)] rounded-[2px] flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="ak-mono text-[9.5px] text-[var(--accent-yellow)] endfield:text-[#7c6500] font-semibold">
                              RUN MVP
                            </div>
                            <div className="text-[13px] font-bold text-[var(--text-primary)] truncate">
                              {cardComputed.mvp.name}
                            </div>
                            <div className="ak-mono text-[10px] text-[var(--text-muted)]">
                              伤 {fmtNum(cardComputed.mvp.dmg)}
                              {cardComputed.mvp.dps > 0 ? ` · DPS ${fmtNum(cardComputed.mvp.dps, 1)}` : ""}
                            </div>
                          </div>
                          <Award size={18} className="text-[var(--accent-yellow)] shrink-0" />
                        </div>
                      )}
                      {cardComputed.zoneMvps.map((zm, idx) => (
                        <div
                          key={`${zm.zone}-${idx}`}
                          className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="ak-mono text-[10px] text-[var(--accent-cyan)]">
                              {zm.zone_name || `第 ${zm.zone} 层 MVP`}
                            </span>
                            {zm.stage && (
                              <span className="ak-mono text-[9.5px] text-[var(--text-dim)] truncate">
                                {zm.stage}
                              </span>
                            )}
                          </div>
                          <div className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate mt-0.5">
                            {zm.name || zm.char_id || "--"}
                          </div>
                          <div className="ak-mono text-[10px] text-[var(--text-muted)] mt-0.5">
                            {zm.damage !== undefined ? `伤 ${fmtNum(zm.damage)}` : ""}
                            {zm.dps !== undefined ? ` · DPS ${fmtNum(zm.dps, 1)}` : ""}
                          </div>
                        </div>
                      ))}
                      {cardComputed.zoneMvps.length === 0 &&
                        cardComputed.zoneBattles.slice(0, 3).map((zb, idx) => (
                          <div
                            key={`${zb.id || zb.stage_id || idx}`}
                            className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="ak-mono text-[10px] text-[var(--accent-cyan)] truncate">
                                {zb.stage_code || zb.stage_id || `战役 #${idx + 1}`}
                              </span>
                              <Badge tone={zb.victory !== false ? "emerald" : "crimson"}>
                                {zb.victory !== false ? "胜" : "败"}
                              </Badge>
                            </div>
                            <div className="text-[12px] font-semibold text-[var(--text-primary)] truncate mt-0.5">
                              {zb.stage_name || zb.stage_id || "--"}
                            </div>
                            <div className="ak-mono text-[10px] text-[var(--text-muted)] mt-0.5">
                              伤 {fmtNum(zb.total_damage)} · {fmtNum(zb.duration_sec, 1)}s
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {/* Operator DPS Breakdown Bars */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                      干员累计伤害贡献 (Operator DPS Breakdown)
                    </span>
                    <Badge tone="neutral">{cardComputed.ops.length} 名参战</Badge>
                  </div>
                  {cardComputed.ops.length === 0 ? (
                    <div className="py-5 text-center text-[11.5px] text-[var(--text-dim)] border border-dashed border-[var(--border-default)] rounded-[2px]">
                      暂无干员累计伤害统计
                    </div>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {cardComputed.ops.map((o, idx) => {
                        const pct = Math.max(2, (o.dmg / cardComputed.maxOpDmg) * 100);
                        return (
                          <div
                            key={`${o.char_id}-${idx}`}
                            className="grid grid-cols-[140px_minmax(0,1fr)_110px] sm:grid-cols-[164px_minmax(0,1fr)_130px] items-center gap-3 px-2.5 py-1.5 bg-[var(--bg-elevated)]/65 border border-[var(--border-subtle)] rounded-[2px]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {o.profession ? (
                                <OperatorClassIcon profession={o.profession} size={13} boxed />
                              ) : (
                                <span className="ak-mono text-[10px] text-[var(--text-dim)] w-4 text-center">
                                  {String(idx + 1).padStart(2, "0")}
                                </span>
                              )}
                              <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                                {o.name}
                              </span>
                            </div>

                            <div className="h-3.5 w-full bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[1px] overflow-hidden">
                              <div
                                className="h-full"
                                style={{
                                  width: `${pct.toFixed(1)}%`,
                                  backgroundColor:
                                    idx === 0 ? "var(--accent-yellow)" : "var(--accent-cyan)",
                                }}
                              />
                            </div>

                            <div className="ak-mono text-right leading-tight">
                              <div className="text-[11.5px] font-bold text-[var(--text-primary)]">
                                {fmtNum(o.dmg)}
                              </div>
                              <div className="text-[9.5px] text-[var(--accent-cyan)]">
                                {o.dps > 0 ? `${fmtNum(o.dps, 1)} /s` : o.battles > 0 ? `${o.battles} 战` : "--"}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Core Relics & Squad Roster */}
                <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
                  {/* Core Relics */}
                  <div className="p-3 bg-[var(--bg-elevated)]/55 border border-[var(--border-default)] rounded-[2px] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <Gem size={13} className="text-[var(--accent-amber)]" />
                        核心藏品 (Core Relics)
                      </span>
                      <Badge tone="amber">{cardComputed.relics.length} 件</Badge>
                    </div>
                    {cardComputed.relics.length === 0 ? (
                      <div className="text-[11.5px] text-[var(--text-dim)]">暂无藏品记录</div>
                    ) : (
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {cardComputed.relics.map((rel, idx) => (
                          <span
                            key={`${rel.id}-${idx}`}
                            title={rel.description || rel.id}
                            className="inline-flex items-center gap-1 px-2 py-1 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] text-[11px] text-[var(--text-primary)]"
                          >
                            <span className="w-1.5 h-1.5 bg-[var(--accent-amber)] shrink-0" />
                            <span>{rel.name}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Squad Roster */}
                  <div className="p-3 bg-[var(--bg-elevated)]/55 border border-[var(--border-default)] rounded-[2px] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                        <Users size={13} className="text-[var(--accent-cyan)]" />
                        最终编队阵容 (Squad Roster)
                      </span>
                      <Badge tone="cyan">{cardComputed.squad.length} 名</Badge>
                    </div>
                    {cardComputed.squad.length === 0 ? (
                      <div className="text-[11.5px] text-[var(--text-dim)]">暂无编队记录</div>
                    ) : (
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                        {cardComputed.squad.map((m, idx) => (
                          <div
                            key={`${m.char_id}-${idx}`}
                            className="px-2 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] flex items-center gap-2 min-w-0"
                          >
                            <OperatorClassIcon profession={m.profession} size={13} />
                            <div className="min-w-0">
                              <div className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                                {m.name}
                              </div>
                              <div className="ak-mono text-[9.5px] text-[var(--text-dim)] truncate">
                                {m.evolve !== undefined || m.level !== undefined
                                  ? `精${m.evolve ?? 0} Lv.${m.level ?? 1}`
                                  : m.char_id}
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </>
            )}
          </Panel>
        </div>
      )}
    </div>
  );
}
