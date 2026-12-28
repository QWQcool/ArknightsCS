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
  onMoveNode: (nodeId: string, targetX: number, targetY: number) => void;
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
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  const isLight = theme === "endfield-light";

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
            reticle: "#0284c7",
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
            reticle: "#22d3ee",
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
            snapFill: "rgba(255, 230, 0, 0.1)",
            snapStroke: "#ffe600",
          },
    [isLight],
  );

  const clientToSvg = (clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    const rect = svg.getBoundingClientRect();
    const scaleX = 880 / (rect.width || 880);
    const scaleY = 420 / (rect.height || 420);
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
    const nx = Math.max(36, Math.min(844, pt.x + drag.offsetX));
    const ny = Math.max(36, Math.min(384, pt.y + drag.offsetY));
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
    if (activeDrag.moved) {
      const pt = clientToSvg(ev.clientX, ev.clientY);
      const target = pxToGrid(pt.x + activeDrag.offsetX, pt.y + activeDrag.offsetY);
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
    return pxToGrid(drag.curX, drag.curY);
  }, [drag]);

  const { dimEdges, hiEdges } = useMemo(() => {
    const dim: Array<{ key: string; x1: number; y1: number; x2: number; y2: number }> = [];
    const hi: Array<{ key: string; x1: number; y1: number; x2: number; y2: number }> = [];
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
        const seg = {
          key: `${src.id}->${dst.id}`,
          x1: a.cx + (dx / dist) * srcR,
          y1: a.cy + (dy / dist) * srcR,
          x2: b.cx - (dx / dist) * dstR,
          y2: b.cy - (dy / dist) * dstR,
        };
        if (src.id === selectedNodeId || dst.id === selectedNodeId) {
          hi.push(seg);
        } else {
          dim.push(seg);
        }
      });
    });
    return { dimEdges: dim, hiEdges: hi };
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
        viewBox="0 0 880 420"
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
        </defs>

        {/* Tactical Grid Backdrop & Corner Registration Frame */}
        <g>
          <rect
            x="8"
            y="8"
            width="864"
            height="404"
            fill={palette.bg}
            stroke={palette.border}
            strokeWidth="1"
          />
          <path
            d="M 8 20 V 8 H 20 M 860 8 H 872 V 20 M 8 400 V 412 H 20 M 860 412 H 872 V 400"
            fill="none"
            stroke={palette.bracket}
            strokeWidth="1.6"
            strokeLinecap="square"
          />

          {Array.from({ length: STUDIO_GRID_COLS }, (_, x) => {
            const px = STUDIO_PAD_X + x * STUDIO_STEP_X;
            return (
              <g key={`col-${x}`}>
                <line
                  x1={px}
                  y1={28}
                  x2={px}
                  y2={392}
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
                  y={407}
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

          {Array.from({ length: STUDIO_GRID_ROWS }, (_, y) => {
            const py = STUDIO_PAD_Y + y * STUDIO_STEP_Y;
            return (
              <g key={`row-${y}`}>
                <line
                  x1={36}
                  y1={py}
                  x2={848}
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
                <line x1={854} y1={py} x2={862} y2={py} stroke={palette.crosshair} strokeWidth="1" />
              </g>
            );
          })}

          {Array.from({ length: STUDIO_GRID_COLS }, (_, x) =>
            Array.from({ length: STUDIO_GRID_ROWS }, (__, y) => {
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

        {/* Directed Edges: Unselected first, Selected highlighted on top */}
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

            return (
              <g
                key={n.id}
                data-node-id={n.id}
                transform={`translate(${cx.toFixed(1)},${cy.toFixed(1)})`}
                onPointerDown={(ev) => handleNodePointerDown(ev, n)}
                className={linkMode ? "cursor-crosshair" : "cursor-grab"}
              >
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

                {/* Zone End Golden Star Crown */}
                {n.zone_end && (
                  <g transform={`translate(${m.isBoss ? 19 : 17},${m.isBoss ? -19 : -17})`} pointerEvents="none">
                    <polygon
                      points={`0,${-(m.isBoss ? 9 : 8.5)} ${m.isBoss ? 9 : 8.5},0 0,${m.isBoss ? 9 : 8.5} ${-(m.isBoss ? 9 : 8.5)},0`}
                      fill={palette.starFill}
                      stroke={palette.starStroke}
                      strokeWidth="1.4"
                    />
                    <text
                      x="0"
                      y="3.2"
                      textAnchor="middle"
                      fill={palette.starText}
                      fontSize="9.5"
                      fontWeight="700"
                    >
                      ★
                    </text>
                  </g>
                )}
              </g>
            );
          })}
        </g>

        {!nodes.length && (
          <text x="440" y="210" textAnchor="middle" fill={palette.axisText} fontSize="13.5">
            当前层暂无节点，点击上方「+ 添加节点」开始设计路线
          </text>
        )}
      </svg>
    </div>
  );
};
