/* ArknightsCS Web GM — S5 Left Slim Vertical Tactical Tool Dock (116px) */

import React, { useEffect, useRef, useState } from "react";
import { Grid3X3, Paintbrush, Waypoints } from "lucide-react";
import { Button, Input } from "../../components";
import { TILE_META, TILE_ORDER, clampInt, tileSurfaceStyle } from "./levelModel";
import type { EditorMode, TileKey } from "./types";

export interface ToolDockProps {
  mode: EditorMode;
  onModeChange: (mode: EditorMode) => void;
  activeTile: TileKey;
  onSelectTile: (tile: TileKey) => void;
  rows: number;
  cols: number;
  onResizeGrid: (rows: number, cols: number) => void;
  isLight: boolean;
}

const GRID_PRESETS: Array<{ label: string; r: number; c: number }> = [
  { label: "6×9", r: 6, c: 9 },
  { label: "7×10", r: 7, c: 10 },
  { label: "8×12", r: 8, c: 12 },
];

export const ToolDock: React.FC<ToolDockProps> = ({
  mode,
  onModeChange,
  activeTile,
  onSelectTile,
  rows,
  cols,
  onResizeGrid,
  isLight,
}) => {
  const [resizeOpen, setResizeOpen] = useState(false);
  const [draftRows, setDraftRows] = useState(String(rows));
  const [draftCols, setDraftCols] = useState(String(cols));
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraftRows(String(rows));
    setDraftCols(String(cols));
  }, [rows, cols]);

  useEffect(() => {
    if (!resizeOpen) return;
    const onDocDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) {
        setResizeOpen(false);
      }
    };
    window.addEventListener("mousedown", onDocDown);
    return () => window.removeEventListener("mousedown", onDocDown);
  }, [resizeOpen]);

  const applyResize = () => {
    const r = clampInt(draftRows, 3, 16, rows);
    const c = clampInt(draftCols, 4, 20, cols);
    onResizeGrid(r, c);
    setResizeOpen(false);
  };

  return (
    <aside
      data-testid="s5-tool-dock"
      className="w-[116px] shrink-0 h-full ak-panel flex flex-col overflow-visible select-none"
      aria-label="地形画笔与绘路工具栏"
    >
      {/* Mode Switch Header */}
      <div className="p-2 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65 flex flex-col gap-1.5 shrink-0">
        <div className="ak-mono text-[9.5px] tracking-[0.14em] uppercase text-[var(--text-dim)] flex items-center justify-between">
          <span>TOOL</span>
          <span>MODE</span>
        </div>
        <div className="grid grid-cols-1 gap-1">
          <button
            type="button"
            id="btn-studio-level-mode-paint"
            data-testid="s5-mode-paint"
            onClick={() => onModeChange("paint")}
            title="绘地模式 (快捷键 P)：点击或拖拽格子绘制地形"
            className={`relative flex items-center justify-between h-[30px] px-2 rounded-[2px] text-[11.5px] border transition-colors cursor-pointer ${
              mode === "paint"
                ? "bg-[var(--cta-bg)] text-[var(--cta-text)] border-transparent font-bold"
                : "bg-[var(--bg-panel)] text-[var(--text-secondary)] border-[var(--border-default)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Paintbrush size={12} />
              <span>绘地</span>
            </span>
            <span className="ak-mono text-[9.5px] opacity-70">P</span>
          </button>
          <button
            type="button"
            id="btn-studio-level-mode-route"
            data-testid="s5-mode-route"
            onClick={() => onModeChange("route")}
            title="绘路模式 (快捷键 R)：点击格子设置路线起点、路径点与终点"
            className={`relative flex items-center justify-between h-[30px] px-2 rounded-[2px] text-[11.5px] border transition-colors cursor-pointer ${
              mode === "route"
                ? "bg-[var(--accent-cyan)] text-[#090a0d] border-transparent font-bold endfield:bg-[#0e1116] endfield:text-[#ffe600]"
                : "bg-[var(--bg-panel)] text-[var(--text-secondary)] border-[var(--border-default)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
            }`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Waypoints size={12} />
              <span>绘路</span>
            </span>
            <span className="ak-mono text-[9.5px] opacity-70">R</span>
          </button>
        </div>
      </div>

      {/* 9 Tactical Tile Brushes */}
      <div
        id="studio-level-tile-palette"
        className="flex-1 min-h-0 overflow-y-auto ak-scroll p-1.5 flex flex-col gap-1"
      >
        <div className="ak-mono text-[9px] tracking-[0.14em] uppercase text-[var(--text-dim)] px-1 pt-0.5 pb-0.5 flex items-center justify-between">
          <span>TERRAIN</span>
          <span>1–9</span>
        </div>
        {TILE_ORDER.map((key) => {
          const meta = TILE_META[key];
          const active = activeTile === key;
          const swatchStyle = tileSurfaceStyle(key, isLight);
          return (
            <button
              key={key}
              type="button"
              data-tile-key={key}
              data-testid={`s5-tile-${key}`}
              onClick={() => {
                onSelectTile(key);
                if (mode !== "paint") onModeChange("paint");
              }}
              title={`${meta.label} [${key}] (${meta.heightType} / ${meta.buildableType}) · 快捷键 ${meta.hotkey}`}
              className={`group relative w-full flex items-center gap-1.5 px-1.5 py-1.5 rounded-[2px] border text-left transition-colors cursor-pointer ${
                active && mode === "paint"
                  ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)] font-semibold"
                  : active
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)] border-[var(--border-strong)]"
                    : "bg-transparent text-[var(--text-secondary)] border-transparent hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              {active && mode === "paint" && (
                <span className="absolute left-0 top-0.5 bottom-0.5 w-[2.5px] bg-[var(--active-bar)]" />
              )}
              <span
                className="w-[22px] h-[22px] shrink-0 rounded-[1px] flex items-center justify-center text-[10px] font-bold leading-none select-none"
                style={swatchStyle}
              >
                {meta.glyph}
              </span>
              <span className="text-[11.5px] truncate flex-1 leading-tight">{meta.shortLabel}</span>
              <span
                className={`ak-mono text-[9px] shrink-0 ${
                  active && mode === "paint"
                    ? "text-[var(--active-sub)]"
                    : "text-[var(--text-dim)] opacity-60"
                }`}
              >
                {meta.hotkey}
              </span>
            </button>
          );
        })}
      </div>

      {/* Bottom Grid Resize Trigger + Quick Popover */}
      <div
        ref={popRef}
        className="relative p-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/55 shrink-0"
      >
        <button
          type="button"
          data-testid="s5-grid-resize-btn"
          onClick={() => setResizeOpen((v) => !v)}
          title="调整网格尺寸（3–16 行 × 4–20 列）"
          className={`w-full flex flex-col items-center justify-center gap-0.5 py-1.5 px-1.5 rounded-[2px] border transition-colors cursor-pointer ${
            resizeOpen
              ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)]"
              : "bg-[var(--bg-panel)] text-[var(--text-secondary)] border-[var(--border-default)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
          }`}
        >
          <span className="inline-flex items-center gap-1 ak-mono text-[11px] font-bold">
            <Grid3X3 size={11} className="text-[var(--accent-cyan)]" />
            {rows} × {cols}
          </span>
          <span className="text-[10px] text-[var(--text-muted)] leading-none">尺寸调整</span>
        </button>

        {resizeOpen && (
          <div
            data-testid="s5-grid-resize-popover"
            className="absolute left-[122px] bottom-0 z-40 w-[212px] ak-panel ak-reticle p-3 shadow-xl flex flex-col gap-2.5"
          >
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-1.5">
              <span className="text-[11.5px] font-semibold text-[var(--text-primary)]">
                网格尺寸
              </span>
              <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">3–16 × 4–20</span>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[10.5px] text-[var(--text-muted)]">行数 (Rows)</span>
                <Input
                  id="studio-level-rows"
                  type="number"
                  min={3}
                  max={16}
                  mono
                  compact
                  value={draftRows}
                  onChange={(e) => setDraftRows(e.target.value)}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10.5px] text-[var(--text-muted)]">列数 (Cols)</span>
                <Input
                  id="studio-level-cols"
                  type="number"
                  min={4}
                  max={20}
                  mono
                  compact
                  value={draftCols}
                  onChange={(e) => setDraftCols(e.target.value)}
                />
              </label>
            </div>
            <div className="flex items-center gap-1">
              {GRID_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setDraftRows(String(p.r));
                    setDraftCols(String(p.c));
                    onResizeGrid(p.r, p.c);
                    setResizeOpen(false);
                  }}
                  className="flex-1 ak-mono text-[10px] py-1 bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)] border border-[var(--border-default)] rounded-[2px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <Button size="xs" variant="ghost" onClick={() => setResizeOpen(false)}>
                取消
              </Button>
              <Button size="xs" variant="primary" onClick={applyResize}>
                应用尺寸
              </Button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
