import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BarChart3, Clock, RefreshCw, Trash2 } from "lucide-react";
import { api, fmtNum, fmtTime, safeNum } from "../api/client";
import { useApp } from "../store/appStore";
import {
  Badge,
  Button,
  EmptyState,
  KpiCard,
  OperatorClassIcon,
  PageHeader,
  Panel,
} from "../components";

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
  barSum: number;
}

function isVictory(r: ReportSummaryItem | null | undefined): boolean {
  if (!r) return false;
  if (typeof r.victory === "boolean") return r.victory;
  if (typeof r.is_victory === "boolean") return r.is_victory;
  const res = String(r.result || r.outcome || "").toUpperCase();
  return res === "WIN" || res === "VICTORY" || res === "PASS" || res === "CLEAR";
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
  const { refreshTick, toast } = useApp();

  const [reports, setReports] = useState<ReportSummaryItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [selectedReport, setSelectedReport] = useState<ReportSummaryItem | null>(null);
  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [loadingDetail, setLoadingDetail] = useState<boolean>(false);

  const detailSeqRef = useRef<number>(0);
  const selectedIdRef = useRef<string>("");
  selectedIdRef.current = selectedId;

  const loadReportDetail = useCallback(
    async (reportId: string, silent = false) => {
      if (!reportId) return;
      const targetId = String(reportId);
      const reqSeq = ++detailSeqRef.current;
      setSelectedId(targetId);
      selectedIdRef.current = targetId;
      setLoadingDetail(true);
      try {
        const data = await api<any>(`/api/admin/reports/${encodeURIComponent(targetId)}`);
        if (reqSeq !== detailSeqRef.current || selectedIdRef.current !== targetId) return;
        setSelectedReport(data.report || data);
      } catch (e: any) {
        if (reqSeq !== detailSeqRef.current || selectedIdRef.current !== targetId) return;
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

  useEffect(() => {
    void loadReports(true);
  }, [refreshTick, loadReports]);

  const handleDeleteReport = async (reportId: string) => {
    if (!reportId) return;
    try {
      await api(`/api/admin/reports/${encodeURIComponent(reportId)}`, { method: "DELETE" });
      toast("已删除战报", "ok");
      if (selectedIdRef.current === reportId) {
        detailSeqRef.current++;
        setSelectedId("");
        setSelectedReport(null);
      }
      await loadReports(true);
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
    return { ops, dur, totalDmg, totalDps, totalHeal, totalTaken, maxBar };
  }, [selectedReport]);

  return (
    <div className="flex flex-col gap-4 pb-6">
      <PageHeader
        code="STUDIO // S1 COMBAT TELEMETRY"
        title="战斗 DPS 战报墙"
        subtitle="实时记录客户端战斗伤害构成（物理 / 法术 / 真实 / 元素）、治疗与承伤明细。"
        badge={<Badge tone="neutral">{reports.length} 份战报</Badge>}
        actions={
          <div className="flex items-center gap-1.5">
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
          </div>
        }
      />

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
            selectedReport
              ? `${selectedReport.stage_code || selectedReport.stage_id || "--"}${
                  selectedReport.stage_name &&
                  selectedReport.stage_name !== (selectedReport.stage_code || selectedReport.stage_id)
                    ? ` · ${selectedReport.stage_name}`
                    : ""
                }`
              : "干员 DPS 构成与治疗 / 承伤明细"
          }
          code={selectedReport ? (selectedReport.mode || "NORMAL") : "DETAIL"}
          accent={selectedReport ? (isVictory(selectedReport) ? "emerald" : "crimson") : "none"}
          actions={
            selectedReport && (
              <div className="flex items-center gap-2">
                <Badge tone={isVictory(selectedReport) ? "emerald" : "crimson"}>
                  {isVictory(selectedReport) ? "MISSION ACCOMPLISHED" : "MISSION FAILED"}
                </Badge>
                <Button
                  variant="danger"
                  size="xs"
                  onClick={() => void handleDeleteReport(selectedReport.id)}
                >
                  <Trash2 size={11} />
                  删除此战报
                </Button>
              </div>
            )
          }
          bodyClassName="flex flex-col gap-4"
        >
          {!selectedReport || !detailComputed ? (
            <EmptyState
              icon={<BarChart3 size={24} />}
              title={loadingDetail ? "正在读取战报详情..." : "未选择战报"}
              description="请从左侧列表选择一份战斗战报，查看每位干员的伤害类型分布、治疗量与承伤数据。"
            />
          ) : (
            <>
              {/* 5 KPI Summary Cards */}
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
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
                {selectedReport.note && (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    备注：{selectedReport.note}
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
    </div>
  );
}
