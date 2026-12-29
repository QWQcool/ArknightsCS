import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  BarChart3,
  Clock,
  Copy,
  Download,
  FileOutput,
  FolderEdit,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Trophy,
  Users,
  Zap,
} from "lucide-react";
import { ApiError, fmtNum, fmtTime } from "../../api/client";
import {
  convertArchiveToPack,
  deleteDirectorArchive,
  getDirectorReportCard,
  listDirectorArchives,
  replayDirectorArchive,
  saveDirectorArchive,
  type DirectorArchiveSummary,
  type DirectorReportCard,
} from "../../api/directorApi";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  OperatorClassIcon,
  Panel,
  SegmentedControl,
  Select,
  type BadgeTone,
} from "../../components";
import { useApp } from "../../store/appStore";
import type { ThemeMode } from "../../types/api";
import {
  STUDIO_GRID_COLS,
  STUDIO_GRID_ROWS,
  nodeMeta,
  type StudioMapZone,
} from "./mapTypes";

/* ==========================================================================
   Helpers & Formatting
   ========================================================================== */

const DPS_COLORS = {
  phys: "#f59e0b",
  arts: "#18b8e8",
  trueDmg: "#94a3b8",
  elem: "#a855f7",
  heal: "#19c37d",
};

function outcomeMeta(outcome: string): { label: string; tone: BadgeTone; rail: string; stamp: string } {
  const low = (outcome || "").toLowerCase();
  if (low === "victory" || low === "win" || low === "clear") {
    return {
      label: "胜利通关",
      tone: "emerald",
      rail: "bg-[var(--accent-emerald)]",
      stamp: "OPERATION CLEARED",
    };
  }
  if (low === "give_up" || low === "abandoned" || low === "abandon" || low === "defeat" || low === "fail") {
    return {
      label: "放弃留档",
      tone: "crimson",
      rail: "bg-[var(--accent-crimson)]",
      stamp: "MISSION ABORTED",
    };
  }
  return {
    label: "探索留档",
    tone: "cyan",
    rail: "bg-[var(--accent-cyan)]",
    stamp: "TACTICAL SNAPSHOT",
  };
}

function fmtDuration(sec?: number): string {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  if (!s) return "--";
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  }
  return `${m}m ${String(rem).padStart(2, "0")}s`;
}

/* ==========================================================================
   Mini Inline SVG Route Topology Preview (100% Offline)
   ========================================================================== */

const MiniZoneSvg: React.FC<{ zone: StudioMapZone; themeMode: ThemeMode }> = ({
  zone,
  themeMode,
}) => {
  const isLight = themeMode === "endfield-light";
  const W = 340;
  const H = 136;
  const padX = 24;
  const padY = 20;
  const gridCols = Math.max(
    STUDIO_GRID_COLS,
    ...zone.nodes.map((n) => Math.max(0, n.x) + 1),
  );
  const gridRows = Math.max(
    STUDIO_GRID_ROWS,
    ...zone.nodes.map((n) => Math.max(0, n.y) + 1),
  );
  const stepX = (W - padX * 2) / Math.max(1, gridCols - 1);
  const stepY = (H - padY * 2) / Math.max(1, gridRows - 1);

  const posOf = (x: number, y: number) => ({
    cx: padX + Math.max(0, Math.min(gridCols - 1, x)) * stepX,
    cy: padY + Math.max(0, Math.min(gridRows - 1, y)) * stepY,
  });

  const nodeMap = useMemo(() => new Map(zone.nodes.map((n) => [n.id, n])), [zone.nodes]);

  const bg = isLight ? "#eef1f6" : "#08090c";
  const border = isLight ? "#cbd3df" : "#222730";
  const edgeNormal = isLight ? "#0284c7" : "#22d3ee";
  const edgeSplice = isLight ? "#d97706" : "#f59e0b";

  return (
    <div className="border border-[var(--border-default)] rounded-[2px] overflow-hidden bg-[var(--bg-inset)]">
      <div className="px-2 py-1 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/70 flex items-center justify-between text-[10.5px]">
        <span className="ak-mono font-semibold text-[var(--text-primary)]">
          ZONE {zone.zone_index} · {zone.name || `第 ${zone.zone_index} 层`}
        </span>
        <span className="ak-mono text-[var(--text-dim)]">{zone.nodes.length} 节点</span>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Zone ${zone.zone_index} 路线拓扑缩略图`}
        className="block w-full h-auto"
      >
        <rect x="0" y="0" width={W} height={H} fill={bg} stroke={border} strokeWidth="1" />
        {/* Directed edges */}
        {zone.nodes.map((src) =>
          src.next.map((tid) => {
            const dst = nodeMap.get(String(tid));
            if (!dst) return null;
            const a = posOf(src.x, src.y);
            const b = posOf(dst.x, dst.y);
            const isSpliced = Boolean(src.spliced || dst.spliced);
            return (
              <line
                key={`${src.id}->${dst.id}`}
                x1={a.cx.toFixed(1)}
                y1={a.cy.toFixed(1)}
                x2={b.cx.toFixed(1)}
                y2={b.cy.toFixed(1)}
                stroke={isSpliced ? edgeSplice : edgeNormal}
                strokeOpacity={isSpliced ? 0.95 : 0.65}
                strokeWidth={isSpliced ? "1.8" : "1.3"}
                strokeDasharray={isSpliced ? "4,2.5" : undefined}
              />
            );
          }),
        )}
        {/* Nodes */}
        {zone.nodes.map((n) => {
          const m = nodeMeta(n.type);
          const { cx, cy } = posOf(n.x, n.y);
          const r = m.isBoss ? 8.5 : m.isElite ? 7 : 6;
          return (
            <g key={n.id} transform={`translate(${cx.toFixed(1)},${cy.toFixed(1)})`}>
              <circle
                cx="0"
                cy="0"
                r={r}
                fill={isLight ? m.fillLight : m.fillDark}
                stroke={isLight ? m.strokeLight : m.strokeDark}
                strokeWidth={m.isBoss ? "2" : "1.4"}
              />
              {(n.clear_run_on_win || n.zone_end) && (
                <circle
                  cx={r - 1}
                  cy={-r + 1}
                  r="2.8"
                  fill={n.clear_run_on_win ? "#e53945" : "#ffe600"}
                  stroke="#090a0d"
                  strokeWidth="0.7"
                />
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* ==========================================================================
   100% Offline Local HTML5 Canvas 2D Battle Report Card PNG Renderer
   ========================================================================== */

function truncateCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(`${out}...`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}...`;
}

async function exportReportCardPng(
  card: DirectorReportCard,
  styleMode: ThemeMode,
): Promise<string> {
  const isLight = styleMode === "endfield-light";
  const pal = isLight
    ? {
        canvasBg: "#eceef2",
        dot: "rgba(14, 17, 22, 0.08)",
        panelBg: "#ffffff",
        insetBg: "#e3e7ee",
        border: "#c5ccd8",
        borderStrong: "#8e99ab",
        headerBg: "#0e1116",
        headerText: "#ffffff",
        headerSub: "#b4bcc9",
        text: "#0e1116",
        textSec: "#37404e",
        textMuted: "#5a6473",
        yellow: "#ffe600",
        yellowInk: "#0e1116",
        cyan: "#0284c7",
        emerald: "#0d9460",
        crimson: "#d92638",
        amber: "#c97704",
        edge: "#0284c7",
        edgeSplice: "#d97706",
      }
    : {
        canvasBg: "#090a0d",
        dot: "rgba(255, 255, 255, 0.055)",
        panelBg: "#111318",
        insetBg: "#0c0e13",
        border: "#252a35",
        borderStrong: "#384050",
        headerBg: "#141821",
        headerText: "#f3f5f8",
        headerSub: "#8d96a6",
        text: "#f3f5f8",
        textSec: "#b4bcc9",
        textMuted: "#808998",
        yellow: "#ffe600",
        yellowInk: "#090a0d",
        cyan: "#18b8e8",
        emerald: "#19c37d",
        crimson: "#e53945",
        amber: "#f59e0b",
        edge: "#22d3ee",
        edgeSplice: "#f59e0b",
      };

  const W = 1280;
  const pad = 36;
  const contentW = W - pad * 2;

  const zonesShown = card.zones.slice(0, 6);
  const zoneRows = Math.max(1, Math.ceil(zonesShown.length / 2));
  const zoneSectionH = zonesShown.length > 0 ? 44 + zoneRows * 150 + (zoneRows - 1) * 14 : 90;

  const dpsOps = card.dps_summary.operators.slice(0, 8);
  const dpsSectionH = dpsOps.length > 0 ? 58 + dpsOps.length * 36 + 18 : 96;

  const relicSquadH = 196;
  const totalH = 152 + 94 + zoneSectionH + 20 + relicSquadH + 20 + dpsSectionH + 64;

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = totalH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D 上下文不可用");

  const SANS = '"Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif';
  const MONO = 'Consolas, "Cascadia Code", monospace';

  // 1. Background & Architectural Dot Grid
  ctx.fillStyle = pal.canvasBg;
  ctx.fillRect(0, 0, W, totalH);
  ctx.fillStyle = pal.dot;
  for (let gx = 16; gx < W; gx += 22) {
    for (let gy = 16; gy < totalH; gy += 22) {
      ctx.fillRect(gx, gy, 1.5, 1.5);
    }
  }

  // Top Caution Stripe
  ctx.fillStyle = pal.yellow;
  ctx.fillRect(0, 0, W, 5);

  // 2. Header Banner
  const hdrY = 20;
  const hdrH = 116;
  ctx.fillStyle = pal.headerBg;
  ctx.fillRect(pad, hdrY, contentW, hdrH);
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(pad, hdrY, contentW, hdrH);

  // Yellow Accent Left Rail
  ctx.fillStyle = pal.yellow;
  ctx.fillRect(pad, hdrY, 6, hdrH);

  ctx.font = `700 12px ${MONO}`;
  ctx.fillStyle = pal.yellow;
  ctx.fillText("ARKNIGHTS CS // PRTS TACTICAL BATTLE REPORT CARD", pad + 24, hdrY + 28);

  const om = outcomeMeta(card.outcome);
  const stampColor =
    om.tone === "emerald" ? pal.emerald : om.tone === "crimson" ? pal.crimson : pal.cyan;

  // Outcome Stamp Pill on right
  ctx.font = `700 13px ${MONO}`;
  const stampText = `${om.label} · ${om.stamp}`;
  const stampW = ctx.measureText(stampText).width + 26;
  ctx.fillStyle = stampColor;
  ctx.fillRect(pad + contentW - stampW - 20, hdrY + 16, stampW, 28);
  ctx.fillStyle = "#090a0d";
  ctx.fillText(stampText, pad + contentW - stampW - 7, hdrY + 35);

  // Main Title
  ctx.font = `700 28px ${SANS}`;
  ctx.fillStyle = pal.headerText;
  ctx.fillText(
    truncateCanvasText(ctx, card.title || "集成战略通关战报", contentW - stampW - 60),
    pad + 24,
    hdrY + 68,
  );

  // Meta Line: Theme · Ending · Seed · Duration · Time
  ctx.font = `500 13px ${MONO}`;
  ctx.fillStyle = pal.headerSub;
  const metaParts = [
    `THEME: ${card.theme} ${card.theme_name}`,
    card.ending_name ? `ENDING: ${card.ending_name}` : "",
    card.seed ? `SEED: ${card.seed}` : "SEED: RANDOM",
    `DURATION: ${fmtDuration(card.duration_sec)}`,
    `SAVED: ${fmtTime(card.created_at)}`,
  ].filter(Boolean);
  ctx.fillText(
    truncateCanvasText(ctx, metaParts.join("   |   "), contentW - 44),
    pad + 24,
    hdrY + 98,
  );

  // 3. KPI Resource Strip
  let y = hdrY + hdrH + 16;
  const kpis = [
    { label: "源石锭 GOLD", val: String(card.resources.gold), color: pal.amber },
    { label: "希望 HOPE", val: String(card.resources.hope), color: pal.cyan },
    {
      label: "目标生命 HP",
      val: `${card.resources.hp_current}/${card.resources.hp_max || card.resources.hp_current}`,
      color: pal.emerald,
    },
    { label: "护盾 SHIELD", val: String(card.resources.shield), color: pal.text },
    { label: "楼层 / 节点", val: `${card.zone_count}F / ${card.node_count}N`, color: pal.cyan },
    { label: "热插线 SPLICES", val: String(card.splices_count), color: pal.amber },
  ];
  const kpiGap = 12;
  const kpiW = (contentW - kpiGap * (kpis.length - 1)) / kpis.length;
  const kpiH = 70;
  kpis.forEach((k, idx) => {
    const kx = pad + idx * (kpiW + kpiGap);
    ctx.fillStyle = pal.panelBg;
    ctx.fillRect(kx, y, kpiW, kpiH);
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.strokeRect(kx, y, kpiW, kpiH);
    ctx.fillStyle = k.color;
    ctx.fillRect(kx, y, 3, kpiH);

    ctx.font = `600 11px ${MONO}`;
    ctx.fillStyle = pal.textMuted;
    ctx.fillText(k.label, kx + 14, y + 24);
    ctx.font = `700 22px ${MONO}`;
    ctx.fillStyle = k.color;
    ctx.fillText(k.val, kx + 14, y + 54);
  });

  // 4. Route Topology Mini-Maps
  y += kpiH + 18;
  ctx.fillStyle = pal.panelBg;
  ctx.fillRect(pad, y, contentW, zoneSectionH);
  ctx.strokeStyle = pal.border;
  ctx.strokeRect(pad, y, contentW, zoneSectionH);

  ctx.font = `700 13px ${SANS}`;
  ctx.fillStyle = pal.text;
  ctx.fillText("探索路线拓扑全览  //  ROUTE TOPOLOGY", pad + 16, y + 26);

  if (zonesShown.length === 0) {
    ctx.font = `400 13px ${SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.fillText("暂无楼层路线拓扑数据", pad + 16, y + 60);
  } else {
    const cardGap = 14;
    const zCardW = (contentW - 32 - cardGap) / 2;
    const zCardH = 148;
    zonesShown.forEach((zone, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const zx = pad + 16 + col * (zCardW + cardGap);
      const zy = y + 38 + row * (zCardH + 12);

      ctx.fillStyle = pal.insetBg;
      ctx.fillRect(zx, zy, zCardW, zCardH);
      ctx.strokeStyle = pal.border;
      ctx.strokeRect(zx, zy, zCardW, zCardH);

      ctx.font = `600 11px ${MONO}`;
      ctx.fillStyle = pal.textSec;
      ctx.fillText(
        `ZONE ${zone.zone_index} · ${zone.name || `第 ${zone.zone_index} 层`} (${zone.nodes.length}N)`,
        zx + 10,
        zy + 18,
      );

      const mPadX = 24;
      const mTop = 34;
      const mBot = 16;
      const zCols = Math.max(
        STUDIO_GRID_COLS,
        ...zone.nodes.map((n) => Math.max(0, n.x) + 1),
      );
      const zRows = Math.max(
        STUDIO_GRID_ROWS,
        ...zone.nodes.map((n) => Math.max(0, n.y) + 1),
      );
      const stepX = (zCardW - mPadX * 2) / Math.max(1, zCols - 1);
      const stepY = (zCardH - mTop - mBot) / Math.max(1, zRows - 1);
      const nMap = new Map(zone.nodes.map((n) => [n.id, n]));
      const coord = (nx: number, ny: number) => ({
        x: zx + mPadX + Math.max(0, Math.min(zCols - 1, nx)) * stepX,
        y: zy + mTop + Math.max(0, Math.min(zRows - 1, ny)) * stepY,
      });

      // Draw Edges
      zone.nodes.forEach((src) => {
        const a = coord(src.x, src.y);
        src.next.forEach((tid) => {
          const dst = nMap.get(String(tid));
          if (!dst) return;
          const b = coord(dst.x, dst.y);
          const isSpl = Boolean(src.spliced || dst.spliced);
          ctx.save();
          ctx.beginPath();
          if (isSpl) ctx.setLineDash([5, 3]);
          ctx.strokeStyle = isSpl ? pal.edgeSplice : pal.edge;
          ctx.globalAlpha = isSpl ? 0.95 : 0.65;
          ctx.lineWidth = isSpl ? 2 : 1.4;
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
          ctx.restore();
        });
      });

      // Draw Nodes
      zone.nodes.forEach((n) => {
        const m = nodeMeta(n.type);
        const c = coord(n.x, n.y);
        const r = m.isBoss ? 9 : m.isElite ? 7.5 : 6.2;
        ctx.beginPath();
        ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
        ctx.fillStyle = isLight ? m.fillLight : m.fillDark;
        ctx.fill();
        ctx.lineWidth = m.isBoss ? 2.2 : 1.5;
        ctx.strokeStyle = isLight ? m.strokeLight : m.strokeDark;
        ctx.stroke();
        if (n.clear_run_on_win || n.zone_end) {
          ctx.beginPath();
          ctx.arc(c.x + r - 1, c.y - r + 1, 3, 0, Math.PI * 2);
          ctx.fillStyle = n.clear_run_on_win ? pal.crimson : pal.yellow;
          ctx.fill();
        }
      });
    });
  }

  // 5. Core Relics + Squad Roster (2 Columns)
  y += zoneSectionH + 18;
  const halfW = (contentW - 16) / 2;

  // Left: Relics
  ctx.fillStyle = pal.panelBg;
  ctx.fillRect(pad, y, halfW, relicSquadH);
  ctx.strokeStyle = pal.border;
  ctx.strokeRect(pad, y, halfW, relicSquadH);
  ctx.font = `700 13px ${SANS}`;
  ctx.fillStyle = pal.text;
  ctx.fillText(`核心藏品  //  RELICS (${card.relics.length})`, pad + 16, y + 26);

  if (card.relics.length === 0) {
    ctx.font = `400 12px ${SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.fillText("未记录藏品快照", pad + 16, y + 60);
  } else {
    let rx = pad + 16;
    let ry = y + 44;
    const maxRelics = 18;
    const shownRelics = card.relics.slice(0, maxRelics);
    ctx.font = `500 11.5px ${SANS}`;
    for (const rel of shownRelics) {
      const label = truncateCanvasText(
        ctx,
        rel.count && rel.count > 1 ? `${rel.name} ×${rel.count}` : rel.name,
        170,
      );
      const w = ctx.measureText(label).width + 16;
      if (rx + w > pad + halfW - 14) {
        rx = pad + 16;
        ry += 28;
      }
      if (ry + 22 > y + relicSquadH - 10) break;
      ctx.fillStyle = pal.insetBg;
      ctx.fillRect(rx, ry, w, 22);
      ctx.strokeStyle = pal.border;
      ctx.strokeRect(rx, ry, w, 22);
      ctx.fillStyle = pal.text;
      ctx.fillText(label, rx + 8, ry + 15);
      rx += w + 6;
    }
    if (card.relics.length > maxRelics) {
      ctx.font = `600 11px ${MONO}`;
      ctx.fillStyle = pal.amber;
      ctx.fillText(`+${card.relics.length - maxRelics} MORE`, pad + halfW - 86, y + 26);
    }
  }

  // Right: Squad Roster
  const sqX = pad + halfW + 16;
  ctx.fillStyle = pal.panelBg;
  ctx.fillRect(sqX, y, halfW, relicSquadH);
  ctx.strokeStyle = pal.border;
  ctx.strokeRect(sqX, y, halfW, relicSquadH);
  ctx.font = `700 13px ${SANS}`;
  ctx.fillStyle = pal.text;
  ctx.fillText(`通关编队阵容  //  SQUAD ROSTER (${card.squad.length})`, sqX + 16, y + 26);

  if (card.squad.length === 0) {
    ctx.font = `400 12px ${SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.fillText("未记录编队干员快照", sqX + 16, y + 60);
  } else {
    const shownSquad = card.squad.slice(0, 12);
    const cols = 3;
    const itemGap = 8;
    const itemW = (halfW - 32 - itemGap * (cols - 1)) / cols;
    const itemH = 30;
    shownSquad.forEach((op, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const ox = sqX + 16 + col * (itemW + itemGap);
      const oy = y + 42 + row * (itemH + 7);
      if (oy + itemH > y + relicSquadH - 6) return;
      ctx.fillStyle = pal.insetBg;
      ctx.fillRect(ox, oy, itemW, itemH);
      ctx.strokeStyle = pal.border;
      ctx.strokeRect(ox, oy, itemW, itemH);
      // Rarity left rail
      ctx.fillStyle = op.rarity >= 6 ? "#ff8a1f" : op.rarity === 5 ? "#f5c518" : pal.cyan;
      ctx.fillRect(ox, oy, 3, itemH);
      ctx.font = `600 11.5px ${SANS}`;
      ctx.fillStyle = pal.text;
      ctx.fillText(truncateCanvasText(ctx, op.name, itemW - 54), ox + 9, oy + 19);
      ctx.font = `600 10px ${MONO}`;
      ctx.fillStyle = pal.textMuted;
      ctx.fillText(`E${op.evolvePhase}·${op.level}`, ox + itemW - 44, oy + 19);
    });
  }

  // 6. Operator DPS Horizontal Stacked Bar Chart
  y += relicSquadH + 18;
  ctx.fillStyle = pal.panelBg;
  ctx.fillRect(pad, y, contentW, dpsSectionH);
  ctx.strokeStyle = pal.border;
  ctx.strokeRect(pad, y, contentW, dpsSectionH);
  ctx.font = `700 13px ${SANS}`;
  ctx.fillStyle = pal.text;
  ctx.fillText(
    `干员伤害 / DPS 汇总  //  COMBAT TELEMETRY (${card.dps_summary.battle_count} 场战斗 · 总伤 ${fmtNum(card.dps_summary.total_damage)})`,
    pad + 16,
    y + 26,
  );

  if (dpsOps.length === 0) {
    ctx.font = `400 12.5px ${SANS}`;
    ctx.fillStyle = pal.textMuted;
    ctx.fillText(
      "暂无关联局内 DPS 战报记录（启用 S1 战报统计后，此区将自动绘制干员伤害构成柱状图）",
      pad + 16,
      y + 62,
    );
  } else {
    const maxVal = Math.max(
      1,
      ...dpsOps.map((o) => Math.max(o.total_dmg, o.phys_dmg + o.arts_dmg + o.true_dmg + o.elem_dmg) + o.heal),
    );
    const nameW = 160;
    const statsW = 210;
    const barMaxW = contentW - 32 - nameW - statsW - 16;

    dpsOps.forEach((op, idx) => {
      const oy = y + 48 + idx * 36;
      ctx.font = `600 12.5px ${SANS}`;
      ctx.fillStyle = pal.text;
      ctx.fillText(truncateCanvasText(ctx, op.name, nameW - 10), pad + 16, oy + 16);

      const bx = pad + 16 + nameW;
      const barH = 18;
      ctx.fillStyle = pal.insetBg;
      ctx.fillRect(bx, oy + 3, barMaxW, barH);

      const segs = [
        { v: op.phys_dmg, c: DPS_COLORS.phys },
        { v: op.arts_dmg, c: DPS_COLORS.arts },
        { v: op.true_dmg, c: DPS_COLORS.trueDmg },
        { v: op.elem_dmg, c: DPS_COLORS.elem },
        { v: op.heal, c: DPS_COLORS.heal },
      ];
      let curX = bx;
      let painted = 0;
      for (const seg of segs) {
        if (seg.v <= 0) continue;
        const sw = Math.max(2, (seg.v / maxVal) * barMaxW);
        ctx.fillStyle = seg.c;
        ctx.fillRect(curX, oy + 3, sw, barH);
        curX += sw;
        painted += seg.v;
      }
      if (painted === 0 && op.total_dmg > 0) {
        ctx.fillStyle = pal.cyan;
        ctx.fillRect(bx, oy + 3, Math.max(2, (op.total_dmg / maxVal) * barMaxW), barH);
      }

      ctx.font = `600 11.5px ${MONO}`;
      ctx.fillStyle = pal.textSec;
      ctx.fillText(
        `DMG ${fmtNum(op.total_dmg)} · DPS ${fmtNum(op.dps, 1)}`,
        bx + barMaxW + 14,
        oy + 16,
      );
    });
  }

  // 7. Footer Watermark
  ctx.font = `600 11px ${MONO}`;
  ctx.fillStyle = pal.textMuted;
  ctx.fillText(
    "ARKNIGHTS CS // STUDIO DIRECTOR ARCHIVE · 100% OFFLINE LOCAL CANVAS 2D RENDER",
    pad,
    totalH - 22,
  );
  ctx.fillText(`ARCHIVE ID: ${card.archive_id}`, W - pad - 240, totalH - 22);

  const safeId = (card.archive_id || "run").replace(/[^A-Za-z0-9._-]/g, "_");
  const filename = `arknights-report-${safeId}.png`;

  await new Promise<void>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("PNG 编码失败"));
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
      resolve();
    }, "image/png");
  });

  return filename;
}

/* ==========================================================================
   RunArchiveDrawer — Seed Map Archive Library & Battle Report Card
   ========================================================================== */

export interface RunArchiveDrawerProps {
  themeMode: ThemeMode;
  playerId: string;
  refreshTick: number;
  liveActive?: boolean;
  existingPackIds?: string[];
  onArchivesCountChange?: (count: number) => void;
  onConvertedToPack: (packId: string) => void;
  onReplayedLive?: (appliedToLive: boolean, fallbackPackId?: string) => void;
  onRulesChanged?: () => void;
}

function makeDefaultArchivePackId(archiveId: string): string {
  return `arch_${archiveId}`.slice(0, 64);
}

function makeUniqueArchivePackId(archiveId: string): string {
  const suffix = Date.now().toString(36).slice(-5);
  const prefix = `arch_${archiveId}`.slice(0, 64);
  return `${prefix}_${suffix}`;
}

export const RunArchiveDrawer: React.FC<RunArchiveDrawerProps> = ({
  themeMode,
  playerId,
  refreshTick,
  liveActive = false,
  existingPackIds = [],
  onArchivesCountChange,
  onConvertedToPack,
  onReplayedLive,
  onRulesChanged,
}) => {
  const { toast } = useApp();

  const [archives, setArchives] = useState<DirectorArchiveSummary[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [outcomeFilter, setOutcomeFilter] = useState<"all" | "victory" | "snapshot" | "abandoned">("all");
  const [query, setQuery] = useState<string>("");
  const [busyId, setBusyId] = useState<string>("");
  const [replayOpenId, setReplayOpenId] = useState<string>("");
  const [convertConflict, setConvertConflict] = useState<{
    archive: DirectorArchiveSummary;
    existingPackId: string;
    newPackId: string;
  } | null>(null);

  // Save current run modal
  const [saveOpen, setSaveOpen] = useState<boolean>(false);
  const [saveTitle, setSaveTitle] = useState<string>("");
  const [saveNote, setSaveNote] = useState<string>("");
  const [saveOutcome, setSaveOutcome] = useState<string>("in_progress");

  // Battle Report Card modal
  const [cardOpen, setCardOpen] = useState<boolean>(false);
  const [cardLoading, setCardLoading] = useState<boolean>(false);
  const [reportCard, setReportCard] = useState<DirectorReportCard | null>(null);
  const [pngTheme, setPngTheme] = useState<ThemeMode>(themeMode);
  const [exportingPng, setExportingPng] = useState<boolean>(false);

  useEffect(() => {
    setPngTheme(themeMode);
  }, [themeMode]);

  const loadArchives = useCallback(
    async (silent = false) => {
      setLoading(true);
      try {
        const list = await listDirectorArchives();
        setArchives(list);
        onArchivesCountChange?.(list.length);
      } catch (e: any) {
        if (!silent) toast(`加载种子地图档案库失败: ${e.message}`, "err");
      } finally {
        setLoading(false);
      }
    },
    [onArchivesCountChange, toast],
  );

  useEffect(() => {
    void loadArchives(true);
  }, [loadArchives, refreshTick]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return archives.filter((a) => {
      if (outcomeFilter !== "all") {
        const low = (a.outcome || "").toLowerCase();
        if (outcomeFilter === "victory" && !(low === "victory" || low === "win" || low === "clear")) {
          return false;
        }
        if (
          outcomeFilter === "abandoned" &&
          !(low === "give_up" || low === "abandoned" || low === "abandon" || low === "defeat" || low === "fail")
        ) {
          return false;
        }
        if (
          outcomeFilter === "snapshot" &&
          (low === "victory" ||
            low === "win" ||
            low === "clear" ||
            low === "give_up" ||
            low === "abandoned" ||
            low === "abandon" ||
            low === "defeat" ||
            low === "fail")
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        a.title.toLowerCase().includes(q) ||
        a.seed.toLowerCase().includes(q) ||
        a.theme.toLowerCase().includes(q) ||
        a.theme_name.toLowerCase().includes(q) ||
        a.note.toLowerCase().includes(q)
      );
    });
  }, [archives, outcomeFilter, query]);

  const handleCopySeed = async (seed: string) => {
    if (!seed) {
      toast("该档案无固定种子码", "warn");
      return;
    }
    try {
      await navigator.clipboard.writeText(seed);
      toast(`已复制种子码: ${seed}`, "ok");
    } catch {
      toast(`种子码: ${seed}`, "info");
    }
  };

  const handleOpenReportCard = async (archiveId: string) => {
    setCardOpen(true);
    setCardLoading(true);
    setReportCard(null);
    try {
      const card = await getDirectorReportCard(archiveId);
      setReportCard(card);
    } catch (e: any) {
      toast(`加载通关战报卡失败: ${e.message}`, "err");
      setCardOpen(false);
    } finally {
      setCardLoading(false);
    }
  };

  const executeConvertPack = async (
    archive: DirectorArchiveSummary,
    opts?: { packId?: string; overwrite?: boolean },
  ) => {
    setBusyId(`conv-${archive.id}`);
    try {
      const res = await convertArchiveToPack(archive.id, {
        pack_id: opts?.packId,
        name: `${archive.title} (改编包)`,
        description: archive.note || `由种子档案 ${archive.seed || archive.id} 转换`,
        overwrite: opts?.overwrite,
      });
      setConvertConflict(null);
      toast(`已转为可编辑地图包: ${res.pack_id}`, "ok");
      if (res.pack_id) {
        onConvertedToPack(res.pack_id);
      }
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 409) {
        const collisionId = opts?.packId || makeDefaultArchivePackId(archive.id);
        setConvertConflict({
          archive,
          existingPackId: collisionId,
          newPackId: makeUniqueArchivePackId(archive.id),
        });
        toast(`地图包 ID「${collisionId}」已存在，请选择另存为新副本或确认覆盖`, "warn");
      } else {
        toast(`转换地图包失败: ${e?.message || String(e)}`, "err");
      }
    } finally {
      setBusyId("");
    }
  };

  const handleConvertPack = async (archive: DirectorArchiveSummary) => {
    const defaultPackId = makeDefaultArchivePackId(archive.id);
    if (existingPackIds.includes(defaultPackId)) {
      setConvertConflict({
        archive,
        existingPackId: defaultPackId,
        newPackId: makeUniqueArchivePackId(archive.id),
      });
      return;
    }
    await executeConvertPack(archive);
  };

  const handleReplay = async (archive: DirectorArchiveSummary, mode: "apply_map" | "set_seed_only") => {
    const trimmedSeed = (archive.seed || "").trim();
    if (mode === "set_seed_only" && !trimmedSeed) {
      toast("该档案没有固定种子码，无法仅设为下局种子", "warn");
      return;
    }

    let allowFallbackPack: boolean | undefined;
    if (mode === "apply_map") {
      if (!liveActive) {
        const confirmed = window.confirm(
          "当前未检测到进行中的肉鸽对局。继续执行将把该档案创建为持久化地图包，并设为下一局默认激活地图（会修改工坊规则）。是否确认继续？",
        );
        if (!confirmed) return;
        allowFallbackPack = true;
      } else {
        allowFallbackPack = false;
      }
    }

    setBusyId(`rep-${archive.id}-${mode}`);
    try {
      let res = await replayDirectorArchive(archive.id, {
        player_id: playerId || undefined,
        mode,
        allow_fallback_pack: allowFallbackPack,
      });

      // Handle live run having ended between UI check and server request
      if (mode === "apply_map" && res?.applied_to_live === false && !res?.pack_id && !allowFallbackPack) {
        const confirmed = window.confirm(
          "服务端检测到当前玩家已无进行中对局。是否将该档案保存为持久化地图包并激活为下一局默认地图？",
        );
        if (confirmed) {
          res = await replayDirectorArchive(archive.id, {
            player_id: playerId || undefined,
            mode: "apply_map",
            allow_fallback_pack: true,
          });
        } else {
          setReplayOpenId("");
          toast("已取消持久化激活操作", "info");
          return;
        }
      }

      setReplayOpenId("");
      if (mode === "apply_map") {
        if (res?.applied_to_live) {
          toast(`已将档案「${archive.title}」路线套用到当前进行中对局！`, "ok");
          onReplayedLive?.(true);
        } else if (res?.pack_id) {
          toast(
            `当前无进行中对局，已将档案保存为持久化地图包「${res.pack_id}」并设为下一局默认激活地图`,
            "info",
          );
          onRulesChanged?.();
          onReplayedLive?.(false, String(res.pack_id));
        } else {
          toast("当前无进行中对局，未改动实时对局状态", "warn");
          onReplayedLive?.(false);
        }
      } else {
        const effectiveSeed = String(res?.seed ?? trimmedSeed).trim();
        if (!effectiveSeed) {
          toast("该档案无可用种子码，未修改规则", "warn");
        } else if (res?.applied_to_live) {
          toast(`已将种子「${effectiveSeed}」设为下局固定种子并同步至当前对局`, "ok");
          onRulesChanged?.();
        } else {
          toast(`已将种子「${effectiveSeed}」设为下局固定种子（未改动当前对局）`, "ok");
          onRulesChanged?.();
        }
      }
    } catch (e: any) {
      if (
        mode === "apply_map" &&
        !allowFallbackPack &&
        e instanceof ApiError &&
        (e.status === 409 || e.status === 400) &&
        /active|live|fallback|confirm/i.test(e.message)
      ) {
        const confirmed = window.confirm(
          `${e.message}\n\n是否确认将该档案保存为持久化地图包并激活为下一局默认地图？`,
        );
        if (confirmed) {
          try {
            const retryRes = await replayDirectorArchive(archive.id, {
              player_id: playerId || undefined,
              mode: "apply_map",
              allow_fallback_pack: true,
            });
            setReplayOpenId("");
            if (retryRes?.applied_to_live) {
              toast(`已将档案「${archive.title}」路线套用到当前进行中对局！`, "ok");
              onReplayedLive?.(true);
            } else if (retryRes?.pack_id) {
              toast(
                `已将档案保存为持久化地图包「${retryRes.pack_id}」并设为下一局默认激活地图`,
                "info",
              );
              onRulesChanged?.();
              onReplayedLive?.(false, String(retryRes.pack_id));
            }
            return;
          } catch (retryErr: any) {
            toast(`持久化激活失败: ${retryErr?.message || String(retryErr)}`, "err");
            return;
          }
        }
        return;
      }
      toast(`重玩/复用失败: ${e?.message || String(e)}`, "err");
    } finally {
      setBusyId("");
    }
  };

  const handleDelete = async (archive: DirectorArchiveSummary) => {
    if (!window.confirm(`确定永久删除档案「${archive.title}」吗？`)) return;
    setBusyId(`del-${archive.id}`);
    try {
      await deleteDirectorArchive(archive.id);
      toast("已删除地图档案", "ok");
      await loadArchives(true);
    } catch (e: any) {
      toast(`删除失败: ${e.message}`, "err");
    } finally {
      setBusyId("");
    }
  };

  const handleSaveCurrentRun = async () => {
    setBusyId("save-new");
    try {
      await saveDirectorArchive({
        player_id: playerId || undefined,
        title: saveTitle.trim() || undefined,
        note: saveNote.trim() || undefined,
        outcome: saveOutcome,
      });
      setSaveOpen(false);
      setSaveTitle("");
      setSaveNote("");
      toast("已归档当前肉鸽对局至档案库", "ok");
      await loadArchives(true);
    } catch (e: any) {
      toast(`归档失败: ${e.message}`, "err");
    } finally {
      setBusyId("");
    }
  };

  const handleExportPng = async () => {
    if (!reportCard) return;
    setExportingPng(true);
    try {
      const fname = await exportReportCardPng(reportCard, pngTheme);
      toast(`已导出战报卡 PNG: ${fname}`, "ok");
    } catch (e: any) {
      toast(`导出 PNG 失败: ${e.message}`, "err");
    } finally {
      setExportingPng(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      {/* Toolbar & Filters */}
      <Panel
        title="种子地图档案库 & 通关战报卡"
        code={`D3 // ${archives.length} ARCHIVES`}
        accent="cyan"
        actions={
          <div className="flex items-center gap-1.5 flex-wrap">
            <Button variant="primary" size="xs" chamfer onClick={() => setSaveOpen(true)}>
              <Archive size={11} />
              归档当前对局
            </Button>
            <Button variant="ghost" size="xs" loading={loading} onClick={() => void loadArchives(false)}>
              <RefreshCw size={11} />
              刷新
            </Button>
          </div>
        }
        bodyClassName="flex flex-col gap-3"
      >
        <div className="flex items-center justify-between gap-2.5 flex-wrap">
          <SegmentedControl
            size="xs"
            value={outcomeFilter}
            onChange={setOutcomeFilter}
            options={[
              { value: "all", label: `全部 (${archives.length})` },
              { value: "victory", label: "胜利通关" },
              { value: "snapshot", label: "探索留档" },
              { value: "abandoned", label: "放弃留档" },
            ]}
          />
          <div className="relative w-full sm:w-[260px]">
            <Search
              size={12}
              className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-dim)] pointer-events-none"
            />
            <Input
              compact
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索标题、种子码、主题或备注..."
              className="!pl-7"
            />
          </div>
        </div>

        {/* Archive Cards Grid */}
        {!filtered.length ? (
          <EmptyState
            icon={<Archive size={26} />}
            title={archives.length ? "没有符合筛选条件的档案" : "档案库暂无保存的肉鸽地图"}
            description={
              archives.length
                ? "请尝试切换结果筛选或清空搜索词。"
                : "在「局内实时导演」中点击「收藏本局地图到档案库」，或通关胜利结算后自动留档，即可在此回看战报卡、导出 PNG、复用种子或转为可编辑地图包。"
            }
            action={
              !archives.length ? (
                <Button variant="primary" size="sm" onClick={() => setSaveOpen(true)}>
                  <Archive size={12} />
                  立即归档当前对局
                </Button>
              ) : undefined
            }
          />
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {filtered.map((item) => {
              const om = outcomeMeta(item.outcome);
              const replayOpen = replayOpenId === item.id;
              return (
                <div
                  key={item.id}
                  className="ak-panel relative overflow-hidden pl-4 pr-3.5 py-3 flex flex-col gap-2.5 hover:border-[var(--border-strong)] transition-colors"
                >
                  <div className={`absolute left-0 top-0 bottom-0 w-[3px] ${om.rail}`} />

                  {/* Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap mb-1">
                        <Badge tone={om.tone}>{om.label}</Badge>
                        <Badge tone="neutral">{`${item.theme} · ${item.theme_name}`}</Badge>
                        {item.ending_name && <Badge tone="yellow">{item.ending_name}</Badge>}
                      </div>
                      <h3 className="text-[13.5px] font-semibold text-[var(--text-primary)] m-0 truncate">
                        {item.title}
                      </h3>
                      {item.note && (
                        <p className="text-[11.5px] text-[var(--text-muted)] mt-0.5 mb-0 line-clamp-1">
                          {item.note}
                        </p>
                      )}
                    </div>
                    <span className="ak-mono text-[10px] text-[var(--text-dim)] shrink-0">
                      {fmtTime(item.created_at)}
                    </span>
                  </div>

                  {/* Seed & Telemetry Strip */}
                  <div className="flex items-center justify-between gap-2 flex-wrap px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="ak-mono text-[10px] text-[var(--text-dim)] uppercase">SEED</span>
                      <span className="ak-mono text-[11.5px] font-semibold text-[var(--accent-cyan)] truncate max-w-[180px]">
                        {item.seed || "(随机种子)"}
                      </span>
                      {item.seed && (
                        <button
                          type="button"
                          onClick={() => void handleCopySeed(item.seed)}
                          title="复制种子码"
                          className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          <Copy size={11} />
                        </button>
                      )}
                    </div>
                    <div className="ak-mono text-[10.5px] text-[var(--text-muted)] flex items-center gap-2.5 shrink-0">
                      <span>{item.zone_count} 层</span>
                      <span>{item.node_count} 节点</span>
                      {item.splices_count > 0 && (
                        <span className="text-[var(--accent-amber)]">热插 ×{item.splices_count}</span>
                      )}
                      {item.duration_sec > 0 && <span>{fmtDuration(item.duration_sec)}</span>}
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex items-center justify-between gap-1.5 flex-wrap pt-0.5">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Button
                        variant="cyan"
                        size="xs"
                        onClick={() => void handleOpenReportCard(item.id)}
                      >
                        <BarChart3 size={11} />
                        查看通关战报卡
                      </Button>
                      <Button
                        variant="primary"
                        size="xs"
                        loading={busyId === `conv-${item.id}`}
                        onClick={() => void handleConvertPack(item)}
                      >
                        <FolderEdit size={11} />
                        转为可编辑地图包
                      </Button>
                      <Button
                        variant="secondary"
                        size="xs"
                        onClick={() => setReplayOpenId(replayOpen ? "" : item.id)}
                      >
                        <Play size={11} />
                        重玩 / 复用种子
                      </Button>
                    </div>
                    <Button
                      variant="danger"
                      size="xs"
                      loading={busyId === `del-${item.id}`}
                      onClick={() => void handleDelete(item)}
                      title="删除此档案"
                    >
                      <Trash2 size={11} />
                    </Button>
                  </div>

                  {/* Inline Replay Mode Choice */}
                  {replayOpen && (
                    <div className="p-2 bg-[var(--bg-elevated)] border border-[var(--accent-cyan-border)] rounded-[2px] flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] text-[var(--text-secondary)]">
                        {liveActive
                          ? "选择复用方式（当前有进行中对局）："
                          : "选择复用方式（当前无进行中对局，套用路线需确认持久化）："}
                      </span>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Button
                          variant="primary"
                          size="xs"
                          loading={busyId === `rep-${item.id}-apply_map`}
                          onClick={() => void handleReplay(item, "apply_map")}
                          title={
                            liveActive
                              ? "直接将本档案路线热注入到当前进行中的肉鸽对局"
                              : "当前无进行中对局：确认后将生成持久化地图包并激活为下一局默认路线"
                          }
                        >
                          <Zap size={11} />
                          {liveActive ? "套用到当前对局" : "持久化为下局地图包"}
                        </Button>
                        <Button
                          variant="secondary"
                          size="xs"
                          disabled={!item.seed?.trim()}
                          title={
                            item.seed?.trim()
                              ? "仅写入工坊规则 custom_seed，不影响当前进行中对局"
                              : "该档案无固定种子码，无法仅复用种子"
                          }
                          loading={busyId === `rep-${item.id}-set_seed_only`}
                          onClick={() => void handleReplay(item, "set_seed_only")}
                        >
                          <Sparkles size={11} />
                          仅设为下局种子
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Panel>

      {/* Save Current Run Modal */}
      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title="归档当前肉鸽地图"
        code="D3 // SNAPSHOT RUN"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSaveOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              chamfer
              loading={busyId === "save-new"}
              onClick={() => void handleSaveCurrentRun()}
            >
              <Archive size={12} />
              保存档案
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="档案标题" hint="可选">
            <Input
              value={saveTitle}
              onChange={(e) => setSaveTitle(e.target.value)}
              placeholder="留空自动按主题和楼层命名"
            />
          </Field>
          <Field label="归档状态">
            <Select value={saveOutcome} onChange={(e) => setSaveOutcome(e.target.value)}>
              <option value="in_progress">探索留档 (in_progress)</option>
              <option value="victory">胜利通关 (victory)</option>
              <option value="give_up">放弃留档 (give_up)</option>
            </Select>
          </Field>
          <Field label="备注说明" hint="可选">
            <Input
              value={saveNote}
              onChange={(e) => setSaveNote(e.target.value)}
              placeholder="记录本次种子或路线特点"
            />
          </Field>
        </div>
      </Modal>

      {/* Rich PRTS / Endfield Battle Report Card Modal */}
      <Modal
        open={cardOpen}
        onClose={() => setCardOpen(false)}
        title={reportCard ? reportCard.title : "加载通关战报卡..."}
        code="PRTS // BATTLE REPORT CARD"
        widthClass="max-w-4xl"
        footer={
          <div className="w-full flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">PNG 导出主题:</span>
              <SegmentedControl
                size="xs"
                value={pngTheme}
                onChange={setPngTheme}
                options={[
                  { value: "prts-dark", label: "PRTS 暗黑" },
                  { value: "endfield-light", label: "终末地冷白" },
                ]}
              />
            </div>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" onClick={() => setCardOpen(false)}>
                关闭
              </Button>
              <Button
                variant="primary"
                size="sm"
                chamfer
                disabled={!reportCard}
                loading={exportingPng}
                onClick={() => void handleExportPng()}
              >
                <Download size={12} />
                导出 PNG 战报卡
              </Button>
            </div>
          </div>
        }
      >
        {cardLoading || !reportCard ? (
          <div className="py-16 text-center text-[12.5px] text-[var(--text-muted)]">
            正在汇总路线拓扑、藏品阵容与局内 DPS 战报...
          </div>
        ) : (
          <div className="flex flex-col gap-3.5">
            {/* Report Card Tactical Header */}
            <div className="ak-panel ak-reticle border-t-2 border-t-[var(--accent-yellow)] p-3.5 bg-[var(--bg-elevated)]/70 flex flex-col gap-2">
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap mb-1">
                    <Badge tone={outcomeMeta(reportCard.outcome).tone}>
                      <Trophy size={10} />
                      {outcomeMeta(reportCard.outcome).label}
                    </Badge>
                    <Badge tone="cyan">{`${reportCard.theme} · ${reportCard.theme_name}`}</Badge>
                    {reportCard.ending_name && (
                      <Badge tone="yellow">{reportCard.ending_name}</Badge>
                    )}
                  </div>
                  <h2 className="text-[17px] font-bold text-[var(--text-primary)] m-0">
                    {reportCard.title}
                  </h2>
                  {reportCard.note && (
                    <p className="text-[12px] text-[var(--text-muted)] mt-1 mb-0">
                      {reportCard.note}
                    </p>
                  )}
                </div>

                <div className="flex flex-col items-end gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopySeed(reportCard.seed)}
                    className="ak-mono inline-flex items-center gap-1.5 px-2 py-1 bg-[var(--bg-inset)] border border-[var(--border-default)] hover:border-[var(--accent-cyan)] rounded-[2px] text-[11px] text-[var(--accent-cyan)] cursor-pointer"
                  >
                    <span>SEED: {reportCard.seed || "RANDOM"}</span>
                    {reportCard.seed && <Copy size={10} />}
                  </button>
                  <div className="ak-mono text-[10.5px] text-[var(--text-dim)] flex items-center gap-2">
                    <span className="inline-flex items-center gap-1">
                      <Clock size={10} /> {fmtDuration(reportCard.duration_sec)}
                    </span>
                    <span>{fmtTime(reportCard.created_at)}</span>
                  </div>
                </div>
              </div>

              {/* Final Resources Row */}
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <div className="p-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">GOLD</div>
                  <div className="ak-mono text-[15px] font-bold text-[var(--accent-amber)]">
                    {reportCard.resources.gold}
                  </div>
                </div>
                <div className="p-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">HOPE</div>
                  <div className="ak-mono text-[15px] font-bold text-[var(--accent-cyan)]">
                    {reportCard.resources.hope}
                  </div>
                </div>
                <div className="p-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">HP</div>
                  <div className="ak-mono text-[15px] font-bold text-[var(--accent-emerald)]">
                    {reportCard.resources.hp_current}/
                    {reportCard.resources.hp_max || reportCard.resources.hp_current}
                  </div>
                </div>
                <div className="p-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">SHIELD</div>
                  <div className="ak-mono text-[15px] font-bold text-[var(--text-primary)]">
                    {reportCard.resources.shield}
                  </div>
                </div>
                <div className="p-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">ZONES / NODES</div>
                  <div className="ak-mono text-[15px] font-bold text-[var(--text-primary)]">
                    {reportCard.zone_count}F · {reportCard.node_count}N
                  </div>
                </div>
                <div className="p-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">SPLICES</div>
                  <div className="ak-mono text-[15px] font-bold text-[var(--accent-amber)]">
                    {reportCard.splices_count}
                  </div>
                </div>
              </div>
            </div>

            {/* Mini SVG Route Topology Preview */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  通关路线拓扑预览 ({reportCard.zones.length} 层)
                </span>
                <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                  虚线=热插线 · 红点=直通终局 · 黄点=层终点
                </span>
              </div>
              {reportCard.zones.length > 0 ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {reportCard.zones.map((z) => (
                    <MiniZoneSvg key={z.zone_index} zone={z} themeMode={themeMode} />
                  ))}
                </div>
              ) : (
                <div className="text-[11.5px] text-[var(--text-muted)] p-3 border border-dashed border-[var(--border-default)] rounded-[2px]">
                  此档案未包含楼层拓扑数据
                </div>
              )}
            </div>

            {/* Core Relics + Squad Roster */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="p-3 bg-[var(--bg-inset)]/55 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Sparkles size={12} className="text-[var(--accent-amber)]" />
                    核心藏品 ({reportCard.relics.length})
                  </span>
                </div>
                {reportCard.relics.length > 0 ? (
                  <div className="flex items-center gap-1.5 flex-wrap max-h-[140px] overflow-y-auto ak-scroll">
                    {reportCard.relics.map((r, idx) => (
                      <Badge key={`${r.id}-${idx}`} tone="neutral" mono={false}>
                        <span>{r.name || r.id}</span>
                        {r.count && r.count > 1 && (
                          <span className="ak-mono text-[var(--accent-amber)]">×{r.count}</span>
                        )}
                      </Badge>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11.5px] text-[var(--text-dim)]">暂无藏品记录</div>
                )}
              </div>

              <div className="p-3 bg-[var(--bg-inset)]/55 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Users size={12} className="text-[var(--accent-cyan)]" />
                    编队阵容 ({reportCard.squad.length})
                  </span>
                </div>
                {reportCard.squad.length > 0 ? (
                  <div className="grid grid-cols-2 gap-1.5 max-h-[140px] overflow-y-auto ak-scroll">
                    {reportCard.squad.map((op, idx) => (
                      <div
                        key={`${op.char_id}-${idx}`}
                        className="px-2 py-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-between gap-1.5"
                      >
                        <div className="flex items-center gap-1.5 min-w-0">
                          <OperatorClassIcon profession={op.profession} size={14} />
                          <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                            {op.name}
                          </span>
                        </div>
                        <span className="ak-mono text-[10px] text-[var(--text-dim)] shrink-0">
                          E{op.evolvePhase}·Lv{op.level}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11.5px] text-[var(--text-dim)]">暂无编队干员记录</div>
                )}
              </div>
            </div>

            {/* Zone & Operator DPS Bar Chart */}
            <div className="p-3 bg-[var(--bg-inset)]/55 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
                  <BarChart3 size={13} className="text-[var(--accent-cyan)]" />
                  干员伤害与楼层 DPS 汇总
                </span>
                <div className="flex items-center gap-2.5 text-[10.5px] text-[var(--text-muted)]">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 inline-block" style={{ backgroundColor: DPS_COLORS.phys }} />
                    物理
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 inline-block" style={{ backgroundColor: DPS_COLORS.arts }} />
                    法术
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 inline-block" style={{ backgroundColor: DPS_COLORS.trueDmg }} />
                    真伤
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 inline-block" style={{ backgroundColor: DPS_COLORS.elem }} />
                    元素
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2 h-2 inline-block" style={{ backgroundColor: DPS_COLORS.heal }} />
                    治疗
                  </span>
                </div>
              </div>

              {reportCard.dps_summary.operators.length === 0 &&
              reportCard.dps_summary.zones.length === 0 ? (
                <EmptyState
                  icon={<FileOutput size={20} />}
                  title="暂无局内 DPS 战报记录"
                  description="本局归档时未捕获关联的 S1 战斗伤害日志；若开启局内 DPS 战报上报，此处将自动展示各楼层与干员伤害构成柱状图。"
                  className="!py-6"
                />
              ) : (
                <div className="flex flex-col gap-3">
                  {/* Operator DPS Bars */}
                  {reportCard.dps_summary.operators.length > 0 && (() => {
                    const maxOpVal = Math.max(
                      1,
                      ...reportCard.dps_summary.operators.map(
                        (o) =>
                          Math.max(o.total_dmg, o.phys_dmg + o.arts_dmg + o.true_dmg + o.elem_dmg) +
                          o.heal,
                      ),
                    );
                    return (
                      <div className="flex flex-col gap-1.5">
                        {reportCard.dps_summary.operators.slice(0, 10).map((op) => {
                          const hasSegs =
                            op.phys_dmg + op.arts_dmg + op.true_dmg + op.elem_dmg + op.heal > 0;
                          return (
                            <div
                              key={op.char_id || op.name}
                              className="grid grid-cols-[120px_minmax(0,1fr)_130px] items-center gap-2 text-[11.5px]"
                            >
                              <div className="flex items-center gap-1.5 min-w-0">
                                <OperatorClassIcon profession={op.profession} size={13} />
                                <span className="font-medium text-[var(--text-primary)] truncate">
                                  {op.name}
                                </span>
                              </div>
                              <div className="h-3.5 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[1px] overflow-hidden flex">
                                {hasSegs ? (
                                  <>
                                    {op.phys_dmg > 0 && (
                                      <div
                                        style={{
                                          width: `${(op.phys_dmg / maxOpVal) * 100}%`,
                                          backgroundColor: DPS_COLORS.phys,
                                        }}
                                      />
                                    )}
                                    {op.arts_dmg > 0 && (
                                      <div
                                        style={{
                                          width: `${(op.arts_dmg / maxOpVal) * 100}%`,
                                          backgroundColor: DPS_COLORS.arts,
                                        }}
                                      />
                                    )}
                                    {op.true_dmg > 0 && (
                                      <div
                                        style={{
                                          width: `${(op.true_dmg / maxOpVal) * 100}%`,
                                          backgroundColor: DPS_COLORS.trueDmg,
                                        }}
                                      />
                                    )}
                                    {op.elem_dmg > 0 && (
                                      <div
                                        style={{
                                          width: `${(op.elem_dmg / maxOpVal) * 100}%`,
                                          backgroundColor: DPS_COLORS.elem,
                                        }}
                                      />
                                    )}
                                    {op.heal > 0 && (
                                      <div
                                        style={{
                                          width: `${(op.heal / maxOpVal) * 100}%`,
                                          backgroundColor: DPS_COLORS.heal,
                                        }}
                                      />
                                    )}
                                  </>
                                ) : (
                                  <div
                                    style={{
                                      width: `${(op.total_dmg / maxOpVal) * 100}%`,
                                      backgroundColor: DPS_COLORS.arts,
                                    }}
                                  />
                                )}
                              </div>
                              <div className="ak-mono text-[10.5px] text-right text-[var(--text-secondary)]">
                                {fmtNum(op.total_dmg)} · {fmtNum(op.dps, 1)}/s
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}

                  {/* Per-Zone DPS Bars */}
                  {reportCard.dps_summary.zones.length > 0 && (() => {
                    const maxZoneDmg = Math.max(
                      1,
                      ...reportCard.dps_summary.zones.map((z) => z.total_damage),
                    );
                    return (
                      <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-1.5">
                        <div className="ak-mono text-[10px] uppercase text-[var(--text-dim)]">
                          PER-STAGE / ZONE DAMAGE
                        </div>
                        {reportCard.dps_summary.zones.map((z, zIdx) => (
                          <div
                            key={`${z.zone_index}-${z.name}-${zIdx}`}
                            className="grid grid-cols-[150px_minmax(0,1fr)_130px] items-center gap-2 text-[11px]"
                          >
                            <span className="ak-mono text-[var(--text-secondary)] truncate" title={z.name}>
                              {z.name}
                            </span>
                            <div className="h-2.5 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[1px] overflow-hidden">
                              <div
                                className="h-full bg-[var(--accent-cyan)]"
                                style={{ width: `${(z.total_damage / maxZoneDmg) * 100}%` }}
                              />
                            </div>
                            <span className="ak-mono text-right text-[var(--text-muted)]">
                              {fmtNum(z.total_damage)}
                              {z.duration_sec > 0 ? ` · ${fmtDuration(z.duration_sec)}` : ""}
                            </span>
                          </div>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>
          </div>
        )}
      </Modal>

      {/* Archive -> Pack ID Collision Resolution Modal (T4-P1-6) */}
      <Modal
        open={Boolean(convertConflict)}
        onClose={() => setConvertConflict(null)}
        title="地图包 ID 冲突确认"
        code={convertConflict?.existingPackId}
        widthClass="max-w-md"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConvertConflict(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              size="sm"
              loading={Boolean(convertConflict && busyId === `conv-${convertConflict.archive.id}`)}
              onClick={() => {
                if (!convertConflict) return;
                void executeConvertPack(convertConflict.archive, {
                  packId: convertConflict.existingPackId,
                  overwrite: true,
                });
              }}
            >
              覆盖原包
            </Button>
            <Button
              variant="primary"
              size="sm"
              chamfer
              loading={Boolean(convertConflict && busyId === `conv-${convertConflict.archive.id}`)}
              disabled={!convertConflict?.newPackId.trim()}
              onClick={() => {
                if (!convertConflict) return;
                void executeConvertPack(convertConflict.archive, {
                  packId: convertConflict.newPackId.trim(),
                  overwrite: false,
                });
              }}
            >
              另存为新副本
            </Button>
          </>
        }
      >
        {convertConflict && (
          <div className="flex flex-col gap-3">
            <p className="text-[12px] text-[var(--text-secondary)] m-0 leading-relaxed">
              地图包 <span className="ak-mono text-[var(--accent-yellow)]">{convertConflict.existingPackId}</span>{" "}
              已存在。直接覆盖会丢失该包此前的编辑内容；建议修改为唯一 ID 另存为新副本。
            </p>
            <Field label="新副本 Pack ID" hint="仅支持字母、数字、._-">
              <Input
                mono
                value={convertConflict.newPackId}
                onChange={(e) =>
                  setConvertConflict((prev) =>
                    prev ? { ...prev, newPackId: e.target.value } : null,
                  )
                }
                placeholder="arch_xxx_copy"
              />
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
};
