import React, { useMemo, useRef, useState } from "react";
import {
  Activity,
  Award,
  Clock,
  Eye,
  Flame,
  Info,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trophy,
  Zap,
} from "lucide-react";
import { fmtNum, fmtTime, safeNum } from "../../api/client";
import type {
  BattleSkillWindow,
  BattleTimelinePoint,
  StageLeaderboardEntry,
  StageLeaderboardStageOption,
} from "../../api/extApi";
import {
  Badge,
  Button,
  EmptyState,
  KpiCard,
  OperatorClassIcon,
  Panel,
  Select,
  ToggleSwitch,
} from "../../components";

export const DAMAGE_TYPE_COLORS = {
  phys: "#f59e0b",
  arts: "#18b8e8",
  trueDmg: "#94a3b8",
  elem: "#a855f7",
  heal: "#19c37d",
  eff: "#10b981",
  overkill: "#ef4444",
  skill: "#38bdf8",
};

export function formatElapsedMmSs(secRaw: number): string {
  const total = Math.max(0, Math.floor(safeNum(secRaw, 0)));
  const mm = Math.floor(total / 60);
  const ss = total % 60;
  return `${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`;
}

export function normalizeTimelinePoints(raw: unknown): BattleTimelinePoint[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((pt) => pt && typeof pt === "object")
    .map((pt: any) => ({
      t: safeNum(pt.t, 0),
      dps: safeNum(pt.dps, 0),
      dps5: safeNum(pt.dps5, 0),
      hps5: safeNum(pt.hps5, 0),
      dtps5: safeNum(pt.dtps5, 0),
      enemies: Array.isArray(pt.enemies) ? pt.enemies.length : Math.max(0, Math.round(safeNum(pt.enemies, 0))),
      active_skills: Array.isArray(pt.active_skills)
        ? pt.active_skills.map((s: unknown) => String(s)).filter(Boolean)
        : Math.max(0, Math.round(safeNum(pt.active_skills, 0))),
    }))
    .sort((a, b) => a.t - b.t);
}

export function normalizeSkillWindows(raw: unknown, durationSec: number): BattleSkillWindow[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((w) => w && typeof w === "object")
    .map((w: any) => {
      const startSec = Math.max(0, safeNum(w.start_sec, 0));
      const rawEnd = safeNum(w.end_sec, 0);
      const endSec = Math.max(
        startSec,
        rawEnd > 0 ? rawEnd : w.active ? Math.max(startSec, durationSec) : startSec,
      );
      return {
        char_id: String(w.char_id || w.owner_id || w.source_id || ""),
        source_id: String(w.source_id || w.char_id || ""),
        name: String(w.name || w.char_id || w.source_id || "未知干员"),
        is_token: Boolean(w.is_token),
        start_sec: startSec,
        end_sec: endSec,
        dmg: safeNum(w.dmg, 0),
        active: Boolean(w.active),
      };
    })
    .filter((w) => Boolean(w.char_id || w.source_id));
}

/* ==========================================================================
   1. 4-Type Damage Composition + Effective vs Overkill Visual Bar
   ========================================================================== */

export interface DamageCompositionBarProps {
  physDmg: number;
  artsDmg: number;
  trueDmg: number;
  elemDmg: number;
  totalDmg: number;
  effDmg: number;
  overkillDmg: number;
  skillDmg: number;
}

export const DamageCompositionPanel: React.FC<DamageCompositionBarProps> = ({
  physDmg,
  artsDmg,
  trueDmg,
  elemDmg,
  totalDmg,
  effDmg,
  overkillDmg,
  skillDmg,
}) => {
  const sum4 = Math.max(0, physDmg + artsDmg + trueDmg + elemDmg);
  const denom4 = Math.max(1, sum4 || totalDmg);
  const segments = [
    { key: "phys", label: "物理伤害", val: physDmg, color: DAMAGE_TYPE_COLORS.phys },
    { key: "arts", label: "法术伤害", val: artsDmg, color: DAMAGE_TYPE_COLORS.arts },
    { key: "true", label: "真实伤害", val: trueDmg, color: DAMAGE_TYPE_COLORS.trueDmg },
    { key: "elem", label: "元素伤害", val: elemDmg, color: DAMAGE_TYPE_COLORS.elem },
  ];

  const hasEffSplit = effDmg > 0 || overkillDmg > 0;
  const effTotal = hasEffSplit ? Math.max(1, effDmg + overkillDmg) : Math.max(1, totalDmg);
  const effVal = hasEffSplit ? effDmg : totalDmg;
  const ovkVal = hasEffSplit ? overkillDmg : 0;
  const effPct = Math.min(100, (effVal / effTotal) * 100);
  const ovkPct = Math.max(0, 100 - effPct);
  const skillPct = totalDmg > 0 ? Math.min(100, (skillDmg / totalDmg) * 100) : 0;

  return (
    <div className="p-3 bg-[var(--bg-elevated)]/60 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
          <Flame size={13} className="text-[var(--accent-amber)]" />
          <span>四维伤害构成 &amp; 有效 / 过量伤害审计 (4-Type &amp; Overkill Composition)</span>
        </div>
        {skillDmg > 0 && (
          <Badge tone="cyan">
            技能期爆发占比 {skillPct.toFixed(1)}% ({fmtNum(skillDmg)})
          </Badge>
        )}
      </div>

      {/* 4-Type Bar */}
      <div className="flex flex-col gap-1.5">
        <div className="h-3.5 w-full bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[1px] overflow-hidden flex">
          {sum4 <= 0 && totalDmg > 0 ? (
            <div
              className="h-full"
              style={{ width: "100%", backgroundColor: DAMAGE_TYPE_COLORS.phys }}
            />
          ) : (
            segments.map((seg) => {
              const pct = (seg.val / denom4) * 100;
              if (pct <= 0) return null;
              return (
                <div
                  key={seg.key}
                  className="h-full transition-all"
                  style={{ width: `${pct.toFixed(2)}%`, backgroundColor: seg.color }}
                  title={`${seg.label}: ${fmtNum(seg.val)} (${pct.toFixed(1)}%)`}
                />
              );
            })
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          {segments.map((seg) => {
            const pct = sum4 > 0 ? (seg.val / denom4) * 100 : 0;
            return (
              <div
                key={seg.key}
                className="px-2 py-1 bg-[var(--bg-inset)]/75 border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-between gap-1.5"
              >
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] truncate">
                  <span
                    className="w-2 h-2 rounded-[1px] shrink-0"
                    style={{ backgroundColor: seg.color }}
                  />
                  <span>{seg.label}</span>
                </span>
                <span className="ak-mono text-[10.5px] font-semibold text-[var(--text-primary)] shrink-0">
                  {fmtNum(seg.val)}{" "}
                  <span className="text-[var(--text-dim)]">({pct.toFixed(1)}%)</span>
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Effective vs Overkill Bar */}
      <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2 flex-wrap text-[11px]">
          <span className="text-[var(--text-secondary)] font-medium">
            有效命中伤害 vs 击杀溢出过量伤害
          </span>
          <div className="ak-mono flex items-center gap-3 text-[10.5px]">
            <span className="text-[var(--accent-emerald)]">
              有效 {fmtNum(effVal)} ({effPct.toFixed(1)}%)
            </span>
            <span className="text-[var(--accent-crimson)]">
              过量 {fmtNum(ovkVal)} ({ovkPct.toFixed(1)}%)
            </span>
            {!hasEffSplit && (
              <span className="text-[var(--text-dim)]">(旧版战报未拆分过量伤害)</span>
            )}
          </div>
        </div>
        <div className="h-2.5 w-full bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[1px] overflow-hidden flex">
          {effPct > 0 && (
            <div
              className="h-full"
              style={{
                width: `${effPct.toFixed(2)}%`,
                backgroundColor: DAMAGE_TYPE_COLORS.eff,
              }}
              title={`有效伤害: ${fmtNum(effVal)} (${effPct.toFixed(1)}%)`}
            />
          )}
          {ovkPct > 0 && (
            <div
              className="h-full"
              style={{
                width: `${ovkPct.toFixed(2)}%`,
                backgroundColor: DAMAGE_TYPE_COLORS.overkill,
              }}
              title={`过量溢出伤害: ${fmtNum(ovkVal)} (${ovkPct.toFixed(1)}%)`}
            />
          )}
        </div>
      </div>
    </div>
  );
};

/* ==========================================================================
   2. Interactive 1Hz SVG Timeline Replay + Aligned Skill Axis Gantt Track
   ========================================================================== */

export interface BattleTimelineReplayProps {
  timeline: BattleTimelinePoint[];
  skillWindows: BattleSkillWindow[];
  durationSec: number;
  peakDps: number;
}

interface SkillTrackGroup {
  key: string;
  name: string;
  isToken: boolean;
  totalDmg: number;
  windows: BattleSkillWindow[];
}

export const BattleTimelineAndSkillAxis: React.FC<BattleTimelineReplayProps> = ({
  timeline,
  skillWindows,
  durationSec,
  peakDps,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const hasTelemetry = timeline.length > 0 || skillWindows.length > 0;

  const maxTime = useMemo(() => {
    const maxTl = timeline.length > 0 ? timeline[timeline.length - 1].t : 0;
    const maxSw = skillWindows.reduce((m, w) => Math.max(m, w.end_sec), 0);
    return Math.max(1, durationSec, maxTl, maxSw);
  }, [timeline, skillWindows, durationSec]);

  const chartMetrics = useMemo(() => {
    if (!timeline.length) {
      return {
        maxRate: Math.max(10, peakDps),
        maxEnemies: 1,
      };
    }
    let maxRate = 10;
    let maxEnemies = 1;
    for (const pt of timeline) {
      maxRate = Math.max(maxRate, pt.dps5, pt.dps, pt.hps5, pt.dtps5);
      maxEnemies = Math.max(maxEnemies, pt.enemies);
    }
    return { maxRate: maxRate * 1.08, maxEnemies };
  }, [timeline, peakDps]);

  const skillTracks = useMemo<SkillTrackGroup[]>(() => {
    const map = new Map<string, SkillTrackGroup>();
    for (const w of skillWindows) {
      const key = `${w.source_id || w.char_id}::${w.is_token ? "tok" : "op"}`;
      let grp = map.get(key);
      if (!grp) {
        grp = {
          key,
          name: w.name,
          isToken: w.is_token,
          totalDmg: 0,
          windows: [],
        };
        map.set(key, grp);
      }
      grp.totalDmg += w.dmg;
      grp.windows.push(w);
    }
    return [...map.values()].sort((a, b) => b.totalDmg - a.totalDmg);
  }, [skillWindows]);

  if (!hasTelemetry) {
    return (
      <div className="px-3.5 py-3 bg-[var(--bg-inset)]/70 border border-dashed border-[var(--border-default)] rounded-[2px] flex items-center gap-2.5 text-[11.5px] text-[var(--text-muted)]">
        <Info size={14} className="text-[var(--accent-cyan)] shrink-0" />
        <span>
          此历史战报为旧版或手动上报记录，未携带 1s 实时 DPS/HPS 时间轴与干员技能开启区间数据；由原生战斗插件新结算的战报将在此处自动呈现交互式曲线回放与技能甘特轴。
        </span>
      </div>
    );
  }

  // SVG plot geometry
  const W = 760;
  const H = 204;
  const padL = 52;
  const padR = 40;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const xOf = (t: number) => padL + Math.min(1, Math.max(0, t / maxTime)) * plotW;
  const yRate = (v: number) =>
    padT + plotH - Math.min(1, Math.max(0, v / chartMetrics.maxRate)) * plotH;
  const yEnemy = (e: number) =>
    padT + plotH - Math.min(1, Math.max(0, e / Math.max(1, chartMetrics.maxEnemies))) * (plotH * 0.65);

  const dps5Points = timeline.map((p) => `${xOf(p.t).toFixed(1)},${yRate(p.dps5).toFixed(1)}`).join(" ");
  const avgDpsPoints = timeline.map((p) => `${xOf(p.t).toFixed(1)},${yRate(p.dps).toFixed(1)}`).join(" ");
  const hps5Points = timeline.map((p) => `${xOf(p.t).toFixed(1)},${yRate(p.hps5).toFixed(1)}`).join(" ");
  const enemyAreaPath =
    timeline.length > 0
      ? `M ${xOf(timeline[0].t).toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
        timeline.map((p) => `L ${xOf(p.t).toFixed(1)} ${yEnemy(p.enemies).toFixed(1)}`).join(" ") +
        ` L ${xOf(timeline[timeline.length - 1].t).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : "";
  const dps5AreaPath =
    timeline.length > 0
      ? `M ${xOf(timeline[0].t).toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
        timeline.map((p) => `L ${xOf(p.t).toFixed(1)} ${yRate(p.dps5).toFixed(1)}`).join(" ") +
        ` L ${xOf(timeline[timeline.length - 1].t).toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : "";

  const activePoint =
    hoverIdx !== null && timeline[hoverIdx] ? timeline[hoverIdx] : timeline[timeline.length - 1] || null;

  const activeSkillLabels = useMemo(() => {
    if (!activePoint) return [];
    const names = new Set<string>();
    if (Array.isArray(activePoint.active_skills)) {
      activePoint.active_skills.forEach((s) => {
        if (s) names.add(s);
      });
    }
    for (const w of skillWindows) {
      if (activePoint.t >= w.start_sec - 0.05 && activePoint.t <= w.end_sec + 0.05) {
        names.add(w.is_token ? `${w.name}[召]` : w.name);
      }
    }
    if (names.size === 0 && typeof activePoint.active_skills === "number" && activePoint.active_skills > 0) {
      return [`${activePoint.active_skills} 项技能激活中`];
    }
    return [...names];
  }, [activePoint, skillWindows]);

  const handleSvgMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || timeline.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = Math.min(1, Math.max(0, (svgX - padL) / plotW));
    const targetT = ratio * maxTime;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < timeline.length; i++) {
      const d = Math.abs(timeline[i].t - targetT);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  const cursorTimeRatio = activePoint
    ? Math.min(100, Math.max(0, (activePoint.t / maxTime) * 100))
    : null;

  return (
    <div className="p-3 bg-[var(--bg-elevated)]/60 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-3">
      {/* Header + Live Cursor Readout HUD */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap">
          <Activity size={13} className="text-[var(--accent-cyan)]" />
          <span className="text-[12px] font-semibold text-[var(--text-primary)]">
            1Hz 战术 DPS / HPS / 敌数时间轴回放 &amp; 技能开启甘特轴
          </span>
          <Badge tone="amber">峰值 DPS {fmtNum(peakDps, 1)}/s</Badge>
        </div>

        <div className="flex items-center gap-3 flex-wrap text-[11px] text-[var(--text-secondary)]">
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-0.5 bg-[#18b8e8] inline-block" />
            <span>5s 瞬时 DPS</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-0.5 bg-[#f59e0b] inline-block" />
            <span>全程均伤</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-0.5 bg-[#19c37d] inline-block" />
            <span>5s HPS</span>
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-2.5 h-2 bg-[#a855f7]/35 border border-[#a855f7]/60 inline-block" />
            <span>在场敌数</span>
          </span>
        </div>
      </div>

      {/* Hover Crosshair Tooltip Strip */}
      {activePoint && (
        <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] flex items-center justify-between gap-2 flex-wrap ak-mono text-[11px]">
          <div className="flex items-center gap-3 flex-wrap">
            <Badge tone={hoverIdx !== null ? "cyan" : "neutral"}>
              T+{formatElapsedMmSs(activePoint.t)} ({fmtNum(activePoint.t, 1)}s)
            </Badge>
            <span>
              5s DPS <strong className="text-[#18b8e8]">{fmtNum(activePoint.dps5, 1)}</strong>
            </span>
            <span>
              均伤 <strong className="text-[#f59e0b]">{fmtNum(activePoint.dps, 1)}</strong>
            </span>
            <span>
              HPS <strong className="text-[#19c37d]">{fmtNum(activePoint.hps5, 1)}</strong>
            </span>
            <span>
              在场敌数 <strong className="text-[#a855f7]">{activePoint.enemies}</strong>
            </span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap font-sans">
            <span className="text-[10.5px] text-[var(--text-muted)]">开启技能:</span>
            {activeSkillLabels.length > 0 ? (
              activeSkillLabels.map((sk) => (
                <Badge key={sk} tone="yellow">
                  <Zap size={10} />
                  {sk}
                </Badge>
              ))
            ) : (
              <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">无</span>
            )}
          </div>
        </div>
      )}

      {/* Interactive SVG Timeline Chart (100% offline compliant) */}
      {timeline.length > 0 && (
        <div className="w-full bg-[var(--bg-inset)]/80 border border-[var(--border-subtle)] rounded-[2px] p-1.5">
          <svg
            ref={svgRef}
            viewBox={`0 0 ${W} ${H}`}
            className="w-full h-auto block select-none cursor-crosshair"
            onMouseMove={handleSvgMouseMove}
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Horizontal grid lines & Y-axis labels */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const y = padT + plotH * (1 - frac);
              const val = chartMetrics.maxRate * frac;
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    y1={y}
                    x2={padL + plotW}
                    y2={y}
                    stroke="currentColor"
                    strokeOpacity={0.1}
                    strokeDasharray={frac === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    fontSize="9.5"
                    fill="currentColor"
                    fillOpacity={0.55}
                  >
                    {fmtNum(val, 0)}
                  </text>
                </g>
              );
            })}

            {/* Right Y-axis Enemy max label */}
            <text
              x={padL + plotW + 6}
              y={yEnemy(chartMetrics.maxEnemies) + 3}
              textAnchor="start"
              fontSize="9.5"
              fill="#a855f7"
              fillOpacity={0.85}
            >
              {chartMetrics.maxEnemies}敌
            </text>

            {/* X-axis Time Ticks */}
            {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
              const x = padL + plotW * frac;
              const sec = maxTime * frac;
              return (
                <text
                  key={frac}
                  x={x}
                  y={H - 6}
                  textAnchor={frac === 0 ? "start" : frac === 1 ? "end" : "middle"}
                  fontSize="9.5"
                  fill="currentColor"
                  fillOpacity={0.55}
                >
                  T+{formatElapsedMmSs(sec)}
                </text>
              );
            })}

            {/* Enemy Count Background Silhouette */}
            {enemyAreaPath && (
              <path d={enemyAreaPath} fill="#a855f7" fillOpacity={0.14} stroke="#a855f7" strokeOpacity={0.35} strokeWidth="1" />
            )}

            {/* 5s DPS Filled Area + Line */}
            {dps5AreaPath && <path d={dps5AreaPath} fill="#18b8e8" fillOpacity={0.16} />}
            {dps5Points && (
              <polyline
                fill="none"
                stroke="#18b8e8"
                strokeWidth="2"
                strokeLinejoin="round"
                points={dps5Points}
              />
            )}

            {/* Cumulative Avg DPS Reference Line */}
            {avgDpsPoints && (
              <polyline
                fill="none"
                stroke="#f59e0b"
                strokeWidth="1.4"
                strokeDasharray="4 3"
                points={avgDpsPoints}
              />
            )}

            {/* 5s HPS Line */}
            {hps5Points && (
              <polyline
                fill="none"
                stroke="#19c37d"
                strokeWidth="1.5"
                strokeLinejoin="round"
                points={hps5Points}
              />
            )}

            {/* Hover Crosshair & Active Sample Dots */}
            {activePoint && (
              <g>
                <line
                  x1={xOf(activePoint.t)}
                  y1={padT}
                  x2={xOf(activePoint.t)}
                  y2={padT + plotH}
                  stroke="#18b8e8"
                  strokeOpacity={0.75}
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <circle
                  cx={xOf(activePoint.t)}
                  cy={yRate(activePoint.dps5)}
                  r="3.5"
                  fill="#18b8e8"
                  stroke="#0b1017"
                  strokeWidth="1.2"
                />
                <circle
                  cx={xOf(activePoint.t)}
                  cy={yRate(activePoint.dps)}
                  r="2.8"
                  fill="#f59e0b"
                />
                {activePoint.hps5 > 0 && (
                  <circle
                    cx={xOf(activePoint.t)}
                    cy={yRate(activePoint.hps5)}
                    r="2.8"
                    fill="#19c37d"
                  />
                )}
              </g>
            )}
          </svg>
        </div>
      )}

      {/* Aligned Skill Axis Gantt Track */}
      <div className="flex flex-col gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
        <div className="flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-primary)]">
            <Sparkles size={12} className="text-[var(--accent-yellow)]" />
            <span>技能开启轴高光区间 (Skill Activation Gantt Track)</span>
          </span>
          <span className="ak-mono text-[10px] text-[var(--text-dim)]">
            {skillWindows.length} 段开启记录 · 时轴对齐 0s ~ {fmtNum(maxTime, 1)}s
          </span>
        </div>

        {skillTracks.length === 0 ? (
          <div className="py-2.5 px-3 text-[11px] text-[var(--text-dim)] bg-[var(--bg-inset)]/50 border border-dashed border-[var(--border-subtle)] rounded-[2px]">
            本场战斗暂无技能开启区间记录
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {skillTracks.map((trk) => (
              <div
                key={trk.key}
                className="grid grid-cols-[128px_minmax(0,1fr)_82px] sm:grid-cols-[152px_minmax(0,1fr)_96px] items-center gap-2.5 px-2 py-1 bg-[var(--bg-inset)]/65 border border-[var(--border-subtle)] rounded-[2px]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                    {trk.name}
                  </span>
                  {trk.isToken && <Badge tone="amber">召唤</Badge>}
                </div>

                {/* Horizontal Gantt lane */}
                <div className="relative h-4 w-full bg-[var(--bg-panel)] border border-[var(--border-default)] rounded-[1px] overflow-hidden">
                  {cursorTimeRatio !== null && hoverIdx !== null && (
                    <div
                      className="absolute top-0 bottom-0 w-[1px] bg-[var(--accent-cyan)] z-10 pointer-events-none"
                      style={{ left: `${cursorTimeRatio.toFixed(2)}%` }}
                    />
                  )}
                  {trk.windows.map((w, wi) => {
                    const leftPct = Math.min(100, Math.max(0, (w.start_sec / maxTime) * 100));
                    const rawWidthPct = ((w.end_sec - w.start_sec) / maxTime) * 100;
                    const widthPct = Math.min(100 - leftPct, Math.max(1.4, rawWidthPct));
                    return (
                      <div
                        key={`${trk.key}-${wi}`}
                        style={{
                          left: `${leftPct.toFixed(2)}%`,
                          width: `${widthPct.toFixed(2)}%`,
                        }}
                        title={`${trk.name} · T+${formatElapsedMmSs(w.start_sec)} ~ T+${formatElapsedMmSs(w.end_sec)} · 期间伤害 ${fmtNum(w.dmg)}`}
                        className="absolute top-0.5 bottom-0.5 rounded-[1px] bg-[var(--accent-cyan)]/45 border border-[var(--accent-cyan)] hover:bg-[var(--accent-amber)]/65 hover:border-[var(--accent-amber)] transition-colors flex items-center px-1 overflow-hidden"
                      >
                        {widthPct >= 9 && w.dmg > 0 && (
                          <span className="ak-mono text-[9px] font-bold text-[var(--text-primary)] truncate">
                            {fmtNum(w.dmg)}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="ak-mono text-right text-[10.5px] text-[var(--accent-cyan)] truncate">
                  {fmtNum(trk.totalDmg)} ({trk.windows.length}次)
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

/* ==========================================================================
   3. Stage Squad Leaderboard Panel
   ========================================================================== */

export interface StageLeaderboardPanelProps {
  stages: StageLeaderboardStageOption[];
  entries: StageLeaderboardEntry[];
  selectedStageId: string;
  victoryOnly: boolean;
  loading: boolean;
  onChangeStage: (stageId: string) => void;
  onChangeVictoryOnly: (victoryOnly: boolean) => void;
  onRefresh: () => void;
  onInspectReport: (reportId: string) => void;
}

export const StageLeaderboardPanel: React.FC<StageLeaderboardPanelProps> = ({
  stages,
  entries,
  selectedStageId,
  victoryOnly,
  loading,
  onChangeStage,
  onChangeVictoryOnly,
  onRefresh,
  onInspectReport,
}) => {
  const currentStageMeta = useMemo(
    () => stages.find((s) => s.stage_id === selectedStageId) || null,
    [stages, selectedStageId],
  );

  const topDps = entries[0]?.total_dps ?? 0;
  const fastestEntry = useMemo(() => {
    const wins = entries.filter((e) => e.victory);
    const pool = wins.length > 0 ? wins : entries;
    if (!pool.length) return null;
    return pool.reduce((best, cur) => (cur.duration_sec < best.duration_sec ? cur : best), pool[0]);
  }, [entries]);

  return (
    <div className="flex flex-col gap-3.5">
      {/* Filter & Summary Header */}
      <Panel
        title="同关卡阵容 DPS 排行榜 (Stage Squad Leaderboard)"
        code={selectedStageId ? `STAGE // ${selectedStageId}` : `ALL STAGES // ${stages.length}`}
        accent="yellow"
        reticle
        actions={
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              <ToggleSwitch
                checked={victoryOnly}
                accent="cyan"
                ariaLabel="仅看胜利通关"
                onChange={onChangeVictoryOnly}
              />
              <span>仅看胜利对局</span>
            </div>
            <Select
              compact
              mono
              value={selectedStageId}
              onChange={(e) => onChangeStage(e.target.value)}
              className="!w-[235px] sm:!w-[280px]"
            >
              <option value="">全部已收录关卡 ({stages.length} 关)</option>
              {stages.map((st) => (
                <option key={st.stage_id} value={st.stage_id}>
                  {`${st.stage_code}${st.stage_name && st.stage_name !== st.stage_code ? ` · ${st.stage_name}` : ""} (${st.run_count}场 · 最高 ${fmtNum(st.best_dps, 1)}/s)`}
                </option>
              ))}
            </Select>
            <Button variant="secondary" size="xs" loading={loading} onClick={onRefresh}>
              <RefreshCw size={11} />
              刷新榜单
            </Button>
          </div>
        }
        bodyClassName="flex flex-col gap-3"
      >
        {/* KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <KpiCard
            label="当前筛选场次"
            code="RUNS"
            value={`${entries.length} 场`}
            accent="cyan"
          />
          <KpiCard
            label="榜首团队 DPS"
            code="BEST DPS"
            value={`${fmtNum(currentStageMeta?.best_dps ?? topDps, 1)} /s`}
            accent="yellow"
          />
          <KpiCard
            label="最快通关耗时"
            code="FASTEST"
            value={
              currentStageMeta
                ? `${fmtNum(currentStageMeta.fastest_sec, 1)}s`
                : fastestEntry
                  ? `${fmtNum(fastestEntry.duration_sec, 1)}s`
                  : "--"
            }
            accent="emerald"
          />
          <KpiCard
            label="榜首 MVP 干员"
            code="TOP MVP"
            value={entries[0]?.mvp_name || "--"}
            accent="neutral"
          />
        </div>

        {/* Ranked Runs Table */}
        {entries.length === 0 ? (
          <EmptyState
            icon={<Trophy size={24} />}
            title={loading ? "正在计算同关卡阵容排行榜..." : "暂无符合筛选条件的战报排行"}
            description="完成任意关卡战斗并写入战报后，系统将自动按同关卡团队 DPS 与通关耗时排序对比不同编队表现。"
          />
        ) : (
          <div className="overflow-x-auto border border-[var(--border-default)] rounded-[2px]">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="bg-[var(--bg-elevated)] border-b border-[var(--border-default)] text-[var(--text-muted)] text-[11px]">
                  <th className="py-2 px-3 font-medium w-[64px]">排名</th>
                  <th className="py-2 px-2.5 font-medium">关卡</th>
                  <th className="py-2 px-2.5 font-medium text-right">团队 DPS</th>
                  <th className="py-2 px-2.5 font-medium text-right">峰值 DPS</th>
                  <th className="py-2 px-2.5 font-medium text-right">总伤害</th>
                  <th className="py-2 px-2.5 font-medium text-right">时长</th>
                  <th className="py-2 px-2.5 font-medium">MVP</th>
                  <th className="py-2 px-2.5 font-medium">核心出战阵容 (Top 6)</th>
                  <th className="py-2 px-2.5 font-medium text-right">回放</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {entries.map((entry) => {
                  const rankTone =
                    entry.rank === 1
                      ? "yellow"
                      : entry.rank === 2
                        ? "cyan"
                        : entry.rank === 3
                          ? "amber"
                          : "neutral";
                  return (
                    <tr
                      key={entry.id}
                      onClick={() => onInspectReport(entry.id)}
                      className="hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
                    >
                      <td className="py-2 px-3 ak-mono">
                        <Badge tone={rankTone}>#{entry.rank}</Badge>
                      </td>
                      <td className="py-2 px-2.5">
                        <div className="flex items-center gap-1.5">
                          <span className="font-semibold text-[var(--text-primary)]">
                            {entry.stage_code || entry.stage_id}
                          </span>
                          {entry.stage_name && entry.stage_name !== entry.stage_code && (
                            <span className="text-[11px] text-[var(--text-secondary)] truncate max-w-[120px]">
                              {entry.stage_name}
                            </span>
                          )}
                          <Badge tone={entry.victory ? "emerald" : "crimson"}>
                            {entry.victory ? "胜" : "败"}
                          </Badge>
                        </div>
                        <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">
                          {fmtTime(entry.created_at)}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-right ak-mono font-bold text-[var(--accent-cyan)]">
                        {fmtNum(entry.total_dps, 1)} /s
                      </td>
                      <td className="py-2 px-2.5 text-right ak-mono text-[var(--accent-amber)]">
                        {fmtNum(entry.peak_dps, 1)} /s
                      </td>
                      <td className="py-2 px-2.5 text-right ak-mono text-[var(--text-primary)]">
                        {fmtNum(entry.total_damage)}
                      </td>
                      <td className="py-2 px-2.5 text-right ak-mono text-[var(--text-secondary)]">
                        <span className="inline-flex items-center gap-1">
                          <Clock size={10} />
                          {fmtNum(entry.duration_sec, 1)}s
                        </span>
                      </td>
                      <td className="py-2 px-2.5">
                        {entry.mvp_name ? (
                          <span className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[var(--accent-yellow)] endfield:text-[#7c6500]">
                            <Award size={12} />
                            {entry.mvp_name}
                          </span>
                        ) : (
                          <span className="text-[var(--text-dim)]">--</span>
                        )}
                      </td>
                      <td className="py-2 px-2.5">
                        <div className="flex items-center gap-1 flex-wrap">
                          {entry.squad.length === 0 ? (
                            <span className="text-[11px] text-[var(--text-dim)]">--</span>
                          ) : (
                            entry.squad.map((op, oi) => (
                              <span
                                key={`${entry.id}-${op.char_id}-${oi}`}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] text-[10.5px] text-[var(--text-primary)]"
                              >
                                {op.profession && op.profession !== "UNKNOWN" ? (
                                  <OperatorClassIcon profession={op.profession} size={11} />
                                ) : (
                                  <ShieldAlert size={10} className="text-[var(--text-dim)]" />
                                )}
                                <span className="truncate max-w-[72px]">{op.name}</span>
                              </span>
                            ))
                          )}
                        </div>
                      </td>
                      <td className="py-2 px-2.5 text-right">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={(ev) => {
                            ev.stopPropagation();
                            onInspectReport(entry.id);
                          }}
                        >
                          <Eye size={11} />
                          详情
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
};
