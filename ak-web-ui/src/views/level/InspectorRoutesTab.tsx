/* ArknightsCS Web GM — S5 Right Inspector Tab 1: Routes & Waypoints */

import React from "react";
import { ArrowDown, ArrowUp, Plus, Trash2, X } from "lucide-react";
import { Badge, Button, Input, Select } from "../../components";
import { safeNum } from "../../api/client";
import { getRoutePoints, routeColorFor } from "./levelModel";
import type { AkLevel, AkRoute, EnemyCatalogItem, MotionMode } from "./types";

export interface InspectorRoutesTabProps {
  level: AkLevel;
  selectedRouteIdx: number;
  isLight: boolean;
  enemyCache: Record<string, EnemyCatalogItem>;
  onSelectRoute: (idx: number) => void;
  onAddRoute: () => void;
  onDeleteRoute: () => void;
  onClearWaypoints: () => void;
  onUpdateRoute: (idx: number, updater: (rt: AkRoute) => AkRoute) => void;
  onJumpToWaves: () => void;
}

export const InspectorRoutesTab: React.FC<InspectorRoutesTabProps> = ({
  level,
  selectedRouteIdx,
  isLight,
  enemyCache,
  onSelectRoute,
  onAddRoute,
  onDeleteRoute,
  onClearWaypoints,
  onUpdateRoute,
  onJumpToWaves,
}) => {
  const safeIdx = Math.max(0, Math.min(level.routes.length - 1, selectedRouteIdx));
  const currentRoute = level.routes[safeIdx] || null;
  const routePoints = getRoutePoints(currentRoute);
  const assignedSpawns = level.spawns.filter((sp) => sp.route_index === safeIdx);

  const moveCheckpoint = (cpIdx: number, delta: -1 | 1) => {
    onUpdateRoute(safeIdx, (rt) => {
      const target = cpIdx + delta;
      if (target < 0 || target >= rt.checkpoints.length) return rt;
      const next = rt.checkpoints.slice();
      const tmp = next[target];
      next[target] = next[cpIdx];
      next[cpIdx] = tmp;
      return { ...rt, checkpoints: next };
    });
  };

  const deleteCheckpoint = (cpIdx: number) => {
    onUpdateRoute(safeIdx, (rt) => ({
      ...rt,
      checkpoints: rt.checkpoints.filter((_, i) => i !== cpIdx),
    }));
  };

  const toggleWait = (cpIdx: number, wait: boolean) => {
    onUpdateRoute(safeIdx, (rt) => ({
      ...rt,
      checkpoints: rt.checkpoints.map((cp, i) =>
        i === cpIdx
          ? {
              ...cp,
              type: wait ? "WAIT_FOR_SECONDS" : "MOVE",
              time: wait ? (cp.time > 0 ? cp.time : 2.5) : 0,
            }
          : cp,
      ),
    }));
  };

  const setWaitTime = (cpIdx: number, raw: string) => {
    const t = Math.max(0.1, safeNum(raw, 2));
    onUpdateRoute(safeIdx, (rt) => ({
      ...rt,
      checkpoints: rt.checkpoints.map((cp, i) => (i === cpIdx ? { ...cp, time: t } : cp)),
    }));
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      {/* Route List Section */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--text-muted)]">
            路线列表 ({level.routes.length})
          </span>
          <Button
            id="btn-studio-route-add"
            data-testid="s5-route-add"
            variant="cyan"
            size="xs"
            onClick={onAddRoute}
          >
            <Plus size={11} />
            <span>新增路线</span>
          </Button>
        </div>

        <div id="studio-route-list" className="flex flex-col gap-1 max-h-[132px] overflow-y-auto ak-scroll">
          {level.routes.map((rt, idx) => {
            const color = routeColorFor(idx, isLight);
            const active = idx === safeIdx;
            const ptsCount = getRoutePoints(rt).length;
            const spCount = level.spawns.filter((s) => s.route_index === idx).length;
            return (
              <button
                key={idx}
                type="button"
                data-route-idx={idx}
                data-testid={`s5-route-item-${idx}`}
                onClick={() => onSelectRoute(idx)}
                className={`relative w-full flex items-center justify-between px-2.5 py-1.5 rounded-[2px] border text-left transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)]"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-default)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-[1px] shrink-0"
                    style={{ backgroundColor: color }}
                  />
                  <strong className="ak-mono text-[12px]">R{idx}</strong>
                  <span className="ak-mono text-[10px] px-1 py-0.2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[1px] text-[var(--text-secondary)] endfield:text-[var(--text-secondary)]">
                    {rt.motion_mode}
                  </span>
                </span>
                <span className="ak-mono text-[10.5px] opacity-80 shrink-0">
                  {ptsCount} 点 · {spCount} 波
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Route Control Strip */}
      {currentRoute && (
        <div className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span
                className="w-2 h-4 rounded-[1px]"
                style={{ backgroundColor: routeColorFor(safeIdx, isLight) }}
              />
              <span id="studio-route-cur-badge" className="ak-mono text-[12px] font-bold text-[var(--text-primary)]">
                R{safeIdx}
              </span>
              <span className="text-[11px] text-[var(--text-muted)]">行动模式</span>
            </div>
            <Select
              id="studio-route-motion"
              mono
              compact
              value={currentRoute.motion_mode}
              onChange={(e) =>
                onUpdateRoute(safeIdx, (rt) => ({
                  ...rt,
                  motion_mode: (e.target.value === "FLY" ? "FLY" : "WALK") as MotionMode,
                }))
              }
              className="!w-[126px]"
            >
              <option value="WALK">WALK (地面)</option>
              <option value="FLY">FLY (飞行)</option>
            </Select>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="secondary"
              onClick={onClearWaypoints}
              className="flex-1"
            >
              清空节点
            </Button>
            <Button
              size="xs"
              variant="danger"
              disabled={level.routes.length <= 1}
              onClick={onDeleteRoute}
              title={level.routes.length <= 1 ? "至少保留 1 条路线" : `删除路线 R${safeIdx}`}
              className="flex-1"
            >
              <Trash2 size={11} />
              <span>删除路线</span>
            </Button>
          </div>
        </div>
      )}

      {/* Waypoints Editor */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--text-muted)]">
            路径节点 ({routePoints.length})
          </span>
          <span className="text-[10.5px] text-[var(--text-dim)]">切「绘路」点格追加</span>
        </div>

        <div id="studio-route-waypoints" className="flex flex-col gap-1.5">
          {!currentRoute || !routePoints.length ? (
            <div className="p-3 text-center text-[11.5px] text-[var(--text-muted)] bg-[var(--bg-inset)] border border-dashed border-[var(--border-default)] rounded-[2px]">
              请切换至「绘路」模式，点击画布格子设置起点与终点
            </div>
          ) : (
            routePoints.map((p, idx) => {
              if (p.kind === "start") {
                return (
                  <div
                    key={`start-${idx}`}
                    className="px-2.5 py-2 bg-[var(--bg-elevated)] border border-[var(--border-default)] border-l-2 border-l-[var(--accent-crimson)] rounded-[2px] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="crimson">S{safeIdx}</Badge>
                      <span className="ak-mono text-[11.5px] text-[var(--text-primary)]">
                        起点 ({p.row}, {p.col})
                      </span>
                    </div>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => onUpdateRoute(safeIdx, (rt) => ({ ...rt, start: null }))}
                    >
                      清除
                    </Button>
                  </div>
                );
              }
              if (p.kind === "end") {
                return (
                  <div
                    key={`end-${idx}`}
                    className="px-2.5 py-2 bg-[var(--bg-elevated)] border border-[var(--border-default)] border-l-2 border-l-[var(--accent-cyan)] rounded-[2px] flex items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone="cyan">E{safeIdx}</Badge>
                      <span className="ak-mono text-[11.5px] text-[var(--text-primary)]">
                        终点 ({p.row}, {p.col})
                      </span>
                    </div>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => onUpdateRoute(safeIdx, (rt) => ({ ...rt, end: null }))}
                    >
                      清除
                    </Button>
                  </div>
                );
              }

              const isWait = p.kind === "wait";
              const cp = currentRoute.checkpoints[p.cpIdx];
              return (
                <div
                  key={`cp-${p.cpIdx}`}
                  className={`px-2.5 py-2 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-1.5 ${
                    isWait ? "border-l-2 border-l-[var(--accent-yellow)]" : "border-l-2 border-l-[var(--border-strong)]"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Badge tone={isWait ? "yellow" : "neutral"}>
                        {isWait ? `W${p.cpIdx + 1}` : `#${p.cpIdx + 1}`}
                      </Badge>
                      <span className="ak-mono text-[11.5px] text-[var(--text-primary)]">
                        ({p.row}, {p.col})
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={p.cpIdx <= 0}
                        onClick={() => moveCheckpoint(p.cpIdx, -1)}
                        title="上移"
                        className="p-1 rounded-[2px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp size={11} />
                      </button>
                      <button
                        type="button"
                        disabled={p.cpIdx >= currentRoute.checkpoints.length - 1}
                        onClick={() => moveCheckpoint(p.cpIdx, 1)}
                        title="下移"
                        className="p-1 rounded-[2px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown size={11} />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteCheckpoint(p.cpIdx)}
                        title="删除节点"
                        className="p-1 rounded-[2px] text-[var(--text-muted)] hover:text-[var(--accent-crimson)] hover:bg-[var(--accent-crimson-soft)] cursor-pointer"
                      >
                        <X size={11} />
                      </button>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-0.5">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={isWait}
                        onChange={(e) => toggleWait(p.cpIdx, e.target.checked)}
                        className="accent-[var(--accent-yellow)]"
                      />
                      <span className="ak-mono text-[10.5px]">WAIT_FOR_SECONDS</span>
                    </label>
                    {isWait ? (
                      <div className="flex items-center gap-1">
                        <Input
                          type="number"
                          min={0.1}
                          step={0.5}
                          mono
                          compact
                          value={cp?.time ?? p.waitSec}
                          onChange={(e) => setWaitTime(p.cpIdx, e.target.value)}
                          className="!w-[64px] !h-[24px] text-right"
                        />
                        <span className="ak-mono text-[10.5px] text-[var(--text-muted)]">s</span>
                      </div>
                    ) : (
                      <span className="ak-mono text-[10px] text-[var(--text-dim)]">MOVE</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Associated Spawns Summary for Selected Route */}
      <div className="pt-2.5 border-t border-[var(--border-subtle)] flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--text-muted)]">
            R{safeIdx} 出怪关联 ({assignedSpawns.length})
          </span>
          <button
            type="button"
            onClick={onJumpToWaves}
            className="text-[11px] text-[var(--accent-cyan)] hover:underline cursor-pointer"
          >
            编辑波次 →
          </button>
        </div>
        {assignedSpawns.length === 0 ? (
          <div className="px-2.5 py-2 text-[11px] text-[var(--text-dim)] bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
            当前路线尚未绑定出怪波次
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {assignedSpawns.map((sp, i) => {
              const meta = enemyCache[sp.enemy_id];
              const isBoss =
                String(meta?.level_type ?? meta?.levelType ?? "").toUpperCase() === "BOSS" ||
                /^enemy_15\d\d_/i.test(sp.enemy_id);
              return (
                <button
                  key={`${sp.id}-${i}`}
                  type="button"
                  onClick={onJumpToWaves}
                  className="w-full px-2 py-1.5 bg-[var(--bg-inset)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-between gap-2 text-left transition-colors cursor-pointer"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <Badge tone={isBoss ? "crimson" : "neutral"}>W{sp.wave + 1}</Badge>
                    <span className="ak-mono text-[10.5px] text-[var(--accent-cyan)] shrink-0">
                      {sp.at.toFixed(1)}s
                    </span>
                    <span className="ak-mono text-[11px] text-[var(--text-primary)] truncate">
                      {meta?.name || sp.enemy_id}
                    </span>
                  </div>
                  <span className="ak-mono text-[10.5px] text-[var(--text-muted)] shrink-0">
                    ×{sp.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
