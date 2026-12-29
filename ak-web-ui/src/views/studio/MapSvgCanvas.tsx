import React, { useMemo, useRef, useState } from "react";
import type { ThemeMode } from "../../types/api";
import {
  STUDIO_GRID_COLS,
  STUDIO_GRID_ROWS,
  STUDIO_PAD_X,
  STUDIO_PAD_Y,
  STUDIO_STEP_X,
  STUDIO_STEP_Y,
  gridToPx,
  hasCustomRewards,
  nodeEdgeRadii,
  nodeMeta,
  pxToGrid,
  stageTail,
  type StudioMapNode,
} from "./mapTypes";

const STD_OCT = "-10,-21 10,-21 21,-10 21,10 10,21 -10,21 -21,10 -21,-10";
const STD_OCT_INNER = "-8.2,-17.2 8.2,-17.2 17.2,-8.2 17.2,8.2 8.2,17.2 -8.2,17.2 -17.2,8.2 -17.2,-8.2";
const ELITE_DIAMOND = "0,-24 24,0 0,24 -24,0";
const ELITE_DIAMOND_INNER = "0,-18 18,0 0,18 -18,0";
const BOSS_OUTER_OCT = "-12,-27 12,-27 27,-12 27,12 12,27 -12,27 -27,12 -27,-12";
const BOSS_BODY_OCT = "-10.5,-22 10.5,-22 22,-10.5 22,10.5 10.5,22 -10.5,22 -22,10.5 -22,-10.5";
const BOSS_INNER_OCT = "-8.4,-17.5 8.4,-17.5 17.5,-8.4 17.5,8.4 8.4,17.5 -8.4,17.5 -17.5,8.4 -17.5,-8.4";
const LINK_OCT_STD = "-13,-28 13,-28 28,-13 28,13 13,28 -13,28 -28,13 -28,-13";
const LINK_OCT_BOSS = "-15,-32 15,-32 32,-15 32,15 15,32 -15,32 -32,15 -32,-15";

export interface MapSvgCanvasProps {
  nodes: StudioMapNode[];
  selectedNodeId: string;
  linkMode: boolean;
  linkSourceId: string;
  theme: ThemeMode;
  onSelectNode: (nodeId: string) => void;
  onLinkClick: (nodeId: string) => void;
  onMoveNode?: (nodeId: string, targetX: number, targetY: number) => void;
  cursorNodeId?: string;
  readOnlyDrag?: boolean;
  emptyText?: string;
}

interface DragState {
  nodeId: string;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
  curX: number;
  curY: number;
  moved: boolean;
  pointerId: number;
}

export const MapSvgCanvas: React.FC<MapSvgCanvasProps> = ({
  nodes,
  selectedNodeId,
  linkMode,
  linkSourceId,
  theme,
  onSelectNode,
  onLinkClick,
  onMoveNode,
  cursorNodeId = "",
  readOnlyDrag = false,
  emptyText = "当前层暂无节点，点击上方「+ 添加节点」开始设计路线",
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const isLight = theme === "endfield-light";

  const { gridCols, gridRows, svgW, svgH } = useMemo(() => {
    const maxX = nodes.reduce((acc, n) => Math.max(acc, n.x), STUDIO_GRID_COLS - 1);
    const maxY = nodes.reduce((acc, n) => Math.max(acc, n.y), STUDIO_GRID_ROWS - 1);
    const cols = Math.max(STUDIO_GRID_COLS, maxX + 1);
    const rows = Math.max(STUDIO_GRID_ROWS, maxY + 1);
    const w = Math.max(880, STUDIO_PAD_X * 2 + (cols - 1) * STUDIO_STEP_X);
    const h = Math.max(420, STUDIO_PAD_Y * 2 + (rows - 1) * STUDIO_STEP_Y);
    return { gridCols: cols, gridRows: rows, svgW: w, svgH: h };
  }, [nodes]);

  const palette = useMemo(
    () =>
      isLight
        ? {
            bg: "#e5e9f0",
            border: "#bcc5d3",
            bracket: "#475569",
            gridLine: "#cbd3df",
            axisText: "#5a6473",
            crosshair: "#9aa6b8",
            edgeDefault: "#0284c7",
            edgeSelected: "#ca8a04",
            edgeSpliced: "#d97706",
            reticle: "#0284c7",
            cursorRing: "#0284c7",
            cursorBg: "#e0f2fe",
            cursorText: "#0369a1",
            linkHalo: "#d97706",
            bossOuter: "#d97706",
            nodeText: "#0e1116",
            bossText: "#fef2f2",
            plateBg: "#ffffff",
            plateText: "#0e1116",
            plateTextSel: "#0e1116",
            plateStroke: "#b6beca",
            plateStrokeSel: "#0284c7",
            plateStrokeBoss: "#b45309",
            starFill: "#0e1116",
            starStroke: "#ffe600",
            starText: "#ffe600",
            winFill: "#991b1b",
            winStroke: "#ffe600",
            winText: "#ffe600",
            rewardFill: "#fef3c7",
            rewardStroke: "#b45309",
            rewardText: "#92400e",
            storyFill: "#ede9fe",
            storyStroke: "#6d28d9",
            storyText: "#5b21b6",
            levelFill: "#e0f2fe",
            levelStroke: "#0369a1",
            levelText: "#075985",
            snapFill: "rgba(2, 132, 199, 0.14)",
            snapStroke: "#0284c7",
          }
        : {
            bg: "#08090c",
            border: "#222730",
            bracket: "#525d70",
            gridLine: "#1a1e25",
            axisText: "#6f7887",
            crosshair: "#2e3542",
            edgeDefault: "#22d3ee",
            edgeSelected: "#ffe600",
            edgeSpliced: "#f59e0b",
            reticle: "#22d3ee",
            cursorRing: "#22d3ee",
            cursorBg: "#082f49",
            cursorText: "#38bdf8",
            linkHalo: "#ffe600",
            bossOuter: "#ffd24c",
            nodeText: "#f3f5f8",
            bossText: "#fef3c7",
            plateBg: "#08090c",
            plateText: "#d5dce5",
            plateTextSel: "#f3f5f8",
            plateStroke: "#2a303b",
            plateStrokeSel: "#22d3ee",
            plateStrokeBoss: "#f5c518",
            starFill: "#2b1e06",
            starStroke: "#ffd24c",
            starText: "#ffe600",
            winFill: "#5c0d16",
            winStroke: "#ffe600",
            winText: "#ffe600",
            rewardFill: "#2b1f06",
            rewardStroke: "#fbbf24",
            rewardText: "#fde68a",
            storyFill: "#23153b",
            storyStroke: "#a78bfa",
            storyText: "#ddd6fe",
            levelFill: "#082534",
            levelStroke: "#38bdf8",
            levelText: "#7dd3fc",
            snapFill: "rgba(255, 230, 0, 0.1)",
            snapStroke: "#ffe600",
          },
    [isLight],
  );

  const clientToSvg = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const scaleX = svgW / (rect.width || svgW);
    const scaleY = svgH / (rect.height || svgH);
    return {
      x: (clientX - rect.left) * scaleX,
      y: (clientY - rect.top) * scaleY,
    };
  };

  const handleNodePointerDown = (ev: React.PointerEvent<SVGGElement>, node: StudioMapNode) => {
    if (ev.button !== 0) return;
    ev.stopPropagation();
    if (linkMode) {
      onLinkClick(node.id);
      return;
    }
    onSelectNode(node.id);
    if (readOnlyDrag || !onMoveNode) return;
    const pt = clientToSvg(ev.clientX, ev.clientY);
    const origPx = gridToPx(node.x, node.y);
    setDrag({
      nodeId: node.id,
      startX: pt.x,
      startY: pt.y,
      offsetX: origPx.cx - pt.x,
      offsetY: origPx.cy - pt.y,
      curX: origPx.cx,
      curY: origPx.cy,
      moved: false,
      pointerId: ev.pointerId,
    });
    try {
      svgRef.current?.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }
  };

  const handleSvgPointerMove = (ev: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const pt = clientToSvg(ev.clientX, ev.clientY);
    const dist = Math.hypot(pt.x - drag.startX, pt.y - drag.startY);
    const moved = drag.moved || dist > 4;
    if (!moved) return;
    const nx = Math.max(36, Math.min(svgW - 36, pt.x + drag.offsetX));
    const ny = Math.max(36, Math.min(svgH - 36, pt.y + drag.offsetY));
    setDrag((prev) => (prev ? { ...prev, moved: true, curX: nx, curY: ny } : null));
  };

  const finishDrag = (ev: React.PointerEvent<SVGSVGElement>) => {
    if (!drag) return;
    const activeDrag = drag;
    setDrag(null);
    try {
      svgRef.current?.releasePointerCapture(activeDrag.pointerId);
    } catch {
      // Ignore
    }
    if (activeDrag.moved && onMoveNode) {
      const pt = clientToSvg(ev.clientX, ev.clientY);
      const target = pxToGrid(pt.x + activeDrag.offsetX, pt.y + activeDrag.offsetY, gridCols, gridRows);
      onMoveNode(activeDrag.nodeId, target.x, target.y);
    }
  };

  const nodeMap = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const getVisualCenter = (n: StudioMapNode) => {
    if (drag && drag.moved && drag.nodeId === n.id) {
      return { cx: drag.curX, cy: drag.curY };
    }
    return gridToPx(n.x, n.y);
  };

  const dragSnapGrid = useMemo(() => {
    if (!drag || !drag.moved) return null;
    return pxToGrid(drag.curX, drag.curY, gridCols, gridRows);
  }, [drag, gridCols, gridRows]);

  const { dimEdges, spliceEdges, hiEdges } = useMemo(() => {
    const dim: Array<{ key: string; x1: number; y1: number; x2: number; y2: number; spliced: boolean }> = [];
    const spl: Array<{ key: string; x1: number; y1: number; x2: number; y2: number; spliced: boolean }> = [];
    const hi: Array<{ key: string; x1: number; y1: number; x2: number; y2: number; spliced: boolean }> = [];
    nodes.forEach((src) => {
      src.next.forEach((tid) => {
        const dst = nodeMap.get(String(tid));
        if (!dst) return;
        const a = getVisualCenter(src);
        const b = getVisualCenter(dst);
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.hypot(dx, dy) || 1;
        const { srcR } = nodeEdgeRadii(src.type);
        const { dstR } = nodeEdgeRadii(dst.type);
        const isSpliced = Boolean(src.spliced || dst.spliced);
        const seg = {
          key: `${src.id}->${dst.id}`,
          x1: a.cx + (dx / dist) * srcR,
          y1: a.cy + (dy / dist) * srcR,
          x2: b.cx - (dx / dist) * dstR,
          y2: b.cy - (dy / dist) * dstR,
          spliced: isSpliced,
        };
        if (src.id === selectedNodeId || dst.id === selectedNodeId) {
          hi.push(seg);
        } else if (isSpliced) {
          spl.push(seg);
        } else {
          dim.push(seg);
        }
      });
    });
    return { dimEdges: dim, spliceEdges: spl, hiEdges: hi };
  }, [nodes, nodeMap, selectedNodeId, drag]);

  return (
    <div
      className={`relative w-full overflow-hidden border border-[var(--border-default)] rounded-[2px] ${
        linkMode ? "ring-1 ring-[var(--accent-yellow)]" : ""
      }`}
      style={{ backgroundColor: palette.bg }}
    >
      <svg
        ref={svgRef}
        id="studio-map-svg"
        viewBox={`0 0 ${svgW} ${svgH}`}
        role="img"
        aria-label="肉鸽分层地图编辑器"
        onPointerMove={handleSvgPointerMove}
        onPointerUp={finishDrag}
        onPointerCancel={finishDrag}
        className={`block w-full h-auto select-none touch-none ${
          linkMode ? "cursor-crosshair" : drag?.moved ? "cursor-grabbing" : "cursor-default"
        }`}
      >
        <defs>
          <marker
            id="studio-arrow"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="10"
            markerHeight="10"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 L 2.5 5 z" fill={palette.edgeDefault} />
          </marker>
          <marker
            id="studio-arrow-sel"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="11"
            markerHeight="11"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 L 2.5 5 z" fill={palette.edgeSelected} />
          </marker>
          <marker
            id="studio-arrow-splice"
            viewBox="0 0 10 10"
            refX="7.5"
            refY="5"
            markerWidth="10.5"
            markerHeight="10.5"
            markerUnits="userSpaceOnUse"
            orient="auto-start-reverse"
          >
            <path d="M 0 1 L 10 5 L 0 9 L 2.5 5 z" fill={palette.edgeSpliced} />
          </marker>
        </defs>

        {/* Tactical Grid Backdrop & Corner Registration Frame */}
        <g>
          <rect
            x="8"
            y="8"
            width={svgW - 16}
            height={svgH - 16}
            fill={palette.bg}
            stroke={palette.border}
            strokeWidth="1"
          />
          <path
            d={`M 8 20 V 8 H 20 M ${svgW - 20} 8 H ${svgW - 8} V 20 M 8 ${svgH - 20} V ${svgH - 8} H 20 M ${svgW - 20} ${svgH - 8} H ${svgW - 8} V ${svgH - 20}`}
            fill="none"
            stroke={palette.bracket}
            strokeWidth="1.6"
            strokeLinecap="square"
          />

          {Array.from({ length: gridCols }, (_, x) => {
            const px = STUDIO_PAD_X + x * STUDIO_STEP_X;
            return (
              <g key={`col-${x}`}>
                <line
                  x1={px}
                  y1={28}
                  x2={px}
                  y2={svgH - 28}
                  stroke={palette.gridLine}
                  strokeWidth="1"
                  strokeDasharray="2,6"
                />
                <text
                  x={px}
                  y={21}
                  textAnchor="middle"
                  fill={palette.axisText}
                  fontSize="10"
                  fontFamily="Consolas, monospace"
                >
                  X{x}
                </text>
                <text
                  x={px}
                  y={svgH - 13}
                  textAnchor="middle"
                  fill={palette.axisText}
                  fontSize="10"
                  fontFamily="Consolas, monospace"
                  opacity="0.82"
                >
                  X{x}
                </text>
              </g>
            );
          })}

          {Array.from({ length: gridRows }, (_, y) => {
            const py = STUDIO_PAD_Y + y * STUDIO_STEP_Y;
            return (
              <g key={`row-${y}`}>
                <line
                  x1={36}
                  y1={py}
                  x2={svgW - 32}
                  y2={py}
                  stroke={palette.gridLine}
                  strokeWidth="1"
                  strokeDasharray="2,6"
                />
                <text
                  x={22}
                  y={py + 3.5}
                  textAnchor="middle"
                  fill={palette.axisText}
                  fontSize="10"
                  fontFamily="Consolas, monospace"
                >
                  Y{y}
                </text>
                <line x1={svgW - 26} y1={py} x2={svgW - 18} y2={py} stroke={palette.crosshair} strokeWidth="1" />
              </g>
            );
          })}

          {Array.from({ length: gridCols }, (_, x) =>
            Array.from({ length: gridRows }, (__, y) => {
              const { cx, cy } = gridToPx(x, y);
              return (
                <path
                  key={`cross-${x}-${y}`}
                  d={`M ${cx - 3} ${cy} H ${cx + 3} M ${cx} ${cy - 3} V ${cy + 3}`}
                  stroke={palette.crosshair}
                  strokeWidth="1"
                />
              );
            }),
          )}

          {/* Snap target indicator while dragging */}
          {dragSnapGrid && (() => {
            const { cx, cy } = gridToPx(dragSnapGrid.x, dragSnapGrid.y);
            return (
              <rect
                x={cx - 26}
                y={cy - 26}
                width={52}
                height={52}
                fill={palette.snapFill}
                stroke={palette.snapStroke}
                strokeWidth="1.4"
                strokeDasharray="4,3"
              />
            );
          })()}
        </g>

        {/* Directed Edges: Unselected first, Spliced golden-dashed next, Selected highlighted on top */}
        <g>
          {dimEdges.map((e) => (
            <line
              key={e.key}
              x1={e.x1.toFixed(1)}
              y1={e.y1.toFixed(1)}
              x2={e.x2.toFixed(1)}
              y2={e.y2.toFixed(1)}
              stroke={palette.edgeDefault}
              strokeOpacity={isLight ? 0.72 : 0.68}
              strokeWidth="1.9"
              markerEnd="url(#studio-arrow)"
            />
          ))}
          {spliceEdges.map((e) => (
            <line
              key={e.key}
              x1={e.x1.toFixed(1)}
              y1={e.y1.toFixed(1)}
              x2={e.x2.toFixed(1)}
              y2={e.y2.toFixed(1)}
              stroke={palette.edgeSpliced}
              strokeOpacity="0.95"
              strokeWidth="2.3"
              strokeDasharray="6,4"
              markerEnd="url(#studio-arrow-splice)"
            />
          ))}
          {hiEdges.map((e) => (
            <line
              key={e.key}
              x1={e.x1.toFixed(1)}
              y1={e.y1.toFixed(1)}
              x2={e.x2.toFixed(1)}
              y2={e.y2.toFixed(1)}
              stroke={palette.edgeSelected}
              strokeOpacity="0.98"
              strokeWidth="2.6"
              strokeDasharray={e.spliced ? "6,3" : undefined}
              markerEnd="url(#studio-arrow-sel)"
            />
          ))}
        </g>

        {/* Nodes */}
        <g>
          {nodes.map((n) => {
            const m = nodeMeta(n.type);
            const { cx, cy } = getVisualCenter(n);
            const isSelected = n.id === selectedNodeId;
            const isCursor = Boolean(cursorNodeId) && n.id === cursorNodeId;
            const isLinkSrc = linkMode && n.id === linkSourceId;
            const tail = stageTail(n.stage);
            const label = tail || n.id;
            const fill = isLight ? m.fillLight : m.fillDark;
            const stroke = isLight ? m.strokeLight : m.strokeDark;
            const plateY = m.isBoss ? 33 : 29;
            const plateW = Math.max(36, Math.min(70, label.length * 6 + 12));
            const plateStroke = isSelected
              ? palette.plateStrokeSel
              : m.isBoss
                ? palette.plateStrokeBoss
                : palette.plateStroke;
            const s = m.isBoss ? 30 : 26;
            const arm = 8;

            const microBadges: Array<{ key: string; text: string; fill: string; stroke: string; color: string }> = [];
            if (hasCustomRewards(n.custom_rewards)) {
              microBadges.push({
                key: "reward",
                text: "奖",
                fill: palette.rewardFill,
                stroke: palette.rewardStroke,
                color: palette.rewardText,
              });
            }
            if (n.story_pack_id) {
              microBadges.push({
                key: "story",
                text: "剧",
                fill: palette.storyFill,
                stroke: palette.storyStroke,
                color: palette.storyText,
              });
            }
            if (n.custom_level_id) {
              microBadges.push({
                key: "level",
                text: "S5",
                fill: palette.levelFill,
                stroke: palette.levelStroke,
                color: palette.levelText,
              });
            }
            const badgeX = m.isBoss ? -31 : -27;

            return (
              <g
                key={n.id}
                data-node-id={n.id}
                transform={`translate(${cx.toFixed(1)},${cy.toFixed(1)})`}
                onPointerDown={(ev) => handleNodePointerDown(ev, n)}
                className={linkMode ? "cursor-crosshair" : readOnlyDrag ? "cursor-pointer" : "cursor-grab"}
              >
                {/* Live Spliced Golden Dashed Halo */}
                {n.spliced && (
                  <polygon
                    points={m.isBoss ? LINK_OCT_BOSS : LINK_OCT_STD}
                    fill="none"
                    stroke={palette.edgeSpliced}
                    strokeWidth="1.7"
                    strokeDasharray="4,3"
                    pointerEvents="none"
                  />
                )}

                {/* Current Player Cursor Cyan Ring */}
                {isCursor && (
                  <g pointerEvents="none">
                    <circle
                      cx="0"
                      cy="0"
                      r={m.isBoss ? 35 : 30}
                      fill="none"
                      stroke={palette.cursorRing}
                      strokeWidth="2.4"
                      strokeDasharray="8,3"
                    />
                    <rect
                      x="-18"
                      y={m.isBoss ? -42 : -37}
                      width="36"
                      height="12"
                      rx="1"
                      fill={palette.cursorBg}
                      stroke={palette.cursorRing}
                      strokeWidth="1"
                    />
                    <text
                      x="0"
                      y={m.isBoss ? -33 : -28}
                      textAnchor="middle"
                      fill={palette.cursorText}
                      fontSize="8.5"
                      fontWeight="700"
                      fontFamily="Consolas, monospace"
                    >
                      当前
                    </text>
                  </g>
                )}

                {isLinkSrc ? (
                  <polygon
                    points={m.isBoss ? LINK_OCT_BOSS : LINK_OCT_STD}
                    fill="none"
                    stroke={palette.linkHalo}
                    strokeWidth="2"
                    strokeDasharray="5,3"
                  />
                ) : isSelected ? (
                  <path
                    d={`M ${-s} ${-s + arm} V ${-s} H ${-s + arm} M ${s - arm} ${-s} H ${s} V ${-s + arm} M ${s} ${s - arm} V ${s} H ${s - arm} M ${-s + arm} ${s} H ${-s} V ${s - arm}`}
                    fill="none"
                    stroke={palette.reticle}
                    strokeWidth="2"
                    strokeLinecap="square"
                  />
                ) : null}

                {m.isBoss ? (
                  <>
                    <polygon
                      points={BOSS_OUTER_OCT}
                      fill="none"
                      stroke={palette.bossOuter}
                      strokeWidth="2"
                      strokeDasharray="8,4"
                    />
                    <polygon points={BOSS_BODY_OCT} fill={fill} stroke={stroke} strokeWidth="2.4" />
                    <polygon
                      points={BOSS_INNER_OCT}
                      fill="none"
                      stroke={palette.bossOuter}
                      strokeOpacity="0.42"
                      strokeWidth="0.9"
                      pointerEvents="none"
                    />
                  </>
                ) : m.isElite ? (
                  <>
                    <polygon points={ELITE_DIAMOND} fill={fill} stroke={stroke} strokeWidth="2.2" />
                    <polygon
                      points={ELITE_DIAMOND_INNER}
                      fill="none"
                      stroke={stroke}
                      strokeOpacity="0.38"
                      strokeWidth="0.9"
                      pointerEvents="none"
                    />
                  </>
                ) : (
                  <>
                    <polygon points={STD_OCT} fill={fill} stroke={stroke} strokeWidth="2" />
                    <polygon
                      points={STD_OCT_INNER}
                      fill="none"
                      stroke={stroke}
                      strokeOpacity="0.35"
                      strokeWidth="0.9"
                      pointerEvents="none"
                    />
                  </>
                )}

                <text
                  x="0"
                  y="4"
                  textAnchor="middle"
                  fill={m.isBoss ? palette.bossText : palette.nodeText}
                  fontSize="11"
                  fontWeight="700"
                  pointerEvents="none"
                >
                  {m.short}
                </text>

                {/* Crisp Stage / Node ID plate */}
                <rect
                  x={(-plateW / 2).toFixed(1)}
                  y={plateY}
                  width={plateW}
                  height={13}
                  rx="1"
                  fill={palette.plateBg}
                  fillOpacity={isLight ? 0.96 : 0.92}
                  stroke={plateStroke}
                  strokeOpacity={isSelected ? 0.92 : m.isBoss ? 0.65 : 0.95}
                  strokeWidth="0.9"
                />
                <text
                  x="0"
                  y={plateY + 9.5}
                  textAnchor="middle"
                  fill={isSelected ? palette.plateTextSel : palette.plateText}
                  fontSize="9"
                  fontFamily="Consolas, monospace"
                >
                  {label}
                </text>

                {/* Top-Right Crown / Star: clear_run_on_win takes crimson-gold crown star; zone_end gets classic star */}
                {(n.clear_run_on_win || n.zone_end) && (
                  <g transform={`translate(${m.isBoss ? 20 : 18},${m.isBoss ? -20 : -18})`} pointerEvents="none">
                    <polygon
                      points={`0,${-(m.isBoss ? 10 : 9)} ${m.isBoss ? 10 : 9},0 0,${m.isBoss ? 10 : 9} ${-(m.isBoss ? 10 : 9)},0`}
                      fill={n.clear_run_on_win ? palette.winFill : palette.starFill}
                      stroke={n.clear_run_on_win ? palette.winStroke : palette.starStroke}
                      strokeWidth={n.clear_run_on_win ? "1.8" : "1.4"}
                    />
                    <text
                      x="0"
                      y="3.3"
                      textAnchor="middle"
                      fill={n.clear_run_on_win ? palette.winText : palette.starText}
                      fontSize="9.5"
                      fontWeight="700"
                    >
                      ★
                    </text>
                  </g>
                )}

                {/* Left-Flank Micro-Badges: 奖 (Custom Rewards), 剧 (S3 Story), S5 (Custom Level) */}
                {microBadges.map((b, bIdx) => {
                  const by = -18 + bIdx * 14;
                  return (
                    <g key={b.key} transform={`translate(${badgeX},${by})`} pointerEvents="none">
                      <rect
                        x="-8"
                        y="-6"
                        width="16"
                        height="12"
                        rx="1.5"
                        fill={b.fill}
                        stroke={b.stroke}
                        strokeWidth="1.1"
                      />
                      <text
                        x="0"
                        y="3"
                        textAnchor="middle"
                        fill={b.color}
                        fontSize="8"
                        fontWeight="700"
                        fontFamily="Consolas, monospace"
                      >
                        {b.text}
                      </text>
                    </g>
                  );
                })}
              </g>
            );
          })}
        </g>

        {!nodes.length && (
          <text x={svgW / 2} y={svgH / 2} textAnchor="middle" fill={palette.axisText} fontSize="13.5">
            {emptyText}
          </text>
        )}
      </svg>
    </div>
  );
};
