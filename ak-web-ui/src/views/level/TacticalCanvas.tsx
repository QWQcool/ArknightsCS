/* ArknightsCS Web GM — S5 Dominant Tactical Stage Canvas + Embedded Wave Timeline Player */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, RotateCcw } from "lucide-react";
import { Badge, Button, Select } from "../../components";
import {
  STUDIO_LEVEL_CELL,
  TILE_META,
  getRoutePoints,
  routeColorFor,
  tileSurfaceStyle,
} from "./levelModel";
import type { AkLevel, EditorMode, SimSchedule, TileKey } from "./types";

export interface TacticalCanvasProps {
  level: AkLevel;
  mode: EditorMode;
  activeTile: TileKey;
  selectedRouteIdx: number;
  isLight: boolean;
  simSchedule: SimSchedule;
  simTime: number;
  simPlaying: boolean;
  simSpeed: number;
  onCellAction: (row: number, col: number, isDrag: boolean) => void;
  onTogglePlay: () => void;
  onResetSim: () => void;
  onSpeedChange: (speed: number) => void;
  onScrub: (time: number) => void;
}

const CHAMFER_CASING = "-12.5,-8 -8,-12.5 8,-12.5 12.5,-8 12.5,8 8,12.5 -8,12.5 -12.5,8";
const CHAMFER_PLATE = "-11,-7 -7,-11 7,-11 11,-7 11,7 7,11 -7,11 -11,7";

export const TacticalCanvas: React.FC<TacticalCanvasProps> = ({
  level,
  mode,
  activeTile,
  selectedRouteIdx,
  isLight,
  simSchedule,
  simTime,
  simPlaying,
  simSpeed,
  onCellAction,
  onTogglePlay,
  onResetSim,
  onSpeedChange,
  onScrub,
}) => {
  const stageAreaRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLInputElement>(null);
  const paintingRef = useRef<boolean>(false);
  const [cellPx, setCellPx] = useState<number>(60);
  const [hoverCell, setHoverCell] = useState<{ row: number; col: number } | null>(null);

  // Also listen to native input events on scrubber so programmatic DOM automation works reliably
  useEffect(() => {
    const el = scrubberRef.current;
    if (!el) return;
    const onNativeInput = () => {
      const v = Number(el.value);
      if (Number.isFinite(v)) onScrub(v);
    };
    el.addEventListener("input", onNativeInput);
    return () => el.removeEventListener("input", onNativeInput);
  }, [onScrub]);

  // Stop drag-painting when pointer is released anywhere
  useEffect(() => {
    const stopPaint = () => {
      paintingRef.current = false;
    };
    window.addEventListener("pointerup", stopPaint);
    window.addEventListener("pointercancel", stopPaint);
    return () => {
      window.removeEventListener("pointerup", stopPaint);
      window.removeEventListener("pointercancel", stopPaint);
    };
  }, []);

  // Measure available stage area and fit exact square tiles cleanly above the fold
  useEffect(() => {
    const el = stageAreaRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      // Reserve space for subtle coordinate rulers (22px left, 18px top) + frame padding (28px)
      const availW = Math.max(180, rect.width - 52);
      const availH = Math.max(140, rect.height - 46);
      const fit = Math.floor(Math.min(availW / level.cols, availH / level.rows));
      setCellPx(Math.max(28, Math.min(78, fit)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [level.rows, level.cols]);

  // Pre-collect overlapping start/end badges per tile so co-located S#/E# stay 100% legible
  const endpointBuckets = useMemo(() => {
    const map = new Map<string, string[]>();
    level.routes.forEach((rt, rIdx) => {
      const pts = getRoutePoints(rt);
      pts.forEach((p, ptIdx) => {
        if (p.kind !== "start" && p.kind !== "end") return;
        const key = `${p.row},${p.col}`;
        const list = map.get(key);
        if (list) list.push(`${rIdx}:${ptIdx}`);
        else map.set(key, [`${rIdx}:${ptIdx}`]);
      });
    });
    return map;
  }, [level.routes]);

  const endpointOffsetFor = (row: number, col: number, token: string): { dx: number; dy: number } => {
    const bucket = endpointBuckets.get(`${row},${col}`);
    if (!bucket || bucket.length <= 1) return { dx: 0, dy: 0 };
    const slot = bucket.indexOf(token);
    if (slot < 0) return { dx: 0, dy: 0 };
    if (bucket.length === 2) {
      return { dx: 0, dy: slot === 0 ? -12 : 12 };
    }
    const gridOffsets = [
      { dx: -11, dy: -11 },
      { dx: 11, dy: -11 },
      { dx: -11, dy: 11 },
      { dx: 11, dy: 11 },
    ];
    return gridOffsets[slot % gridOffsets.length];
  };

  // Unselected routes first, selected route last so active route sits cleanly on top
  const orderedRoutes = useMemo(
    () =>
      level.routes
        .map((rt, rIdx) => ({ rt, rIdx }))
        .sort((a, b) => {
          const aSel = a.rIdx === selectedRouteIdx ? 1 : 0;
          const bSel = b.rIdx === selectedRouteIdx ? 1 : 0;
          return aSel - bSel || a.rIdx - b.rIdx;
        }),
    [level.routes, selectedRouteIdx],
  );

  // Evaluate active & finished enemies at current simTime
  const simFrame = useMemo(() => {
    let active = 0;
    let finished = 0;
    const markers: Array<{
      key: string;
      x: number;
      y: number;
      color: string;
      waiting: boolean;
      isHeavy: boolean;
      shortLabel: string;
      radius: number;
      fontSize: number;
    }> = [];

    simSchedule.instances.forEach((inst) => {
      if (simTime < inst.spawnTime) return;
      if (simTime >= inst.endTime) {
        finished++;
        return;
      }
      active++;
      const rel = simTime - inst.spawnTime;
      let r = inst.startPos.row;
      let c = inst.startPos.col;
      let waiting = false;
      for (let i = 0; i < inst.segs.length; i++) {
        const s = inst.segs[i];
        if (rel >= s.t0 && rel <= s.t1) {
          const frac = s.t1 > s.t0 ? (rel - s.t0) / (s.t1 - s.t0) : 1;
          r = s.r0 + (s.r1 - s.r0) * frac;
          c = s.c0 + (s.c1 - s.c0) * frac;
          waiting = s.wait;
          break;
        }
      }
      const x = (c + 0.5) * STUDIO_LEVEL_CELL;
      const y = (r + 0.5) * STUDIO_LEVEL_CELL;
      const color = routeColorFor(inst.routeIdx, isLight);
      const lblLen = inst.shortLabel.length;
      const radius = inst.isHeavy ? 12 : lblLen >= 3 ? 9.8 : 8.8;
      const fontSize = inst.isHeavy ? 7.6 : lblLen >= 3 ? 6.8 : 7.5;
      markers.push({
        key: inst.key,
        x,
        y,
        color,
        waiting,
        isHeavy: inst.isHeavy,
        shortLabel: inst.shortLabel,
        radius,
        fontSize,
      });
    });

    return { active, finished, markers };
  }, [simSchedule, simTime, isLight]);

  // Unique spawn timestamps for timeline rail markers
  const spawnTicks = useMemo(() => {
    if (simSchedule.maxT <= 0) return [];
    const seen = new Set<number>();
    const out: Array<{ pct: number; routeIdx: number }> = [];
    level.spawns.forEach((sp) => {
      const t = Math.max(0, Math.min(simSchedule.maxT, sp.at));
      const key = Math.round(t * 10);
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        pct: (t / simSchedule.maxT) * 100,
        routeIdx: sp.route_index,
      });
    });
    return out;
  }, [level.spawns, simSchedule.maxT]);

  const svgW = level.cols * STUDIO_LEVEL_CELL;
  const svgH = level.rows * STUDIO_LEVEL_CELL;
  const boardW = level.cols * cellPx;
  const boardH = level.rows * cellPx;
  const activeTileMeta = TILE_META[activeTile] || TILE_META.tile_road;
  const hoverTileMeta = hoverCell
    ? TILE_META[level.tiles[hoverCell.row]?.[hoverCell.col] || "tile_road"]
    : null;
  const progressPct = simSchedule.maxT > 0 ? Math.min(100, Math.max(0, (simTime / simSchedule.maxT) * 100)) : 0;

  const haloStroke = isLight ? "#ffffff" : "#090a0d";
  const plateStartFill = isLight ? "rgba(185, 28, 42, 0.96)" : "rgba(56, 10, 15, 0.96)";
  const plateEndFill = isLight ? "rgba(7, 89, 133, 0.96)" : "rgba(7, 28, 38, 0.96)";
  const markerFill = isLight ? "#0e1116" : "#13161b";
  const markerHalo = isLight ? "rgba(255, 255, 255, 0.92)" : "#090a0d";

  return (
    <section
      data-testid="s5-stage-pane"
      className="flex-1 min-w-0 h-full flex flex-col gap-2"
      aria-label="战术关卡画布与波次推演"
    >
      {/* Main Canvas Panel */}
      <div className="flex-1 min-h-0 ak-panel flex flex-col overflow-hidden">
        {/* Compact Tactical Telemetry Header Strip */}
        <div className="h-[34px] shrink-0 px-3 flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65">
          <div className="flex items-center gap-2 min-w-0">
            <Badge tone={mode === "route" ? "cyan" : "yellow"}>
              {mode === "route" ? `绘路 R${selectedRouteIdx}` : `绘地 · ${activeTileMeta.label}`}
            </Badge>
            <span
              id="studio-level-canvas-hint"
              className="text-[11.5px] text-[var(--text-secondary)] truncate"
            >
              {mode === "route"
                ? `点击格子依次设置 R${selectedRouteIdx} 起点 / 路径点 / 终点`
                : `左键点击或拖拽绘制「${activeTileMeta.label}」（row=0 在顶部）`}
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {hoverCell && hoverTileMeta ? (
              <span className="ak-mono text-[10.5px] px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] text-[var(--text-primary)]">
                ({hoverCell.row},{hoverCell.col}) · {hoverTileMeta.shortLabel} · {hoverTileMeta.heightType === "HIGHLAND" ? "高台" : "地面"}
              </span>
            ) : (
              <div className="hidden lg:flex items-center gap-1.5 ak-mono text-[10px] text-[var(--text-muted)]">
                <span className="px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  DP {level.options.initialCost}/{level.options.maxCost}
                </span>
                <span className="px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  HP {level.options.maxLifePoint}
                </span>
                <span className="px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  限 {level.options.characterLimit}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* Centered Tactical Blueprint Stage Area */}
        <div
          ref={stageAreaRef}
          className="flex-1 min-h-0 overflow-auto ak-scroll flex items-center justify-center p-3 relative"
          style={{
            backgroundColor: "var(--canvas-bg)",
            backgroundImage:
              "linear-gradient(to right, var(--canvas-grid) 1px, transparent 1px), linear-gradient(to bottom, var(--canvas-grid) 1px, transparent 1px)",
            backgroundSize: "24px 24px",
          }}
        >
          <div className="inline-flex flex-col items-start select-none">
            {/* Column Index Ruler (C0..Cn) */}
            <div className="flex items-center pl-[22px] mb-1" style={{ width: boardW + 22 }}>
              {Array.from({ length: level.cols }, (_, c) => (
                <div
                  key={c}
                  className="ak-mono text-[9px] text-center text-[var(--text-dim)] leading-none"
                  style={{ width: cellPx }}
                >
                  C{c}
                </div>
              ))}
            </div>

            <div className="flex items-stretch">
              {/* Row Index Ruler (R0..Rn) */}
              <div className="flex flex-col justify-start w-[22px] pr-1.5" style={{ height: boardH }}>
                {Array.from({ length: level.rows }, (_, r) => (
                  <div
                    key={r}
                    className="ak-mono text-[9px] flex items-center justify-end text-[var(--text-dim)] leading-none"
                    style={{ height: cellPx }}
                  >
                    R{r}
                  </div>
                ))}
              </div>

              {/* Tactical Grid + SVG Overlay Container */}
              <div
                id="studio-level-stage-wrap"
                data-testid="s5-stage-board"
                className="relative ak-reticle border border-[var(--border-strong)] shadow-lg"
                style={{
                  width: boardW,
                  height: boardH,
                  backgroundColor: isLight ? "#c6cedb" : "#07090d",
                }}
                onPointerLeave={() => setHoverCell(null)}
              >
                {/* Tile Grid */}
                <div
                  id="studio-level-grid"
                  className="grid w-full h-full"
                  style={{
                    gridTemplateColumns: `repeat(${level.cols}, ${cellPx}px)`,
                    gridTemplateRows: `repeat(${level.rows}, ${cellPx}px)`,
                  }}
                >
                  {level.tiles.map((rowArr, r) =>
                    rowArr.map((tileKey, c) => {
                      const meta = TILE_META[tileKey] || TILE_META.tile_road;
                      const isHover = hoverCell?.row === r && hoverCell?.col === c;
                      const glyphSize = Math.max(11, Math.round(cellPx * 0.25));
                      return (
                        <div
                          key={`${r}-${c}`}
                          data-row={r}
                          data-col={c}
                          data-tile={tileKey}
                          title={`(${r}, ${c}) ${meta.label} [${tileKey}]`}
                          onPointerDown={(ev) => {
                            if (ev.button !== 0) return;
                            ev.preventDefault();
                            paintingRef.current = mode === "paint";
                            onCellAction(r, c, false);
                          }}
                          onPointerEnter={() => {
                            setHoverCell({ row: r, col: c });
                            if (paintingRef.current && mode === "paint") {
                              onCellAction(r, c, true);
                            }
                          }}
                          className={`relative flex items-center justify-center overflow-hidden ${
                            mode === "paint" ? "cursor-crosshair" : "cursor-pointer"
                          }`}
                          style={{
                            ...tileSurfaceStyle(tileKey, isLight),
                            outline: isHover
                              ? `2px solid ${mode === "route" ? "var(--accent-cyan)" : "var(--accent-yellow)"}`
                              : undefined,
                            outlineOffset: isHover ? "-2px" : undefined,
                            zIndex: isHover ? 2 : 1,
                          }}
                        >
                          {meta.glyph && (
                            <span
                              className="pointer-events-none font-bold leading-none select-none"
                              style={{ fontSize: `${glyphSize}px` }}
                            >
                              {meta.glyph}
                            </span>
                          )}
                          {cellPx >= 40 && (
                            <span
                              className="ak-mono pointer-events-none absolute left-[3px] bottom-[2px] leading-none"
                              style={{
                                fontSize: "8px",
                                color: isLight
                                  ? tileKey === "tile_hole"
                                    ? "rgba(226, 232, 240, 0.42)"
                                    : "rgba(15, 23, 42, 0.34)"
                                  : "rgba(241, 243, 245, 0.3)",
                              }}
                            >
                              {r},{c}
                            </span>
                          )}
                        </div>
                      );
                    }),
                  )}
                </div>

                {/* Crisp Tactical Route & Wave Simulation SVG Overlay */}
                <svg
                  id="studio-level-route-svg"
                  data-testid="s5-route-svg"
                  viewBox={`0 0 ${svgW} ${svgH}`}
                  className="absolute inset-0 w-full h-full pointer-events-none block z-10"
                >
                  {orderedRoutes.map(({ rt, rIdx }) => {
                    const color = routeColorFor(rIdx, isLight);
                    const isSelected = rIdx === selectedRouteIdx;
                    const pts = getRoutePoints(rt);
                    if (!pts.length) return null;
                    const coords = pts.map((p) => ({
                      x: (p.col + 0.5) * STUDIO_LEVEL_CELL,
                      y: (p.row + 0.5) * STUDIO_LEVEL_CELL,
                    }));
                    const strokeW = isSelected ? 4.1 : 2.3;
                    const opacity = isSelected ? 0.97 : 0.56;
                    const haloOpacity = isSelected ? (isLight ? 0.92 : 0.86) : isLight ? 0.62 : 0.52;
                    const dashArray = rt.motion_mode === "FLY" ? "8 6" : undefined;
                    const polyStr = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");

                    return (
                      <g key={`route-${rIdx}`}>
                        {coords.length >= 2 && (
                          <>
                            {/* Pass 1: High-contrast halo casing */}
                            <polyline
                              points={polyStr}
                              fill="none"
                              stroke={haloStroke}
                              strokeWidth={strokeW + 3.6}
                              strokeLinecap="square"
                              strokeLinejoin="bevel"
                              strokeDasharray={dashArray}
                              opacity={haloOpacity}
                            />
                            {/* Pass 2: Luminous tactical route line */}
                            <polyline
                              points={polyStr}
                              fill="none"
                              stroke={color}
                              strokeWidth={strokeW}
                              strokeLinecap="square"
                              strokeLinejoin="bevel"
                              strokeDasharray={dashArray}
                              opacity={opacity}
                            />
                            {/* Directional midpoint chevrons */}
                            {coords.slice(0, -1).map((a, i) => {
                              const b = coords[i + 1];
                              const dx = b.x - a.x;
                              const dy = b.y - a.y;
                              const len = Math.hypot(dx, dy);
                              if (len < 10) return null;
                              const mx = (a.x + b.x) / 2;
                              const my = (a.y + b.y) / 2;
                              const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
                              return (
                                <polygon
                                  key={`chev-${rIdx}-${i}`}
                                  points="-6,-4.5 7,0 -6,4.5 -3,0"
                                  fill={color}
                                  stroke={haloStroke}
                                  strokeWidth={1.25}
                                  strokeLinejoin="miter"
                                  opacity={opacity}
                                  transform={`translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${ang.toFixed(1)})`}
                                />
                              );
                            })}
                          </>
                        )}

                        {/* Route Endpoints & Checkpoints */}
                        {pts.map((p, idx) => {
                          const c = coords[idx];
                          if (p.kind === "start") {
                            const off = endpointOffsetFor(p.row, p.col, `${rIdx}:${idx}`);
                            return (
                              <g
                                key={`pt-${rIdx}-${idx}`}
                                transform={`translate(${(c.x + off.dx).toFixed(1)},${(c.y + off.dy).toFixed(1)})`}
                                opacity={opacity}
                              >
                                <polygon points={CHAMFER_CASING} fill={haloStroke} fillOpacity={0.9} />
                                <polygon
                                  points={CHAMFER_PLATE}
                                  fill={plateStartFill}
                                  stroke={color}
                                  strokeWidth={2.2}
                                />
                                <text
                                  x="0"
                                  y="3.4"
                                  textAnchor="middle"
                                  fontSize="9"
                                  fontWeight="700"
                                  fill="#f8fafc"
                                  fontFamily="Consolas, monospace"
                                >
                                  S{rIdx}
                                </text>
                              </g>
                            );
                          }
                          if (p.kind === "end") {
                            const off = endpointOffsetFor(p.row, p.col, `${rIdx}:${idx}`);
                            return (
                              <g
                                key={`pt-${rIdx}-${idx}`}
                                transform={`translate(${(c.x + off.dx).toFixed(1)},${(c.y + off.dy).toFixed(1)})`}
                                opacity={opacity}
                              >
                                <polygon points={CHAMFER_CASING} fill={haloStroke} fillOpacity={0.9} />
                                <polygon
                                  points={CHAMFER_PLATE}
                                  fill={plateEndFill}
                                  stroke={color}
                                  strokeWidth={2.2}
                                />
                                <text
                                  x="0"
                                  y="3.4"
                                  textAnchor="middle"
                                  fontSize="9"
                                  fontWeight="700"
                                  fill="#f8fafc"
                                  fontFamily="Consolas, monospace"
                                >
                                  E{rIdx}
                                </text>
                              </g>
                            );
                          }
                          if (p.kind === "wait") {
                            return (
                              <g
                                key={`pt-${rIdx}-${idx}`}
                                transform={`translate(${c.x.toFixed(1)},${c.y.toFixed(1)})`}
                                opacity={opacity}
                              >
                                <polygon
                                  points="0,-13.5 13.5,0 0,13.5 -13.5,0"
                                  fill={haloStroke}
                                  fillOpacity={0.88}
                                  stroke={color}
                                  strokeWidth={1.5}
                                />
                                <polygon
                                  points="0,-10.5 10.5,0 0,10.5 -10.5,0"
                                  fill="#ffe600"
                                  stroke="#090a0d"
                                  strokeWidth={1.2}
                                />
                                <text
                                  x="0"
                                  y="3"
                                  textAnchor="middle"
                                  fontSize="8"
                                  fontWeight="700"
                                  fill="#090a0d"
                                  fontFamily="Consolas, monospace"
                                >
                                  W{p.cpIdx + 1}
                                </text>
                              </g>
                            );
                          }
                          return (
                            <g
                              key={`pt-${rIdx}-${idx}`}
                              transform={`translate(${c.x.toFixed(1)},${c.y.toFixed(1)})`}
                              opacity={opacity}
                            >
                              <polygon
                                points="0,-11.5 11.5,0 0,11.5 -11.5,0"
                                fill={haloStroke}
                                fillOpacity={0.88}
                              />
                              <polygon
                                points="0,-9.5 9.5,0 0,9.5 -9.5,0"
                                fill="#0e1116"
                                stroke={color}
                                strokeWidth={2}
                              />
                              <text
                                x="0"
                                y="3"
                                textAnchor="middle"
                                fontSize="8.5"
                                fontWeight="700"
                                fill="#f8fafc"
                                fontFamily="Consolas, monospace"
                              >
                                {p.cpIdx + 1}
                              </text>
                            </g>
                          );
                        })}
                      </g>
                    );
                  })}

                  {/* 2D Wave Simulation Active Enemy Markers Layer */}
                  <g id="studio-level-sim-layer" data-testid="s5-sim-layer">
                    {simFrame.markers.map((m) => (
                      <g
                        key={m.key}
                        transform={`translate(${m.x.toFixed(1)},${m.y.toFixed(1)})`}
                      >
                        <circle r={m.radius + 2.4} fill={markerHalo} opacity={0.92} />
                        <circle
                          r={m.radius}
                          fill={markerFill}
                          stroke={m.waiting ? "#ffe600" : m.color}
                          strokeWidth={m.isHeavy ? 2.8 : 2.3}
                        />
                        {m.isHeavy && (
                          <circle
                            r={m.radius - 3.2}
                            fill="none"
                            stroke="#ffe600"
                            strokeOpacity={0.7}
                            strokeWidth={0.9}
                          />
                        )}
                        <text
                          y="2.7"
                          textAnchor="middle"
                          fontSize={m.fontSize}
                          fontWeight="700"
                          fill="#f8fafc"
                          fontFamily="Consolas, monospace"
                        >
                          {m.shortLabel}
                        </text>
                      </g>
                    ))}
                  </g>
                </svg>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Embedded Media-Player Timeline Bar */}
      <div
        data-testid="s5-timeline-bar"
        className={`h-[48px] shrink-0 ak-panel px-3 flex items-center gap-2.5 border-l-2 ${
          simPlaying ? "border-l-[var(--accent-yellow)]" : "border-l-[var(--accent-cyan)]"
        }`}
      >
        <Button
          id="btn-studio-level-play"
          data-testid="s5-sim-play"
          variant={simPlaying ? "cyan" : "primary"}
          size="sm"
          chamfer
          onClick={onTogglePlay}
          className="min-w-[82px]"
        >
          {simPlaying ? <Pause size={12} /> : <Play size={12} />}
          <span>{simPlaying ? "暂停" : "推演"}</span>
        </Button>

        <Button
          id="btn-studio-level-reset"
          data-testid="s5-sim-reset"
          variant="secondary"
          size="sm"
          onClick={onResetSim}
          title="重置时间轴至 0.0s"
        >
          <RotateCcw size={12} />
        </Button>

        <Select
          id="studio-level-sim-speed"
          data-testid="s5-sim-speed"
          aria-label="推演倍速"
          mono
          compact
          value={String(simSpeed)}
          onChange={(e) => onSpeedChange(Number(e.target.value) || 1)}
          style={{ width: 76, paddingLeft: 8, paddingRight: 22 }}
          className="shrink-0"
        >
          <option value="0.5">0.5×</option>
          <option value="1">1×</option>
          <option value="2">2×</option>
          <option value="4">4×</option>
        </Select>

        {/* Illuminated Scrubber with Spawn Wave Pips */}
        <div className="flex-1 min-w-[120px] h-full flex items-center relative">
          <input
            ref={scrubberRef}
            id="studio-level-scrubber"
            data-testid="s5-sim-scrubber"
            type="range"
            min={0}
            max={simSchedule.maxT}
            step={0.1}
            value={Number(simTime.toFixed(1))}
            aria-label="波次模拟时间轴"
            onChange={(e) => onScrub(Number(e.target.value))}
            className="ak-slider relative z-10"
            style={{
              background: `linear-gradient(to right, var(--accent-cyan) 0%, var(--accent-cyan) ${progressPct}%, var(--border-default) ${progressPct}%, var(--border-default) 100%)`,
            }}
          />
          {spawnTicks.length > 0 && (
            <div className="absolute left-0 right-0 bottom-[6px] h-[4px] pointer-events-none">
              {spawnTicks.map((tk, i) => (
                <span
                  key={i}
                  className="absolute top-0 w-[2px] h-[4px]"
                  style={{
                    left: `${tk.pct}%`,
                    backgroundColor: routeColorFor(tk.routeIdx, isLight),
                    opacity: 0.78,
                  }}
                />
              ))}
            </div>
          )}
        </div>

        {/* Live Time Readout */}
        <span
          id="studio-level-time-label"
          data-testid="s5-sim-time"
          className="ak-mono text-[11.5px] font-semibold text-[var(--text-primary)] whitespace-nowrap shrink-0 px-2 py-1 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]"
        >
          {simTime.toFixed(1)}s / {simSchedule.maxT.toFixed(1)}s
        </span>

        {/* Active / Finished Telemetry Pill */}
        <Badge
          tone={simFrame.active > 0 ? "cyan" : "neutral"}
          className="h-[26px] px-2 text-[11px] shrink-0"
        >
          <span id="studio-level-active-enemies" data-testid="s5-sim-telemetry">
            场上 {simFrame.active} · 完成 {simFrame.finished}
            {simSchedule.capped ? " · 限40/波" : ""}
          </span>
        </Badge>
      </div>
    </section>
  );
};
