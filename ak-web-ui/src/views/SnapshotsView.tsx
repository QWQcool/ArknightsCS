import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  GitBranch,
  History,
  List,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
} from "lucide-react";
import { api, fmtTime, qp } from "../api/client";
import { toDisplayFloorNum } from "../api/directorApi";
import {
  branchSnapshot,
  getSnapshotTree,
  type SnapshotTreeNode,
  type SnapshotTreeResp,
} from "../api/extApi";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  SegmentedControl,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";

interface Rlv2SnapshotItem {
  id: string;
  name: string;
  auto?: boolean;
  reason?: string;
  branch_label?: string;
  parent_id?: string | null;
  theme?: string;
  zone?: number;
  gold?: number;
  hope?: number;
  hp_current?: number;
  hp_max?: number;
  shield?: number;
  relic_count?: number;
  char_count?: number;
  created_at?: number;
}

const NODE_W = 166;
const NODE_H = 68;
const COL_GAP = 54;
const ROW_GAP = 30;
const PAD_X = 34;
const PAD_Y = 44;

function truncateLabel(text: string, maxChars: number): string {
  const clean = String(text || "").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

function formatNodePos(node: SnapshotTreeNode): string {
  if (typeof node.pos_x === "number" && typeof node.pos_y === "number") {
    return `(${node.pos_x}, ${node.pos_y})`;
  }
  if (Array.isArray(node.pos) && node.pos.length >= 2) {
    return `(${node.pos[0]}, ${node.pos[1]})`;
  }
  if (node.pos && typeof node.pos === "object" && !Array.isArray(node.pos)) {
    if (node.pos.x !== undefined && node.pos.y !== undefined) {
      return `(${node.pos.x}, ${node.pos.y})`;
    }
  }
  return "--";
}

function synthesizeFallbackTree(playerId: string, list: Rlv2SnapshotItem[]): SnapshotTreeResp {
  const chronological = [...list].sort(
    (a, b) => (a.created_at ?? 0) - (b.created_at ?? 0) || a.id.localeCompare(b.id),
  );
  const byId = new Map<string, Rlv2SnapshotItem>(chronological.map((s) => [s.id, s]));
  const parentMap = new Map<string, string | null>();
  const childrenMap = new Map<string, string[]>();

  for (const s of chronological) {
    childrenMap.set(s.id, []);
  }
  for (const s of chronological) {
    const pid =
      s.parent_id && s.parent_id !== s.id && byId.has(s.parent_id) ? s.parent_id : null;
    parentMap.set(s.id, pid);
    if (pid) {
      childrenMap.get(pid)?.push(s.id);
    }
  }

  // Break any accidental cycles by detaching back-edges, compute depth & branch_index strictly from parent_id
  const roots = chronological.filter((s) => !parentMap.get(s.id)).map((s) => s.id);
  const depthMap = new Map<string, number>();
  const branchMap = new Map<string, number>();
  const visited = new Set<string>();
  let nextBranch = 0;

  const assignSubtree = (nodeId: string, depth: number, branch: number) => {
    if (visited.has(nodeId)) return;
    visited.add(nodeId);
    depthMap.set(nodeId, depth);
    branchMap.set(nodeId, branch);
    const kids = (childrenMap.get(nodeId) ?? []).filter((cid) => !visited.has(cid));
    childrenMap.set(nodeId, kids);
    kids.forEach((cid, idx) => {
      const childBranch = idx === 0 ? branch : nextBranch++;
      assignSubtree(cid, depth + 1, childBranch);
    });
  };

  roots.forEach((rid) => {
    assignSubtree(rid, 0, nextBranch++);
  });
  for (const s of chronological) {
    if (!visited.has(s.id)) {
      parentMap.set(s.id, null);
      roots.push(s.id);
      assignSubtree(s.id, 0, nextBranch++);
    }
  }

  const nodes: SnapshotTreeNode[] = chronological.map((s) => ({
    ...s,
    parent_id: parentMap.get(s.id) ?? null,
    children: childrenMap.get(s.id) ?? [],
    depth: depthMap.get(s.id) ?? 0,
    branch_index: branchMap.get(s.id) ?? 0,
    is_head: false,
  }));
  return {
    ok: true,
    player_id: playerId,
    head_id: null,
    total: nodes.length,
    roots,
    nodes,
  };
}

interface PositionedNode {
  node: SnapshotTreeNode;
  col: number;
  row: number;
  x: number;
  y: number;
}

export default function SnapshotsView() {
  const {
    status,
    playerId,
    refreshTick,
    getPlayerEpoch,
    isStaleEpoch,
    refreshStatus,
    toast,
  } = useApp();

  const [snapshots, setSnapshots] = useState<Rlv2SnapshotItem[]>([]);
  const [treeData, setTreeData] = useState<SnapshotTreeResp | null>(null);
  const [viewMode, setViewMode] = useState<"tree" | "list">("list");
  const [selectedNodeId, setSelectedNodeId] = useState<string>("");
  const [editBranchLabel, setEditBranchLabel] = useState<string>("");
  const [editNodeName, setEditNodeName] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [snapName, setSnapName] = useState<string>("");
  const [busy, setBusy] = useState<string>("");

  const userPickedModeRef = useRef<boolean>(false);
  const autoSlEnabled = Boolean(status?.config?.auto_sl);

  const loadSnapshots = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setLoading(true);
    try {
      const [listData, treeRes] = await Promise.all([
        api<{ snapshots?: Rlv2SnapshotItem[] }>(
          `/api/admin/rlv2/snapshots${qp({ player_id: reqPlayer })}`,
        ),
        getSnapshotTree(reqPlayer).catch(() => null),
      ]);
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      const flatList = listData.snapshots ?? [];
      setSnapshots(flatList);

      const treeLoaded = Boolean(treeRes);
      const resolvedTree =
        treeRes && treeRes.nodes.length > 0
          ? treeRes
          : flatList.length > 0
            ? synthesizeFallbackTree(reqPlayer, flatList)
            : treeRes ?? {
                ok: true,
                player_id: reqPlayer,
                head_id: null,
                total: 0,
                roots: [],
                nodes: [],
              };

      setTreeData(resolvedTree);

      if (!userPickedModeRef.current) {
        setViewMode(treeLoaded && resolvedTree.nodes.length >= 1 ? "tree" : "list");
      }

      setSelectedNodeId((prev) => {
        if (prev && resolvedTree.nodes.some((n) => n.id === prev)) return prev;
        if (
          resolvedTree.head_id &&
          resolvedTree.nodes.some((n) => n.id === resolvedTree.head_id)
        ) {
          return resolvedTree.head_id;
        }
        return resolvedTree.nodes[resolvedTree.nodes.length - 1]?.id ?? "";
      });
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`加载快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      if (!isStaleEpoch(reqEpoch, reqPlayer)) setLoading(false);
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch, toast]);

  useEffect(() => {
    setSnapshots([]);
    setTreeData(null);
    setSelectedNodeId("");
    userPickedModeRef.current = false;
    void loadSnapshots();
  }, [loadSnapshots, refreshTick]);

  const treeNodes = useMemo(() => treeData?.nodes ?? [], [treeData]);

  const headId = useMemo(() => {
    if (treeData?.head_id) return treeData.head_id;
    return treeNodes.find((n) => n.is_head)?.id ?? "";
  }, [treeData, treeNodes]);

  const selectedNode = useMemo(() => {
    if (!treeNodes.length) return null;
    return (
      treeNodes.find((n) => n.id === selectedNodeId) ??
      treeNodes.find((n) => n.id === headId) ??
      treeNodes[treeNodes.length - 1] ??
      null
    );
  }, [treeNodes, selectedNodeId, headId]);

  useEffect(() => {
    if (!selectedNode) {
      setEditBranchLabel("");
      setEditNodeName("");
      return;
    }
    setEditBranchLabel(String(selectedNode.branch_label ?? ""));
    setEditNodeName(String(selectedNode.name ?? ""));
  }, [selectedNode?.id, selectedNode?.branch_label, selectedNode?.name]);

  // Compute deterministic non-overlapping SVG coordinates for branching timeline tree
  const graphLayout = useMemo(() => {
    if (!treeNodes.length) {
      return {
        positioned: [] as PositionedNode[],
        edges: [] as Array<{
          key: string;
          d: string;
          x1: number;
          y1: number;
          x2: number;
          y2: number;
          isHeadPath: boolean;
          isSelectedEdge: boolean;
        }>,
        svgW: 640,
        svgH: 260,
        maxCol: 0,
        branchCount: 0,
      };
    }

    const byId = new Map<string, SnapshotTreeNode>(treeNodes.map((n) => [n.id, n]));
    const uniqueBranches = Array.from(
      new Set(treeNodes.map((n) => Math.max(0, Number(n.branch_index ?? 0)))),
    ).sort((a, b) => a - b);
    const branchRowMap = new Map<number, number>(uniqueBranches.map((b, idx) => [b, idx]));

    const sorted = [...treeNodes].sort(
      (a, b) =>
        Number(a.depth ?? 0) - Number(b.depth ?? 0) ||
        Number(a.branch_index ?? 0) - Number(b.branch_index ?? 0) ||
        Number(a.created_at ?? 0) - Number(b.created_at ?? 0) ||
        a.id.localeCompare(b.id),
    );

    const occupied = new Set<string>();
    const positioned: PositionedNode[] = [];
    const posMap = new Map<string, PositionedNode>();
    let maxCol = 0;
    let maxRow = 0;

    for (const node of sorted) {
      const col = Math.max(0, Math.round(Number(node.depth ?? 0)));
      let row = branchRowMap.get(Math.max(0, Number(node.branch_index ?? 0))) ?? 0;
      while (occupied.has(`${col},${row}`)) {
        row += 1;
      }
      occupied.add(`${col},${row}`);
      maxCol = Math.max(maxCol, col);
      maxRow = Math.max(maxRow, row);

      const p: PositionedNode = {
        node,
        col,
        row,
        x: PAD_X + col * (NODE_W + COL_GAP),
        y: PAD_Y + row * (NODE_H + ROW_GAP),
      };
      positioned.push(p);
      posMap.set(node.id, p);
    }

    // Collect ancestor chain of HEAD for golden highlight
    const headChain = new Set<string>();
    let cursor = headId;
    let guard = 0;
    while (cursor && byId.has(cursor) && guard < 500) {
      headChain.add(cursor);
      const parent = byId.get(cursor)?.parent_id;
      if (!parent || headChain.has(parent)) break;
      cursor = parent;
      guard += 1;
    }

    // Build deduplicated directed edges (parent -> child)
    const edgeSeen = new Set<string>();
    const edges: Array<{
      key: string;
      d: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      isHeadPath: boolean;
      isSelectedEdge: boolean;
    }> = [];

    const addEdge = (parentId: string, childId: string) => {
      const key = `${parentId}->${childId}`;
      if (edgeSeen.has(key) || parentId === childId) return;
      const pPos = posMap.get(parentId);
      const cPos = posMap.get(childId);
      if (!pPos || !cPos) return;
      edgeSeen.add(key);

      const x1 = pPos.x + NODE_W;
      const y1 = pPos.y + NODE_H / 2;
      const x2 = cPos.x;
      const y2 = cPos.y + NODE_H / 2;
      const span = Math.max(28, Math.abs(x2 - x1) * 0.5);
      const d = `M ${x1} ${y1} C ${x1 + span} ${y1}, ${x2 - span} ${y2}, ${x2} ${y2}`;

      edges.push({
        key,
        d,
        x1,
        y1,
        x2,
        y2,
        isHeadPath: headChain.has(parentId) && headChain.has(childId),
        isSelectedEdge:
          parentId === (selectedNode?.id ?? "") || childId === (selectedNode?.id ?? ""),
      });
    };

    for (const node of treeNodes) {
      if (node.parent_id) {
        addEdge(node.parent_id, node.id);
      }
      if (Array.isArray(node.children)) {
        for (const cid of node.children) {
          addEdge(node.id, cid);
        }
      }
    }

    // Sort edges so base edges paint first, then selected, then HEAD path on top
    edges.sort(
      (a, b) =>
        Number(a.isHeadPath) - Number(b.isHeadPath) ||
        Number(a.isSelectedEdge) - Number(b.isSelectedEdge),
    );

    const svgW = Math.max(660, PAD_X * 2 + (maxCol + 1) * NODE_W + maxCol * COL_GAP);
    const svgH = Math.max(250, PAD_Y * 2 + (maxRow + 1) * NODE_H + maxRow * ROW_GAP);

    return {
      positioned,
      edges,
      svgW,
      svgH,
      maxCol,
      branchCount: maxRow + 1,
    };
  }, [treeNodes, headId, selectedNode?.id]);

  const handleToggleAutoSl = async (next: boolean) => {
    setBusy("auto-sl");
    try {
      await api("/api/admin/config", {
        method: "POST",
        body: { auto_sl: next },
      });
      await refreshStatus();
      toast(`自动肉鸽 SL 快照已${next ? "开启" : "关闭"}`, "ok");
    } catch (e) {
      toast(`切换自动 SL 失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleCreate = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("create");
    try {
      const res = await api<{ snapshot: { id?: string; name: string } }>(
        "/api/admin/rlv2/snapshots",
        {
          method: "POST",
          body: { player_id: reqPlayer, name: snapName.trim() },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSnapName("");
      if (res.snapshot?.id) {
        setSelectedNodeId(res.snapshot.id);
      }
      toast(`已保存快照: ${res.snapshot.name}`, "ok");
      await loadSnapshots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`保存快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleRestore = async (snap: { id: string; name: string }) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`restore-${snap.id}`);
    try {
      const res = await api<{ restored: { name: string } }>(
        `/api/admin/rlv2/snapshots/${encodeURIComponent(snap.id)}/restore`,
        {
          method: "POST",
          body: { player_id: reqPlayer },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSelectedNodeId(snap.id);
      toast(`已跳回分支节点: ${res.restored?.name || snap.name}`, "ok");
      await loadSnapshots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`恢复快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleSaveBranchMeta = async () => {
    if (!selectedNode) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`branch-${selectedNode.id}`);
    try {
      await branchSnapshot(selectedNode.id, {
        player_id: reqPlayer,
        name: editNodeName.trim() || selectedNode.name,
        branch_label: editBranchLabel.trim(),
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast("分支标签与快照备注已更新", "ok");
      await loadSnapshots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`更新分支标签失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDelete = async (snap: { id: string; name: string }) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`del-${snap.id}`);
    try {
      await api(
        `/api/admin/rlv2/snapshots/${encodeURIComponent(snap.id)}${qp({ player_id: reqPlayer })}`,
        { method: "DELETE" },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast("快照已删除", "ok");
      await loadSnapshots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`删除快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        code="04 // ROGUELIKE SAVE / LOAD SNAPSHOTS"
        title="SL 存档快照与分支时间线"
        subtitle="随时保存肉鸽进度并在翻车、商店刷新或分支选择前一键回档，支持可视化世界线分叉树管理"
        badge={
          <div className="flex items-center gap-1.5">
            <Badge tone={autoSlEnabled ? "emerald" : "neutral"}>
              自动 SL: {autoSlEnabled ? "已开启" : "已关闭"}
            </Badge>
            {treeNodes.length > 0 && (
              <Badge tone="cyan">
                {treeNodes.length} 节点 · {graphLayout.branchCount} 分支
              </Badge>
            )}
          </div>
        }
        actions={
          <div className="flex items-center gap-3 flex-wrap">
            <SegmentedControl
              size="sm"
              value={viewMode}
              onChange={(next) => {
                userPickedModeRef.current = true;
                setViewMode(next);
              }}
              options={[
                {
                  value: "tree",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <GitBranch size={12} />
                      时间线树状图 (Tree)
                    </span>
                  ),
                },
                {
                  value: "list",
                  label: (
                    <span className="inline-flex items-center gap-1.5">
                      <List size={12} />
                      列表视图 (List)
                    </span>
                  ),
                },
              ]}
            />
            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <ToggleSwitch
                checked={autoSlEnabled}
                disabled={busy === "auto-sl"}
                onChange={(next) => void handleToggleAutoSl(next)}
                ariaLabel="自动 SL 开关"
              />
              <span>自动 SL</span>
            </label>
            <Button
              variant="secondary"
              size="sm"
              loading={loading}
              onClick={() => void loadSnapshots()}
            >
              <RefreshCw size={13} />
              刷新
            </Button>
          </div>
        }
      />

      <Panel
        title="肉鸽进度快照记录"
        code={viewMode === "tree" ? `TIMELINE TREE · ${treeNodes.length}` : `${snapshots.length} SNAPSHOTS`}
        accent="cyan"
        reticle
      >
        <div className="space-y-4">
          {/* Manual capture bar */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <Input
              value={snapName}
              onChange={(e) => setSnapName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreate();
              }}
              placeholder="输入快照备注名称（例如：5层BOSS前 / 诡意行商采购前）..."
              className="flex-1"
            />
            <Button
              variant="primary"
              chamfer
              loading={busy === "create"}
              onClick={() => void handleCreate()}
            >
              <Camera size={13} />
              保存当前进度快照
            </Button>
          </div>

          <Banner tone="info">
            回档到任意历史节点后继续推进，新快照会自动从该节点分叉，原世界线完整保留。
          </Banner>

          {snapshots.length === 0 && treeNodes.length === 0 ? (
            <EmptyState
              icon={<History size={24} />}
              title={loading ? "正在读取快照记录..." : "暂无快照记录"}
              description="进入集成战略对局后，点击上方按钮保存手动回档点，或开启右上角自动 SL"
            />
          ) : viewMode === "tree" ? (
            /* ==================== Visual Branching SL Timeline Tree ==================== */
            <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_345px] gap-4 items-start">
              {/* Left: Interactive SVG Timeline Canvas */}
              <div className="flex flex-col gap-2 min-w-0">
                <div className="overflow-auto ak-scroll max-h-[540px] border border-[var(--border-default)] bg-[var(--bg-inset)] rounded-[2px] ak-dot-grid">
                  <svg
                    width={graphLayout.svgW}
                    height={graphLayout.svgH}
                    viewBox={`0 0 ${graphLayout.svgW} ${graphLayout.svgH}`}
                    role="img"
                    aria-label="肉鸽分支时间线树状图"
                    className="block select-none"
                  >
                    {/* Depth step guides */}
                    {Array.from({ length: graphLayout.maxCol + 1 }, (_, col) => {
                      const cx = PAD_X + col * (NODE_W + COL_GAP) + NODE_W / 2;
                      return (
                        <g key={`depth-${col}`}>
                          <line
                            x1={cx}
                            y1={24}
                            x2={cx}
                            y2={graphLayout.svgH - 14}
                            stroke="var(--border-subtle)"
                            strokeWidth="1"
                            strokeDasharray="3,5"
                          />
                          <text
                            x={cx}
                            y={17}
                            textAnchor="middle"
                            fill="var(--text-dim)"
                            fontSize="10"
                            fontFamily="var(--font-mono)"
                          >
                            STEP {col}
                          </text>
                        </g>
                      );
                    })}

                    {/* Cubic-bezier branch curves */}
                    <g>
                      {graphLayout.edges.map((e) => {
                        const strokeColor = e.isHeadPath
                          ? "var(--accent-yellow)"
                          : e.isSelectedEdge
                            ? "var(--accent-cyan)"
                            : "var(--border-strong)";
                        const sw = e.isHeadPath ? 2.5 : e.isSelectedEdge ? 2.1 : 1.5;
                        return (
                          <g key={e.key}>
                            <path
                              d={e.d}
                              fill="none"
                              stroke={strokeColor}
                              strokeWidth={sw}
                              strokeOpacity={e.isHeadPath || e.isSelectedEdge ? 0.95 : 0.72}
                            />
                            <circle cx={e.x1} cy={e.y1} r="2.8" fill={strokeColor} />
                            <circle cx={e.x2} cy={e.y2} r="3.2" fill={strokeColor} />
                          </g>
                        );
                      })}
                    </g>

                    {/* Clickable Snapshot Nodes */}
                    <g>
                      {graphLayout.positioned.map(({ node, x, y }) => {
                        const isHead = Boolean(node.is_head || (headId && node.id === headId));
                        const isSelected = selectedNode?.id === node.id;
                        const isAuto = Boolean(node.auto);
                        const cardStroke = isHead
                          ? "var(--accent-yellow)"
                          : isSelected
                            ? "var(--accent-cyan)"
                            : isAuto
                              ? "var(--border-default)"
                              : "var(--accent-cyan-border)";
                        const railColor = isHead
                          ? "var(--accent-yellow)"
                          : isAuto
                            ? "var(--accent-amber)"
                            : "var(--accent-cyan)";
                        const displayTitle = truncateLabel(
                          node.branch_label?.trim() || node.name || node.id,
                          14,
                        );
                        const statsLine = `锭${node.gold ?? 0} · 希${node.hope ?? 0} · HP ${node.hp_current ?? 0}/${node.hp_max ?? 0}`;

                        return (
                          <g
                            key={node.id}
                            transform={`translate(${x},${y})`}
                            onClick={() => setSelectedNodeId(node.id)}
                            className="cursor-pointer"
                          >
                            {/* Glowing yellow halo for current HEAD */}
                            {isHead && (
                              <rect
                                x="-4"
                                y="-4"
                                width={NODE_W + 8}
                                height={NODE_H + 8}
                                rx="4"
                                fill="none"
                                stroke="var(--accent-yellow)"
                                strokeOpacity="0.34"
                                strokeWidth="4"
                              />
                            )}

                            {/* Corner targeting reticle for selected node */}
                            {isSelected && (
                              <path
                                d={`M -6 8 V -6 H 8 M ${NODE_W - 8} -6 H ${NODE_W + 6} V 8 M ${NODE_W + 6} ${NODE_H - 8} V ${NODE_H + 6} H ${NODE_W - 8} M 8 ${NODE_H + 6} H -6 V ${NODE_H - 8}`}
                                fill="none"
                                stroke={isHead ? "var(--accent-yellow)" : "var(--accent-cyan)"}
                                strokeWidth="1.8"
                              />
                            )}

                            {/* Card shell */}
                            <rect
                              x="0"
                              y="0"
                              width={NODE_W}
                              height={NODE_H}
                              rx="2"
                              fill={isSelected ? "var(--bg-elevated)" : "var(--bg-panel)"}
                              stroke={cardStroke}
                              strokeWidth={isHead ? "2" : isSelected ? "1.6" : "1"}
                            />

                            {/* Left accent rail */}
                            <rect x="0" y="0" width="3.5" height={NODE_H} fill={railColor} />

                            {/* Top metadata strip */}
                            <text
                              x="10"
                              y="16"
                              fill="var(--text-muted)"
                              fontSize="9.5"
                              fontFamily="var(--font-mono)"
                            >
                              Z{toDisplayFloorNum(node.zone) ?? 0}
                              {node.theme ? ` · ${truncateLabel(node.theme, 8)}` : ""}
                            </text>

                            {/* Right-top HEAD / MANUAL / AUTO badge */}
                            {isHead ? (
                              <g transform={`translate(${NODE_W - 44}, 5)`}>
                                <rect
                                  x="0"
                                  y="0"
                                  width="38"
                                  height="14"
                                  rx="1.5"
                                  fill="var(--accent-yellow)"
                                />
                                <text
                                  x="19"
                                  y="10.2"
                                  textAnchor="middle"
                                  fill="var(--accent-yellow-ink)"
                                  fontSize="8.5"
                                  fontWeight="700"
                                  fontFamily="var(--font-mono)"
                                >
                                  HEAD
                                </text>
                              </g>
                            ) : (
                              <text
                                x={NODE_W - 8}
                                y="15.5"
                                textAnchor="end"
                                fill={isAuto ? "var(--accent-amber)" : "var(--accent-cyan)"}
                                fontSize="8.5"
                                fontWeight="600"
                                fontFamily="var(--font-mono)"
                              >
                                {isAuto ? "AUTO" : "MANUAL"}
                              </text>
                            )}

                            {/* Node title / branch label */}
                            <text
                              x="10"
                              y="37"
                              fill="var(--text-primary)"
                              fontSize="11.5"
                              fontWeight="700"
                            >
                              {displayTitle}
                            </text>

                            {/* Bottom telemetry */}
                            <text
                              x="10"
                              y="56"
                              fill="var(--text-secondary)"
                              fontSize="9.5"
                              fontFamily="var(--font-mono)"
                            >
                              {truncateLabel(statsLine, 24)}
                            </text>
                          </g>
                        );
                      })}
                    </g>
                  </svg>
                </div>

                {/* Compact Legend */}
                <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-1.5 bg-[var(--bg-elevated)]/65 border border-[var(--border-subtle)] rounded-[2px] text-[11px] text-[var(--text-muted)]">
                  <div className="flex items-center gap-3.5 flex-wrap">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block w-2.5 h-2.5 bg-[var(--accent-yellow)] rounded-[1px]" />
                      <span>HEAD 当前世界线</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block w-2.5 h-2.5 bg-[var(--accent-cyan)] rounded-[1px]" />
                      <span>手动快照 (MANUAL)</span>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="inline-block w-2.5 h-2.5 bg-[var(--accent-amber)] rounded-[1px]" />
                      <span>自动 SL (AUTO)</span>
                    </span>
                  </div>
                  <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                    点击任意节点查看详情、编辑分支标签或跳转世界线
                  </span>
                </div>
              </div>

              {/* Right: Branch Detail Inspector */}
              <div className="ak-panel bg-[var(--bg-elevated)]/55 p-3.5 space-y-3.5">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                  <div className="flex items-center gap-2 min-w-0">
                    <GitBranch size={14} className="text-[var(--accent-cyan)] shrink-0" />
                    <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                      分支详情面板
                    </span>
                  </div>
                  {selectedNode && (
                    <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                      DEPTH {selectedNode.depth ?? 0} · B{selectedNode.branch_index ?? 0}
                    </span>
                  )}
                </div>

                {!selectedNode ? (
                  <EmptyState
                    title="未选中时间线节点"
                    description="点击左侧树状图中的任意快照节点"
                    className="py-6"
                  />
                ) : (
                  <>
                    {/* Identity Badges */}
                    <div className="space-y-1.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {(selectedNode.is_head || selectedNode.id === headId) && (
                          <Badge tone="yellow">HEAD · 当前</Badge>
                        )}
                        <Badge tone={selectedNode.auto ? "amber" : "cyan"}>
                          {selectedNode.auto ? "AUTO" : "MANUAL"}
                        </Badge>
                        {selectedNode.branch_label && (
                          <Badge tone="emerald">{selectedNode.branch_label}</Badge>
                        )}
                      </div>
                      <div className="text-[14px] font-bold text-[var(--text-primary)] break-all">
                        {selectedNode.name || selectedNode.id}
                      </div>
                      <div className="ak-mono text-[10px] text-[var(--text-dim)] break-all">
                        ID: {selectedNode.id}
                      </div>
                    </div>

                    {/* Telemetry Grid */}
                    <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">当前楼层</div>
                        <div className="ak-mono font-semibold text-[var(--text-primary)]">
                          第 {toDisplayFloorNum(selectedNode.zone) ?? 0} 层
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">节点坐标 Pos</div>
                        <div className="ak-mono font-semibold text-[var(--text-primary)]">
                          {formatNodePos(selectedNode)}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">关卡 Stage</div>
                        <div
                          className="ak-mono font-semibold text-[var(--accent-cyan)] truncate"
                          title={String(selectedNode.stage || selectedNode.stage_id || "--")}
                        >
                          {String(selectedNode.stage || selectedNode.stage_id || "--")}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">随机种子 Seed</div>
                        <div
                          className="ak-mono font-semibold text-[var(--text-secondary)] truncate"
                          title={String(selectedNode.seed ?? "--")}
                        >
                          {selectedNode.seed !== undefined && selectedNode.seed !== ""
                            ? String(selectedNode.seed)
                            : "--"}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">源石锭 / 希望</div>
                        <div className="ak-mono font-semibold text-[var(--text-primary)]">
                          {selectedNode.gold ?? 0} / {selectedNode.hope ?? 0}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">目标生命 / 护盾</div>
                        <div className="ak-mono font-semibold text-[var(--text-primary)]">
                          {selectedNode.hp_current ?? 0}/{selectedNode.hp_max ?? 0}
                          {selectedNode.shield ? ` (+${selectedNode.shield})` : ""}
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">藏品 / 干员数</div>
                        <div className="ak-mono font-semibold text-[var(--text-primary)]">
                          {selectedNode.relic_count ?? 0} 件 · {selectedNode.char_count ?? 0} 人
                        </div>
                      </div>
                      <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                        <div className="text-[10px] text-[var(--text-dim)]">记录时间</div>
                        <div className="ak-mono text-[10.5px] text-[var(--text-secondary)] truncate">
                          {fmtTime(selectedNode.created_at)}
                        </div>
                      </div>
                    </div>

                    {/* Inline Branch Label & Name Editor */}
                    <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2">
                      <Field label="分支标签 (branch_label)" hint="用于区分世界线">
                        <Input
                          compact
                          value={editBranchLabel}
                          onChange={(e) => setEditBranchLabel(e.target.value)}
                          placeholder="如：右路商店线 / 隐藏Boss分支"
                        />
                      </Field>
                      <Field label="快照名称 (name)">
                        <Input
                          compact
                          value={editNodeName}
                          onChange={(e) => setEditNodeName(e.target.value)}
                          placeholder="输入快照名称"
                        />
                      </Field>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busy === `branch-${selectedNode.id}`}
                        onClick={() => void handleSaveBranchMeta()}
                        className="w-full"
                      >
                        <Save size={12} />
                        保存分支标签与名称
                      </Button>
                    </div>

                    {/* Restore & Delete Actions */}
                    <div className="pt-2.5 border-t border-[var(--border-subtle)] space-y-2">
                      <Button
                        variant="primary"
                        size="md"
                        chamfer
                        loading={busy === `restore-${selectedNode.id}`}
                        onClick={() => void handleRestore(selectedNode)}
                        className="w-full"
                      >
                        <RotateCcw size={13} />
                        ⏪ 跳回此分支继续探索 (Restore)
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        loading={busy === `del-${selectedNode.id}`}
                        onClick={() => void handleDelete(selectedNode)}
                        className="w-full"
                      >
                        <Trash2 size={12} />
                        删除此快照节点
                      </Button>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : (
            /* ==================== Classic List View (Preserved Intact) ==================== */
            <div className="space-y-2">
              {snapshots.map((s) => {
                const isHead = Boolean(headId && s.id === headId);
                return (
                  <div
                    key={s.id}
                    className={`relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 pl-4 pr-3.5 py-3 bg-[var(--bg-elevated)] border rounded-[2px] hover:border-[var(--border-strong)] transition-colors ${
                      isHead ? "border-[var(--accent-yellow-border)]" : "border-[var(--border-default)]"
                    }`}
                  >
                    <span
                      className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                        isHead
                          ? "bg-[var(--accent-yellow)]"
                          : s.auto
                            ? "bg-[var(--accent-amber)]"
                            : "bg-[var(--accent-emerald)]"
                      }`}
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                          {s.name}
                        </span>
                        {isHead && <Badge tone="yellow">HEAD</Badge>}
                        {s.branch_label && <Badge tone="cyan">{s.branch_label}</Badge>}
                        <Badge tone={s.auto ? "amber" : "emerald"}>
                          {s.auto ? "AUTO" : "MANUAL"}
                        </Badge>
                        <Badge tone="neutral">
                          {s.theme || "--"} · Z{toDisplayFloorNum(s.zone) ?? 0}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-3 flex-wrap ak-mono text-[11px] text-[var(--text-muted)]">
                        <span>源石锭 {s.gold ?? 0}</span>
                        <span>希望 {s.hope ?? 0}</span>
                        <span>
                          生命 {s.hp_current ?? 0}/{s.hp_max ?? 0}
                        </span>
                        <span>藏品 {s.relic_count ?? 0}</span>
                        <span>干员 {s.char_count ?? 0}</span>
                        <span className="text-[var(--text-dim)]">{fmtTime(s.created_at)}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        variant="cyan"
                        size="sm"
                        loading={busy === `restore-${s.id}`}
                        onClick={() => void handleRestore(s)}
                      >
                        <RotateCcw size={12} />
                        恢复进度 (SL)
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        loading={busy === `del-${s.id}`}
                        onClick={() => void handleDelete(s)}
                      >
                        <Trash2 size={12} />
                        删除
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
