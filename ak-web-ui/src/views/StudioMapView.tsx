import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Download,
  GitBranch,
  LayoutGrid,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  api,
  downloadJson,
  qp,
  readFileAsText,
  safeNum,
} from "../api/client";
import {
  FALLBACK_ZONE_PRESETS,
  getDirectorPresets,
  listDirectorArchives,
  listStudioLevelsPicker,
  listStudioStoriesPicker,
  listThemeEndings,
  type DirectorEndingOption,
  type DirectorZonePreset,
  type LevelPickerItem,
  type StoryPickerItem,
} from "../api/directorApi";
import { useApp } from "../store/appStore";
import { Badge, Button, Field, Input, Panel, SegmentedControl, Select, ToggleSwitch } from "../components";
import {
  ROGUE_THEMES,
  STUDIO_GRID_COLS,
  STUDIO_NODE_TYPE_LIST,
  buildPackPayload,
  clonePack,
  computeAutoLayout,
  createStarterPack,
  nodeIdFor,
  nodeMeta,
  normalizeTechNodes,
  type StudioMapNode,
  type StudioMapPack,
  type StudioNodeType,
  type StudioPackSummary,
  type StudioRulesState,
  type StudioStageOption,
  type StudioTechNode,
} from "./studio/mapTypes";
import { MapSvgCanvas } from "./studio/MapSvgCanvas";
import { MapRulesTechPanel } from "./studio/MapRulesTechPanel";
import { LiveDirectorPanel, NodeExtendedConfigEditor } from "./studio/LiveDirectorPanel";
import { RunArchiveDrawer } from "./studio/RunArchiveDrawer";

const DEFAULT_RULES: StudioRulesState = {
  endless_mode: false,
  custom_seed: "",
  chaos_blind_shop: false,
  chaos_locked_squad: false,
  chaos_gacha_recruit: false,
  active_pack_id: "",
};

export default function StudioMapView() {
  const { theme, playerId, refreshTick, toast, setViewDirty } = useApp();

  const [packs, setPacks] = useState<StudioPackSummary[]>([]);
  const [pack, setPack] = useState<StudioMapPack>(() => createStarterPack());
  const [originalId, setOriginalId] = useState<string>("");
  const [dirty, setDirty] = useState<boolean>(false);
  const [zoneIdx, setZoneIdx] = useState<number>(0);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("");
  const [linkMode, setLinkMode] = useState<boolean>(false);
  const [linkSourceId, setLinkSourceId] = useState<string>("");
  const [workbenchTab, setWorkbenchTab] = useState<"live" | "archives" | "editor" | "rules">("live");
  const [metaExpanded, setMetaExpanded] = useState<boolean>(false);
  const [loadingPacks, setLoadingPacks] = useState<boolean>(false);
  const [savingPack, setSavingPack] = useState<boolean>(false);
  const [applyingPack, setApplyingPack] = useState<boolean>(false);

  // Director, Archives & Shared Reference Pickers (Stories, S5 Levels, Presets, Endings)
  const [liveActive, setLiveActive] = useState<boolean>(false);
  const [liveZoneNum, setLiveZoneNum] = useState<number>(1);
  const [archivesCount, setArchivesCount] = useState<number>(0);
  const [directorRefreshTick, setDirectorRefreshTick] = useState<number>(0);
  const [storiesPicker, setStoriesPicker] = useState<StoryPickerItem[]>([]);
  const [levelsPicker, setLevelsPicker] = useState<LevelPickerItem[]>([]);
  const [directorPresets, setDirectorPresets] = useState<DirectorZonePreset[]>(FALLBACK_ZONE_PRESETS);
  const [packPresets, setPackPresets] = useState<DirectorZonePreset[]>(FALLBACK_ZONE_PRESETS);
  const [packEndings, setPackEndings] = useState<DirectorEndingOption[]>([]);

  // Stage search inside Node Inspector
  const [stageQuery, setStageQuery] = useState<string>("");
  const [stageResults, setStageResults] = useState<StudioStageOption[]>([]);
  const [stageSearching, setStageSearching] = useState<boolean>(false);
  const [stageSearchedOnce, setStageSearchedOnce] = useState<boolean>(false);

  // Rules & 20-Node Tech Tree
  const [rules, setRules] = useState<StudioRulesState>(DEFAULT_RULES);
  const [rulesHooksActive, setRulesHooksActive] = useState<boolean>(false);
  const [rulesSaving, setRulesSaving] = useState<boolean>(false);
  const [techNodes, setTechNodes] = useState<StudioTechNode[]>([]);
  const [techTotal, setTechTotal] = useState<number>(20);
  const [techLoading, setTechLoading] = useState<boolean>(false);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dirtyRef = useRef<boolean>(false);
  const originalIdRef = useRef<string>("");
  const packIdRef = useRef<string>("");
  const draftRevRef = useRef<number>(0);

  dirtyRef.current = dirty;
  originalIdRef.current = originalId;
  packIdRef.current = pack.id;

  useEffect(() => {
    setViewDirty("studio-map", dirty);
  }, [dirty, setViewDirty]);

  useEffect(() => {
    return () => setViewDirty("studio-map", false);
  }, [setViewDirty]);

  const currentZone = useMemo(() => {
    if (!pack.zones.length) return null;
    const safeIdx = Math.max(0, Math.min(pack.zones.length - 1, zoneIdx));
    return pack.zones[safeIdx];
  }, [pack.zones, zoneIdx]);

  const selectedNode = useMemo(() => {
    if (!currentZone || !selectedNodeId) return null;
    return currentZone.nodes.find((n) => n.id === selectedNodeId) || null;
  }, [currentZone, selectedNodeId]);

  const totalNodes = useMemo(
    () => pack.zones.reduce((acc, z) => acc + z.nodes.length, 0),
    [pack.zones],
  );

  const incomingCount = useMemo(() => {
    if (!currentZone || !selectedNode) return 0;
    return currentZone.nodes.filter((n) => n.next.includes(selectedNode.id)).length;
  }, [currentZone, selectedNode]);

  const deleteGuard = useMemo(() => {
    const curId = pack.id.trim();
    const canDelete = Boolean(originalId && !pack.builtin && curId === originalId);
    let title = `删除当前自制包 (${originalId})`;
    if (pack.builtin) {
      title = "内置包不可删除，可修改 ID 后另存为自制包";
    } else if (!originalId) {
      title = "未保存的草稿不可删除";
    } else if (curId !== originalId) {
      title = `ID 已修改（原持久化对象为 ${originalId}），恢复原 ID 后方可删除`;
    }
    return { canDelete, title };
  }, [pack.builtin, pack.id, originalId]);

  const hydratePack = useCallback((raw: unknown, persistedId: string, isDirty = false) => {
    draftRevRef.current += 1;
    const cloned = clonePack(raw);
    setPack(cloned);
    setOriginalId(persistedId);
    setDirty(isDirty);
    setZoneIdx(0);
    setLinkMode(false);
    setLinkSourceId("");
    const firstNode = cloned.zones[0]?.nodes[0]?.id || "";
    setSelectedNodeId(firstNode);
  }, []);

  const loadPacks = useCallback(
    async (silent = false, selectId = "", forceReload = false, expectedRev?: number) => {
      setLoadingPacks(true);
      try {
        const data = await api<any>("/api/admin/studio/packs");
        const list: StudioPackSummary[] = Array.isArray(data) ? data : data.packs || data.items || [];
        setPacks(list);

        if (expectedRev !== undefined && draftRevRef.current !== expectedRev) {
          return;
        }

        if (!selectId && dirtyRef.current) {
          if (!forceReload) return;
          if (!window.confirm("当前地图包草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
            return;
          }
        }

        const wantedId = selectId || originalIdRef.current || packIdRef.current || "";
        let chosen: any = list.find((p) => String(p.id) === String(wantedId)) || list[0] || null;
        if (chosen) {
          if (!Array.isArray(chosen.zones)) {
            try {
              const full = await api<any>(`/api/admin/studio/packs/${encodeURIComponent(chosen.id)}`);
              chosen = full.pack || full;
            } catch {
              // Fallback to list entry
            }
          }
          if (expectedRev !== undefined && draftRevRef.current !== expectedRev) {
            return;
          }
          hydratePack(chosen, String(chosen.id || ""), false);
        }
      } catch (e: any) {
        if (!silent) toast(`加载肉鸽地图包失败: ${e.message}`, "err");
      } finally {
        setLoadingPacks(false);
      }
    },
    [hydratePack, toast],
  );

  const loadRules = useCallback(
    async (silent = false) => {
      try {
        const data = await api<any>("/api/admin/studio/rules");
        const r = data.rules || data || {};
        setRules({
          endless_mode: Boolean(r.endless_mode),
          custom_seed: String(r.custom_seed || ""),
          chaos_blind_shop: Boolean(r.chaos_blind_shop),
          chaos_locked_squad: Boolean(r.chaos_locked_squad),
          chaos_gacha_recruit: Boolean(r.chaos_gacha_recruit),
          active_pack_id: String(r.active_pack_id || ""),
        });
        setRulesHooksActive(Boolean(data.hooks_active));
      } catch (e: any) {
        if (!silent) toast(`加载工坊规则失败: ${e.message}`, "err");
      }
    },
    [toast],
  );

  const loadTechTree = useCallback(
    async (silent = false) => {
      setTechLoading(true);
      try {
        const data = await api<any>("/api/admin/studio/tech-tree");
        const normalized = normalizeTechNodes(data);
        setTechNodes(normalized);
        setTechTotal(Number(data.total || normalized.length || 20));
      } catch (e: any) {
        if (!silent) toast(`加载科技树失败: ${e.message}`, "err");
      } finally {
        setTechLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    void loadPacks(true);
    void loadRules(true);
    void loadTechTree(true);
    void listStudioStoriesPicker().then(setStoriesPicker);
    void listStudioLevelsPicker().then(setLevelsPicker);
    void listDirectorArchives()
      .then((list) => setArchivesCount(list.length))
      .catch(() => {
        // Archives endpoint may be empty or offline
      });
  }, [refreshTick, loadPacks, loadRules, loadTechTree]);

  useEffect(() => {
    void getDirectorPresets(pack.theme || "rogue_5").then(setPackPresets);
    void listThemeEndings(pack.theme || "rogue_5").then(setPackEndings);
  }, [pack.theme, refreshTick]);

  const handleDirectorPresetsTheme = useCallback((rogueTheme: string) => {
    void getDirectorPresets(rogueTheme || "rogue_5").then(setDirectorPresets);
  }, []);

  const handleLiveStatusChange = useCallback((active: boolean, currentZone: number) => {
    setLiveActive(active);
    setLiveZoneNum(currentZone);
  }, []);

  const handleArchiveSaved = useCallback(() => {
    setDirectorRefreshTick((t) => t + 1);
    void listDirectorArchives()
      .then((list) => setArchivesCount(list.length))
      .catch(() => {});
  }, []);

  const handleArchiveConvertedToPack = useCallback(
    async (packId: string) => {
      if (dirtyRef.current) {
        const ok = window.confirm(
          `离线地图包编辑器中存在未保存修改。是否丢弃当前草稿并切换到新转换的地图包「${packId}」？（点击取消将保留当前草稿，新包已在地图包列表中可用）`,
        );
        if (!ok) {
          await loadPacks(true, "", false);
          return;
        }
      }
      await loadPacks(true, packId, true);
      setWorkbenchTab("editor");
    },
    [loadPacks],
  );

  const handleApplyPresetToPackZone = (presetId: string) => {
    if (!presetId || !currentZone) return;
    const preset = packPresets.find((p) => p.id === presetId);
    if (!preset) return;
    if (
      currentZone.nodes.length > 0 &&
      !window.confirm(`确定用官方预设「${preset.name}」替换当前 Zone ${currentZone.zone_index} 的节点布局吗？`)
    ) {
      return;
    }
    const stampedNodes = preset.zone_data.nodes.map((n) => ({
      ...n,
      next: [...n.next],
      custom_rewards: n.custom_rewards
        ? {
            ...n.custom_rewards,
            relics: [...(n.custom_rewards.relics || [])],
            tickets: [...(n.custom_rewards.tickets || [])],
          }
        : undefined,
    }));
    mutateCurrentZone(() => stampedNodes);
    setSelectedNodeId(stampedNodes[0]?.id || "");
    setLinkSourceId("");
    toast(`已将官方预设「${preset.name}」套用到 Zone ${currentZone.zone_index}`, "ok");
  };

  const handleSelectPack = async (targetId: string) => {
    if (!targetId) return;
    if (dirty && String(targetId) !== String(originalId)) {
      if (!window.confirm("当前地图包草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
        return;
      }
    }
    let found: any = packs.find((p) => String(p.id) === String(targetId));
    if (!found || !Array.isArray(found.zones)) {
      try {
        const full = await api<any>(`/api/admin/studio/packs/${encodeURIComponent(targetId)}`);
        found = full.pack || full;
      } catch (e: any) {
        toast(`读取地图包失败: ${e.message}`, "err");
        return;
      }
    }
    hydratePack(found, String(found.id || ""), false);
  };

  const handleNewPack = () => {
    if (dirty && !window.confirm("当前地图包有未保存修改，新建将覆盖当前草稿，是否继续？")) {
      return;
    }
    const starter = createStarterPack();
    hydratePack(starter, "", true);
    setMetaExpanded(true);
    toast("已创建新地图包草稿", "ok");
  };

  const handleSavePack = async () => {
    const trimmedId = pack.id.trim();
    if (!trimmedId) {
      toast("请填写包 ID (pack.id)", "err");
      setMetaExpanded(true);
      return;
    }
    const savedRev = draftRevRef.current;
    setSavingPack(true);
    try {
      const payload = buildPackPayload(pack);
      const res = await api<any>("/api/admin/studio/packs", { method: "POST", body: payload });
      const savedId = String((res.pack && res.pack.id) || res.id || trimmedId);
      setOriginalId(savedId);
      toast(`已保存自制包: ${savedId}`, "ok");
      if (draftRevRef.current === savedRev) {
        setDirty(false);
        await loadPacks(true, savedId, true, savedRev);
      } else {
        await loadPacks(true, "", false, savedRev);
      }
    } catch (e: any) {
      toast(`保存地图包失败: ${e.message}`, "err");
    } finally {
      setSavingPack(false);
    }
  };

  const handleDeletePack = async () => {
    if (!originalId) {
      toast("当前地图包草稿尚未保存，无法删除", "err");
      return;
    }
    if (pack.builtin) {
      toast("内置包不可删除，可修改 ID 后另存为自制包", "err");
      return;
    }
    if (pack.id.trim() !== originalId) {
      toast(`ID 已被修改（原对象: ${originalId}），请先恢复原 ID 后再删除`, "err");
      return;
    }
    if (!window.confirm(`确定永久删除自制地图包「${pack.name} (${originalId})」吗？`)) return;
    try {
      await api(`/api/admin/studio/packs/${encodeURIComponent(originalId)}`, { method: "DELETE" });
      toast(`已删除地图包: ${originalId}`, "ok");
      setOriginalId("");
      setDirty(false);
      await loadPacks(true, "", true);
    } catch (e: any) {
      toast(`删除地图包失败: ${e.message}`, "err");
    }
  };

  const handleExportPack = () => {
    const payload = buildPackPayload(pack);
    const filename = `${payload.id || "custom_pack"}.akrogue.json`;
    downloadJson(filename, payload);
    toast(`已导出 ${filename}`, "ok");
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      const parsed = JSON.parse(text || "{}");
      const cloned = clonePack(parsed);
      cloned.builtin = false;
      if (!cloned.id) cloned.id = `imported_${Date.now().toString(36).slice(-4)}`;
      hydratePack(cloned, "", true);
      toast(`已导入地图包 ${cloned.name}，记得点击「保存」`, "ok");
    } catch (e: any) {
      toast(`导入失败（无效 JSON）: ${e.message}`, "err");
    }
  };

  const handleApplyToRun = async () => {
    if (!originalId) {
      toast("当前草稿尚未保存，请先点击「保存」后再注入对局", "err");
      return;
    }
    if (dirty || pack.id.trim() !== originalId) {
      if (
        !window.confirm(
          `当前地图包存在未保存修改，注入对局将使用服务器已保存版本 (${originalId})。是否继续？`,
        )
      ) {
        return;
      }
    }
    setApplyingPack(true);
    try {
      await api(`/api/admin/studio/packs/${encodeURIComponent(originalId)}/apply`, {
        method: "POST",
        body: { player_id: playerId },
      });
      toast(`已将地图包「${pack.name}」注入当前肉鸽对局`, "ok");
    } catch (e: any) {
      toast(`注入对局失败: ${e.message}`, "err");
    } finally {
      setApplyingPack(false);
    }
  };

  // Mutators for current zone & pack
  const mutatePack = (updater: (prev: StudioMapPack) => StudioMapPack) => {
    draftRevRef.current += 1;
    setPack(updater);
    setDirty(true);
  };

  const mutateCurrentZone = (updater: (nodes: StudioMapNode[]) => StudioMapNode[]) => {
    mutatePack((prev) => {
      const safeIdx = Math.max(0, Math.min(prev.zones.length - 1, zoneIdx));
      const zones = prev.zones.map((z, idx) =>
        idx === safeIdx ? { ...z, nodes: updater(z.nodes) } : z,
      );
      return { ...prev, zones };
    });
  };

  const handleAddZone = () => {
    const maxIdx = pack.zones.reduce((m, z, idx) => Math.max(m, safeNum(z.zone_index, idx + 1)), 0);
    const nextZ = maxIdx + 1;
    const newZone = {
      zone_index: nextZ,
      name: `第 ${nextZ} 层`,
      nodes: [
        { id: "2", x: 0, y: 2, type: "BATTLE" as StudioNodeType, zone_end: false, stage: "", next: ["202"] },
        { id: "202", x: 2, y: 2, type: "BOSS" as StudioNodeType, zone_end: true, stage: "", next: [] },
      ],
    };
    const nextLen = pack.zones.length;
    mutatePack((prev) => ({ ...prev, zones: [...prev.zones, newZone] }));
    setZoneIdx(nextLen);
    setSelectedNodeId("2");
    setLinkSourceId("");
    toast(`已新增 Zone ${nextZ}`, "ok");
  };

  const handleDeleteZone = () => {
    if (pack.zones.length <= 1) {
      toast("地图包至少需保留 1 个楼层", "err");
      return;
    }
    const nextZones = pack.zones.filter((_, idx) => idx !== zoneIdx);
    const nextIdx = Math.max(0, Math.min(nextZones.length - 1, zoneIdx));
    mutatePack((prev) => ({ ...prev, zones: nextZones }));
    setZoneIdx(nextIdx);
    setSelectedNodeId(nextZones[nextIdx]?.nodes[0]?.id || "");
    setLinkSourceId("");
    toast("已删除当前层", "ok");
  };

  const handleAddNode = () => {
    if (!currentZone) return;
    if (currentZone.nodes.length >= 64) {
      toast("当前层节点数已达后端上限 (64 节点)", "err");
      return;
    }
    const occupied = new Set(currentZone.nodes.map((n) => `${n.x},${n.y}`));
    const maxCols = Math.max(
      STUDIO_GRID_COLS,
      ...currentZone.nodes.map((n) => n.x + 1),
      13,
    );
    const maxRows = Math.max(5, ...currentZone.nodes.map((n) => n.y + 1));
    let placed: { x: number; y: number } | null = null;
    for (let x = 0; x < maxCols && !placed; x++) {
      for (const y of [2, 1, 3, 0, 4]) {
        if (y < maxRows && !occupied.has(`${x},${y}`)) {
          placed = { x, y };
          break;
        }
      }
      for (let y = 5; y < maxRows && !placed; y++) {
        if (!occupied.has(`${x},${y}`)) {
          placed = { x, y };
          break;
        }
      }
    }
    if (!placed) {
      toast("当前层网格已无空位", "err");
      return;
    }
    const id = nodeIdFor(placed.x, placed.y);
    const newNode: StudioMapNode = {
      id,
      x: placed.x,
      y: placed.y,
      type: "BATTLE",
      zone_end: false,
      stage: "",
      next: [],
    };
    mutateCurrentZone((nodes) => [...nodes, newNode]);
    setSelectedNodeId(id);
    toast(`已添加节点 ${id} (${placed.x}, ${placed.y})`, "ok");
  };

  const handleDeleteSelectedNode = () => {
    if (!selectedNodeId) {
      toast("请先在画布中选中要删除的节点", "err");
      return;
    }
    const targetId = selectedNodeId;
    mutateCurrentZone((nodes) =>
      nodes
        .filter((n) => n.id !== targetId)
        .map((n) => ({ ...n, next: n.next.filter((eid) => eid !== targetId) })),
    );
    setSelectedNodeId("");
    if (linkSourceId === targetId) setLinkSourceId("");
    toast(`已删除节点 ${targetId}`, "ok");
  };

  const handleMoveNode = (nodeId: string, targetX: number, targetY: number) => {
    if (!currentZone) return;
    const node = currentZone.nodes.find((n) => n.id === nodeId);
    if (!node || (node.x === targetX && node.y === targetY)) return;
    const occupied = currentZone.nodes.some((o) => o.id !== nodeId && o.x === targetX && o.y === targetY);
    if (occupied) {
      toast(`网格 (${targetX}, ${targetY}) 已被其他节点占用`, "err");
      return;
    }
    const oldId = node.id;
    const newId = nodeIdFor(targetX, targetY);
    mutateCurrentZone((nodes) =>
      nodes.map((n) => {
        if (n.id === oldId) {
          return {
            ...n,
            id: newId,
            x: targetX,
            y: targetY,
            next: n.next.filter((eid) => eid !== newId),
          };
        }
        if (n.next.includes(oldId)) {
          return {
            ...n,
            next: [...new Set(n.next.map((eid) => (eid === oldId ? newId : eid)))],
          };
        }
        return n;
      }),
    );
    setSelectedNodeId(newId);
    if (linkSourceId === oldId) setLinkSourceId(newId);
    toast(`节点已移动至 (${targetX}, ${targetY}) [ID: ${newId}]`, "ok");
  };

  const handleLinkClick = (nodeId: string) => {
    if (!currentZone) return;
    if (!linkSourceId) {
      setLinkSourceId(nodeId);
      setSelectedNodeId(nodeId);
      return;
    }
    if (linkSourceId === nodeId) {
      setLinkSourceId("");
      return;
    }
    const src = currentZone.nodes.find((n) => n.id === linkSourceId);
    if (!src) {
      setLinkSourceId("");
      return;
    }
    const exists = src.next.includes(nodeId);
    mutateCurrentZone((nodes) =>
      nodes.map((n) => {
        if (n.id !== src.id) return n;
        return {
          ...n,
          next: exists ? n.next.filter((e) => e !== nodeId) : [...n.next, nodeId],
        };
      }),
    );
    toast(exists ? `已移除连线 ${src.id} → ${nodeId}` : `已添加连线 ${src.id} → ${nodeId}`, "ok");
    setSelectedNodeId(src.id);
    setLinkSourceId("");
  };

  const handleAutoLayout = () => {
    if (!currentZone || !currentZone.nodes.length) return;
    const res = computeAutoLayout(currentZone.nodes);
    if ("error" in res) {
      toast(res.error, "err");
      return;
    }
    mutateCurrentZone(() => res.nodes);
    if (selectedNodeId) setSelectedNodeId(res.idMap.get(selectedNodeId) || "");
    if (linkSourceId) setLinkSourceId(res.idMap.get(linkSourceId) || "");
    toast("已完成拓扑自动排版", "ok");
  };

  const updateSelectedNode = (patch: Partial<StudioMapNode>) => {
    if (!selectedNodeId) return;
    mutateCurrentZone((nodes) =>
      nodes.map((n) => (n.id === selectedNodeId ? { ...n, ...patch } : n)),
    );
  };

  const handleRemoveEdge = (targetId: string) => {
    if (!selectedNode) return;
    updateSelectedNode({ next: selectedNode.next.filter((e) => e !== targetId) });
  };

  const handleSearchStages = async () => {
    setStageSearching(true);
    setStageSearchedOnce(true);
    try {
      const data = await api<any>(
        `/api/admin/studio/stages${qp({ theme: pack.theme || "rogue_5", q: stageQuery.trim() })}`,
      );
      const list = Array.isArray(data) ? data : data.stages || data.items || [];
      setStageResults(
        list.slice(0, 40).map((st: any) => ({
          stage_id: String(st.stage_id || st.id || st.level_id || ""),
          code: String(st.code || ""),
          name: String(st.name || st.stage_id || ""),
          kind: st.kind,
          is_boss: Boolean(st.is_boss || st.kind === "boss"),
        })),
      );
    } catch (e: any) {
      toast(`关卡查询失败: ${e.message}`, "err");
    } finally {
      setStageSearching(false);
    }
  };

  const handleSaveRules = async () => {
    setRulesSaving(true);
    try {
      const res = await api<any>("/api/admin/studio/rules", {
        method: "POST",
        body: {
          ...rules,
          custom_seed: rules.custom_seed.trim(),
        },
      });
      if (res.rules) setRules({ ...DEFAULT_RULES, ...res.rules });
      if (typeof res.hooks_active === "boolean") setRulesHooksActive(res.hooks_active);
      toast("已保存无尽/种子/混沌规则", "ok");
    } catch (e: any) {
      toast(`保存规则失败: ${e.message}`, "err");
    } finally {
      setRulesSaving(false);
    }
  };

  const handleToggleTech = async (nodeId: string, enabled: boolean) => {
    setTechNodes((prev) => prev.map((n) => (n.id === nodeId ? { ...n, enabled } : n)));
    try {
      const data = await api<any>("/api/admin/studio/tech-tree", {
        method: "POST",
        body: { node_id: nodeId, enabled },
      });
      const normalized = normalizeTechNodes(data);
      if (normalized.length) {
        setTechNodes(normalized);
        setTechTotal(Number(data.total || normalized.length || 20));
      }
    } catch (e: any) {
      toast(`更新科技树失败: ${e.message}`, "err");
      void loadTechTree(true);
    }
  };

  const handleSetAllTech = async (enabled: boolean) => {
    setTechLoading(true);
    try {
      const data = await api<any>("/api/admin/studio/tech-tree", {
        method: "POST",
        body: { set_all: enabled },
      });
      const normalized = normalizeTechNodes(data);
      if (normalized.length) {
        setTechNodes(normalized);
        setTechTotal(Number(data.total || normalized.length || 20));
      } else {
        setTechNodes((prev) => prev.map((n) => ({ ...n, enabled })));
      }
      toast(enabled ? "已全部解锁 20 项科技树节点" : "已全部关闭科技树节点", "ok");
    } catch (e: any) {
      toast(`批量更新科技树失败: ${e.message}`, "err");
    } finally {
      setTechLoading(false);
    }
  };

  const canvasHint = linkMode
    ? linkSourceId
      ? `已选起点 ${linkSourceId}，点击目标节点切换有向边`
      : "连线模式：先点击源节点，再点击目标节点切换有向边"
    : "拖拽节点吸附网格 (0..7 × 0..4) · 选中节点高亮出入边";

  const activeTechCount = useMemo(
    () => techNodes.filter((n) => n.enabled).length,
    [techNodes],
  );

  const selectedMeta = selectedNode ? nodeMeta(selectedNode.type) : null;

  return (
    <div className="flex flex-col gap-3">
      {/* Compact Tactical 4-Mode Workbench Header */}
      <div className="ak-panel px-3 py-2 flex flex-col gap-2">
        {/* Row 1: 4-Mode Switcher + Mode-Specific Actions */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <div className="flex items-center gap-1.5 pr-2.5 border-r border-[var(--border-default)] shrink-0">
              <span className="w-2 h-2 bg-[var(--accent-yellow)] shrink-0" />
              <span className="ak-mono text-[10.5px] font-bold tracking-[0.14em] uppercase text-[var(--text-muted)]">
                S2 // DIRECTOR & MAP
              </span>
            </div>

            <SegmentedControl
              size="xs"
              value={workbenchTab}
              onChange={setWorkbenchTab}
              options={[
                {
                  value: "live",
                  label: "局内实时导演 LIVE",
                  badge: liveActive ? (
                    <span className="inline-flex items-center gap-1 ak-mono text-[9.5px] text-[var(--accent-emerald)]">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-emerald)] ak-pulse-dot" />
                      Z{liveZoneNum}
                    </span>
                  ) : undefined,
                },
                {
                  value: "archives",
                  label: "种子档案 & 战报卡",
                  badge: (
                    <span className="ak-mono text-[10px] opacity-80">{archivesCount}</span>
                  ),
                },
                {
                  value: "editor",
                  label: "离线地图包编辑器",
                  badge: dirty ? (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-yellow)]" />
                  ) : undefined,
                },
                {
                  value: "rules",
                  label: "科技树 & 运行规则",
                  badge: (
                    <span className="ak-mono text-[10px] opacity-80">
                      {activeTechCount}/{techTotal}
                    </span>
                  ),
                },
              ]}
            />
          </div>

          {workbenchTab === "editor" && (
            <div className="flex items-center gap-1.5 flex-wrap">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setMetaExpanded((v) => !v)}
                title="展开/收起地图包元数据与开局加成"
              >
                <SlidersHorizontal size={12} />
                包配置
                {metaExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
              </Button>
              <div className="w-[1px] h-4 bg-[var(--border-default)] mx-0.5 hidden sm:block" />
              <Button variant="secondary" size="sm" onClick={handleNewPack}>
                <Plus size={12} />
                新建
              </Button>
              <Button variant="cyan" size="sm" loading={savingPack} onClick={() => void handleSavePack()}>
                <Save size={12} />
                保存
              </Button>
              <Button
                variant="danger"
                size="sm"
                disabled={!deleteGuard.canDelete}
                title={deleteGuard.title}
                onClick={() => void handleDeletePack()}
              >
                <Trash2 size={12} />
              </Button>
              <Button variant="ghost" size="sm" onClick={handleExportPack} title="导出 .akrogue.json">
                <Download size={12} />
                导出
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => importInputRef.current?.click()}
                title="导入 .akrogue.json"
              >
                <Upload size={12} />
                导入
              </Button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  void handleImportFile(e.target.files?.[0] || null);
                  e.target.value = "";
                }}
              />
              <Button
                variant="ghost"
                size="sm"
                loading={loadingPacks}
                onClick={() => void loadPacks(false, "", true)}
                title="刷新包列表"
              >
                <RefreshCw size={12} />
              </Button>
              <Button
                variant="primary"
                size="sm"
                chamfer
                loading={applyingPack}
                onClick={() => void handleApplyToRun()}
              >
                <Play size={12} />
                注入当前对局
              </Button>
            </div>
          )}
        </div>

        {/* Row 2 (Pack Editor only): Pack Selector + Badges + Start Bonus Telemetry */}
        {workbenchTab === "editor" && (
          <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)] flex-wrap">
            <div className="flex items-center gap-2 min-w-0 flex-wrap">
              <Select
                id="studio-pack-select"
                data-testid="studio-pack-select"
                aria-label="选择肉鸽地图包"
                compact
                value={originalId || (loadingPacks ? "" : pack.id)}
                onChange={(e) => void handleSelectPack(e.target.value)}
                className="!w-[260px] sm:!w-[300px]"
              >
                {!packs.length && (
                  <option value="">{loadingPacks ? "(加载地图包...)" : "(暂无地图包)"}</option>
                )}
                {packs.map((p) => {
                  const isBuiltin = Boolean(p.builtin ?? p.is_builtin);
                  const id = String(p.id || "");
                  return (
                    <option key={id} value={id}>
                      {`${isBuiltin ? "[内置]" : "[自制]"} ${p.name || id} (${p.theme || "--"})`}
                    </option>
                  );
                })}
                {!loadingPacks &&
                  !originalId &&
                  pack.id &&
                  !packs.some((p) => String(p.id) === pack.id) && (
                    <option value={pack.id}>{`[草稿] ${pack.name} (${pack.id})`}</option>
                  )}
              </Select>

              <Badge tone={pack.builtin ? "amber" : "emerald"}>
                {pack.builtin ? "内置模板" : "自制包"}
              </Badge>
              <Badge tone="neutral">
                {pack.zones.length} 层 · {totalNodes} 节点
              </Badge>
              {dirty && <Badge tone="yellow">未保存</Badge>}
              {pack.description && (
                <span className="text-[11.5px] text-[var(--text-muted)] truncate max-w-[260px] hidden 2xl:inline">
                  {pack.description}
                </span>
              )}
            </div>

            <div className="ak-mono text-[10.5px] flex items-center gap-2.5 shrink-0 text-[var(--text-muted)]">
              <span className="text-[var(--text-dim)] uppercase tracking-wider">START BONUS</span>
              <span>
                锭 <strong className="text-[var(--accent-amber)]">+{pack.start_bonus.gold}</strong>
              </span>
              <span>
                希望 <strong className="text-[var(--accent-cyan)]">+{pack.start_bonus.hope}</strong>
              </span>
              <span>
                生命 <strong className="text-[var(--accent-emerald)]">+{pack.start_bonus.hp}</strong>
              </span>
              <span>
                护盾 <strong className="text-[var(--text-primary)]">+{pack.start_bonus.shield}</strong>
              </span>
              {pack.start_bonus.relics.length > 0 && (
                <Badge tone="cyan">藏品 ×{pack.start_bonus.relics.length}</Badge>
              )}
            </div>
          </div>
        )}

        {/* Expandable Pack Metadata & Start Bonus Editor */}
        {workbenchTab === "editor" && metaExpanded && (
          <div className="pt-2.5 border-t border-[var(--border-subtle)] flex flex-col gap-2.5">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <Field label="包 ID (pack.id)" htmlFor="studio-pack-id">
                <Input
                  id="studio-pack-id"
                  mono
                  compact
                  value={pack.id}
                  onChange={(e) => mutatePack((p) => ({ ...p, id: e.target.value }))}
                  placeholder="custom_pack_01"
                />
              </Field>
              <Field label="包名称 (pack.name)" htmlFor="studio-pack-name">
                <Input
                  id="studio-pack-name"
                  compact
                  value={pack.name}
                  onChange={(e) => mutatePack((p) => ({ ...p, name: e.target.value }))}
                  placeholder="自定义肉鸽路线"
                />
              </Field>
              <Field label="主题 (pack.theme)" htmlFor="studio-pack-theme">
                <Select
                  id="studio-pack-theme"
                  mono
                  compact
                  value={pack.theme}
                  onChange={(e) => mutatePack((p) => ({ ...p, theme: e.target.value }))}
                >
                  {ROGUE_THEMES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="说明 (description)" htmlFor="studio-pack-desc">
                <Input
                  id="studio-pack-desc"
                  compact
                  value={pack.description}
                  onChange={(e) => mutatePack((p) => ({ ...p, description: e.target.value }))}
                  placeholder="路线特色、BOSS 编排或开局说明"
                />
              </Field>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 items-end bg-[var(--bg-inset)]/60 p-2.5 border border-[var(--border-subtle)] rounded-[2px]">
              <Field label="初始源石锭" hint="GOLD">
                <Input
                  type="number"
                  mono
                  compact
                  value={pack.start_bonus.gold}
                  onChange={(e) => {
                    const v = Math.round(safeNum(e.target.value, 0));
                    mutatePack((p) => ({ ...p, start_bonus: { ...p.start_bonus, gold: v } }));
                  }}
                />
              </Field>
              <Field label="初始希望" hint="HOPE">
                <Input
                  type="number"
                  mono
                  compact
                  value={pack.start_bonus.hope}
                  onChange={(e) => {
                    const v = Math.round(safeNum(e.target.value, 0));
                    mutatePack((p) => ({ ...p, start_bonus: { ...p.start_bonus, hope: v } }));
                  }}
                />
              </Field>
              <Field label="初始生命" hint="HP">
                <Input
                  type="number"
                  mono
                  compact
                  value={pack.start_bonus.hp}
                  onChange={(e) => {
                    const v = Math.round(safeNum(e.target.value, 0));
                    mutatePack((p) => ({ ...p, start_bonus: { ...p.start_bonus, hp: v } }));
                  }}
                />
              </Field>
              <Field label="初始护盾" hint="SHIELD">
                <Input
                  type="number"
                  mono
                  compact
                  value={pack.start_bonus.shield}
                  onChange={(e) => {
                    const v = Math.round(safeNum(e.target.value, 0));
                    mutatePack((p) => ({ ...p, start_bonus: { ...p.start_bonus, shield: v } }));
                  }}
                />
              </Field>
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  开局藏品 (start_bonus.relics)
                </span>
                <div className="h-[28px] px-2 flex items-center bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] ak-mono text-[11px] text-[var(--text-muted)] truncate">
                  {pack.start_bonus.relics.length > 0
                    ? `${pack.start_bonus.relics.length} 件 (${pack.start_bonus.relics.slice(0, 2).join(", ")}${pack.start_bonus.relics.length > 2 ? "..." : ""})`
                    : "无额外开局藏品"}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Mode 1: Live In-Run Roguelike Map Director */}
      {workbenchTab === "live" ? (
        <LiveDirectorPanel
          themeMode={theme}
          playerId={playerId}
          refreshTick={refreshTick + directorRefreshTick}
          stories={storiesPicker}
          levels={levelsPicker}
          presets={directorPresets}
          onPresetsThemeChange={handleDirectorPresetsTheme}
          onArchiveSaved={handleArchiveSaved}
          onLiveStatusChange={handleLiveStatusChange}
          onSwitchToEditor={() => setWorkbenchTab("editor")}
          onSwitchToArchives={() => setWorkbenchTab("archives")}
        />
      ) : workbenchTab === "archives" ? (
        /* Mode 2: Seed Map Archive Library & PRTS/Endfield Battle Report Card */
        <RunArchiveDrawer
          themeMode={theme}
          playerId={playerId}
          refreshTick={refreshTick + directorRefreshTick}
          liveActive={liveActive}
          existingPackIds={packs.map((p) => String(p.id))}
          onArchivesCountChange={setArchivesCount}
          onConvertedToPack={(packId) => void handleArchiveConvertedToPack(packId)}
          onRulesChanged={() => void loadRules(true)}
          onReplayedLive={(appliedToLive, fallbackPackId) => {
            setDirectorRefreshTick((t) => t + 1);
            if (appliedToLive) {
              setWorkbenchTab("live");
            } else if (fallbackPackId) {
              void loadPacks(true, "", false);
              void loadRules(true);
            }
          }}
        />
      ) : workbenchTab === "editor" ? (
        /* Mode 3: Enhanced Offline Pack Editor */
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_364px] gap-3 items-stretch">
        {/* Left: Interactive Coordinate Map Panel */}
        <Panel reticle accent="yellow" noPad className="min-w-0">
          {/* Zone Tabs + Canvas Tools */}
          <div className="px-3 py-2 border-b border-[var(--border-default)] bg-[var(--bg-elevated)]/65 flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1 flex-wrap">
              {pack.zones.map((z, idx) => {
                const active = idx === zoneIdx;
                return (
                  <button
                    key={`${z.zone_index}-${idx}`}
                    type="button"
                    onClick={() => {
                      setZoneIdx(idx);
                      setSelectedNodeId(z.nodes[0]?.id || "");
                      setLinkSourceId("");
                    }}
                    className={`ak-mono h-7 px-2.5 text-[11.5px] rounded-[2px] border transition-colors cursor-pointer ${
                      active
                        ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--border-strong)] font-semibold shadow-[inset_0_-2px_0_var(--active-bar)]"
                        : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-default)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    Zone {z.zone_index} <span className="opacity-70">({z.nodes.length})</span>
                  </button>
                );
              })}
              <Button variant="ghost" size="xs" onClick={handleAddZone} title="新增楼层">
                <Plus size={11} />
                新增层
              </Button>
              <Button
                variant="danger"
                size="xs"
                disabled={pack.zones.length <= 1}
                onClick={handleDeleteZone}
                title="删除当前层"
              >
                <Trash2 size={11} />
              </Button>
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <Select
                compact
                aria-label="套用官方单层预设"
                value=""
                onChange={(e) => handleApplyPresetToPackZone(e.target.value)}
                className="!w-[162px]"
              >
                <option value="">套用官方单层预设...</option>
                {packPresets.map((p) => (
                  <option key={p.id} value={p.id}>
                    {`${p.name} (${p.node_count}格)`}
                  </option>
                ))}
              </Select>
              <Button variant="secondary" size="xs" onClick={handleAddNode}>
                <Plus size={11} />
                添加节点
              </Button>
              <Button
                variant={linkMode ? "primary" : "secondary"}
                size="xs"
                onClick={() => {
                  setLinkMode((m) => !m);
                  setLinkSourceId("");
                }}
              >
                <Link2 size={11} />
                {linkMode ? "退出连线" : "连线模式"}
              </Button>
              <Button
                variant="danger"
                size="xs"
                disabled={!selectedNodeId}
                onClick={handleDeleteSelectedNode}
              >
                <Trash2 size={11} />
                删除节点
              </Button>
              <Button variant="secondary" size="xs" onClick={handleAutoLayout}>
                <LayoutGrid size={11} />
                自动排版
              </Button>
            </div>
          </div>

          {/* Tactical Hint Subbar */}
          <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)]/70 flex items-center justify-between gap-2 text-[11px]">
            <span
              className={
                linkMode
                  ? "text-[var(--accent-yellow)] endfield:text-[#7c6500] font-medium"
                  : "text-[var(--text-muted)]"
              }
            >
              {canvasHint}
            </span>
            <span className="ak-mono text-[10px] text-[var(--text-dim)] hidden sm:inline">
              GRID 8×5 · ARKNIGHTS IS TOPOLOGY
            </span>
          </div>

          {/* SVG Coordinate Canvas */}
          <div className="p-2.5 bg-[var(--bg-canvas)]/55">
            <MapSvgCanvas
              nodes={currentZone?.nodes || []}
              selectedNodeId={selectedNodeId}
              linkMode={linkMode}
              linkSourceId={linkSourceId}
              theme={theme}
              onSelectNode={setSelectedNodeId}
              onLinkClick={handleLinkClick}
              onMoveNode={handleMoveNode}
            />
          </div>

          {/* Node Type Legend */}
          <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 flex items-center gap-x-3.5 gap-y-1.5 flex-wrap">
            {STUDIO_NODE_TYPE_LIST.map((m) => (
              <span
                key={m.key}
                className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)]"
              >
                <span
                  className="inline-block w-2 h-2 rotate-45 shrink-0"
                  style={{
                    backgroundColor: m.color,
                    boxShadow: m.isBoss ? `0 0 0 1.5px ${m.strokeDark}` : undefined,
                  }}
                />
                <span>{m.short}</span>
                <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">{m.key}</span>
              </span>
            ))}
          </div>
        </Panel>

        {/* Right: Sleek Node Inspector Panel */}
        <Panel
          title="节点检查器"
          code={selectedNode ? `NODE #${selectedNode.id}` : "INSPECTOR"}
          accent={selectedNode ? "cyan" : "none"}
          className="h-full"
          bodyClassName="flex flex-col gap-3 max-h-[760px] overflow-y-auto ak-scroll"
        >
          {!selectedNode ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-4 border border-dashed border-[var(--border-default)] rounded-[2px] bg-[var(--bg-inset)]/50">
              <GitBranch size={22} className="text-[var(--text-dim)] mb-2" />
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">未选中节点</div>
              <p className="text-[11.5px] text-[var(--text-muted)] mt-1 mb-0">
                点击左侧战术地图中的任意节点，即可编辑节点类型、指定关卡、终点星标与有向连线。
              </p>
            </div>
          ) : (
            <>
              {/* Telemetry Readout Header */}
              <div className="grid grid-cols-3 gap-1.5 p-2 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
                <div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">NODE ID</div>
                  <div className="ak-mono text-[13px] font-bold text-[var(--accent-cyan)]">
                    {selectedNode.id}
                  </div>
                </div>
                <div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">COORD</div>
                  <div className="ak-mono text-[13px] font-bold text-[var(--text-primary)]">
                    ({selectedNode.x}, {selectedNode.y})
                  </div>
                </div>
                <div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">IN / OUT</div>
                  <div className="ak-mono text-[13px] font-bold text-[var(--text-primary)]">
                    {incomingCount} / {selectedNode.next.length}
                  </div>
                </div>
              </div>

              {/* Node Type */}
              <Field
                label="节点类型"
                hint={selectedMeta?.short}
                htmlFor="studio-ins-type"
              >
                <Select
                  id="studio-ins-type"
                  value={selectedNode.type}
                  onChange={(e) => updateSelectedNode({ type: e.target.value as StudioNodeType })}
                >
                  {STUDIO_NODE_TYPE_LIST.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              </Field>

              {/* Zone End Switch */}
              <div className="flex items-center justify-between gap-3 p-2.5 bg-[var(--bg-elevated)]/70 border border-[var(--border-default)] rounded-[2px]">
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                    层终点标记 (★)
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] leading-snug">
                    勾选后标记金色星标并视为本层出口
                  </div>
                </div>
                <ToggleSwitch
                  id="studio-ins-zone-end"
                  checked={selectedNode.zone_end}
                  accent="yellow"
                  ariaLabel="层终点标记"
                  onChange={(v) => updateSelectedNode({ zone_end: v })}
                />
              </div>

              {/* Stage ID & Search */}
              <div className="flex flex-col gap-2">
                <Field label="关卡 ID (stage_id)" hint="留空随机" htmlFor="studio-ins-stage">
                  <Input
                    id="studio-ins-stage"
                    mono
                    compact
                    value={selectedNode.stage}
                    onChange={(e) => updateSelectedNode({ stage: e.target.value })}
                    placeholder="如 ro5_n_1_2 或留空随机"
                  />
                </Field>

                <div className="flex gap-1.5">
                  <Input
                    compact
                    value={stageQuery}
                    onChange={(e) => setStageQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSearchStages();
                    }}
                    placeholder={`搜索 ${pack.theme} 关卡名或 ID...`}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={stageSearching}
                    onClick={() => void handleSearchStages()}
                  >
                    <Search size={12} />
                    查关
                  </Button>
                </div>

                <div className="max-h-[126px] overflow-y-auto ak-scroll border border-[var(--border-default)] bg-[var(--bg-inset)] rounded-[2px] divide-y divide-[var(--border-subtle)]">
                  {stageResults.length > 0 ? (
                    stageResults.map((st) => (
                      <button
                        key={st.stage_id}
                        type="button"
                        onClick={() => {
                          updateSelectedNode({ stage: st.stage_id });
                          toast(`已填入关卡: ${st.stage_id}`, "ok");
                        }}
                        className="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <span className="text-[11.5px] text-[var(--text-primary)] truncate">
                          <strong>{st.code ? `${st.code} ` : ""}</strong>
                          {st.name}
                          {st.is_boss && (
                            <Badge tone="crimson" className="ml-1.5">
                              BOSS
                            </Badge>
                          )}
                          {!st.is_boss && st.kind === "elite" && (
                            <Badge tone="amber" className="ml-1.5">
                              紧急
                            </Badge>
                          )}
                        </span>
                        <span className="ak-mono text-[10px] text-[var(--text-dim)] shrink-0">
                          {st.stage_id}
                        </span>
                      </button>
                    ))
                  ) : (
                    <div className="px-2.5 py-3 text-center text-[11px] text-[var(--text-dim)]">
                      {stageSearchedOnce
                        ? "未找到匹配关卡"
                        : "输入关键词或点击「查关」一键填入 stage_id"}
                    </div>
                  )}
                </div>
              </div>

              {/* Extended Node Config: Instant Clear, Custom Rewards, S3 Story, S5 Custom Level */}
              <NodeExtendedConfigEditor
                node={selectedNode}
                theme={pack.theme}
                endings={packEndings}
                stories={storiesPicker}
                levels={levelsPicker}
                onChange={updateSelectedNode}
              />

              {/* Clean Outgoing Edge Chips */}
              <div className="flex flex-col gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    出边列表 (Outgoing Edges)
                  </span>
                  <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                    {selectedNode.next.length} 条
                  </span>
                </div>
                {selectedNode.next.length === 0 ? (
                  <div className="text-[11px] text-[var(--text-dim)] py-1.5 px-2 bg-[var(--bg-inset)]/60 border border-dashed border-[var(--border-default)] rounded-[2px]">
                    暂无出边，点击「连线模式」连接下一节点
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {selectedNode.next.map((tid) => (
                      <span
                        key={tid}
                        className="ak-mono inline-flex items-center gap-1.5 pl-2 pr-1 py-0.5 text-[11.5px] bg-[var(--bg-elevated)] border border-[var(--accent-cyan-border)] text-[var(--text-primary)] rounded-[2px]"
                      >
                        <span className="text-[var(--accent-yellow)] endfield:text-[var(--text-primary)] font-semibold">
                          {selectedNode.id}
                        </span>
                        <span className="text-[var(--accent-cyan)]">→</span>
                        <span>{tid}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveEdge(tid)}
                          title={`删除连线 ${selectedNode.id} → ${tid}`}
                          className="p-0.5 text-[var(--text-dim)] hover:text-[var(--accent-crimson)] cursor-pointer"
                        >
                          <X size={11} />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </Panel>
        </div>
      ) : (
        /* Mode 2: Full-Pane Endless / Seed / Chaos Rules & 20-Node 4-Branch Tech Tree */
        <MapRulesTechPanel
          rules={rules}
          rulesHooksActive={rulesHooksActive}
          rulesSaving={rulesSaving}
          packs={packs}
          techNodes={techNodes}
          techTotal={techTotal}
          techLoading={techLoading}
          onChangeRules={(patch) => setRules((prev) => ({ ...prev, ...patch }))}
          onSaveRules={() => void handleSaveRules()}
          onRefreshRules={() => void loadRules(false)}
          onToggleTech={(nid, en) => void handleToggleTech(nid, en)}
          onSetAllTech={(en) => void handleSetAllTech(en)}
          onRefreshTech={() => void loadTechTree(false)}
        />
      )}
    </div>
  );
}
