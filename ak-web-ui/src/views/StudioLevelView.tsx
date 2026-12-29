/* ArknightsCS Web GM — S5 Visual Level Editor & Simulator Bridge (3-Pane Tactical Workbench) */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  Download,
  FileCode2,
  FileJson,
  Layers,
  Plus,
  Radio,
  Save,
  SlidersHorizontal,
  Trash2,
  Upload,
  Waypoints,
} from "lucide-react";
import { Badge, Button } from "../components";
import { api, downloadJson, readFileAsText, safeNum } from "../api/client";
import { useApp } from "../store/appStore";
import {
  TILE_ORDER,
  buildArksimV2,
  buildLevelPayload,
  buildSimSchedule,
  cloneLevel,
  createStarterLevel,
  resizeLevelGrid,
  slugFromFilename,
  validateSpawnLimits,
} from "./level/levelModel";
import { ToolDock } from "./level/ToolDock";
import { TacticalCanvas } from "./level/TacticalCanvas";
import { MetadataDrawer } from "./level/MetadataDrawer";
import { InspectorRoutesTab } from "./level/InspectorRoutesTab";
import { InspectorWavesTab } from "./level/InspectorWavesTab";
import { InspectorDeployTab } from "./level/InspectorDeployTab";
import type {
  AkLevel,
  AkLevelSummary,
  AkRoute,
  AkSpawn,
  EditorMode,
  EnemyCatalogItem,
  InspectorTab,
  LevelBinding,
  SimulatorBridgeConfig,
  TileKey,
} from "./level/types";

export default function StudioLevelView() {
  const { theme, toast, setViewDirty, refreshTick } = useApp();
  const isLight = theme === "endfield-light";

  // Core level state
  const [levels, setLevels] = useState<AkLevelSummary[]>([]);
  const [bindings, setBindings] = useState<LevelBinding[]>([]);
  const [level, setLevel] = useState<AkLevel>(() => createStarterLevel());
  const [originalId, setOriginalId] = useState<string>("");
  const [dirty, setDirty] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [loadingLevels, setLoadingLevels] = useState<boolean>(true);

  // Workbench UI state
  const [mode, setMode] = useState<EditorMode>("paint");
  const [activeTile, setActiveTile] = useState<TileKey>("tile_road");
  const [selectedRouteIdx, setSelectedRouteIdx] = useState<number>(0);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("routes");
  const [metaOpen, setMetaOpen] = useState<boolean>(false);
  const [ioMenuOpen, setIoMenuOpen] = useState<boolean>(false);

  // Enemy catalog cache (powers accurate move_speed & BOSS ring in 2D sim)
  const [enemyCache, setEnemyCache] = useState<Record<string, EnemyCatalogItem>>({});

  // 2D wave simulation state
  const [simTime, setSimTime] = useState<number>(0);
  const [simPlaying, setSimPlaying] = useState<boolean>(false);
  const [simSpeed, setSimSpeed] = useState<number>(1);

  // Simulator Bridge state (arksim-v2)
  const [simConfig, setSimConfig] = useState<SimulatorBridgeConfig>({
    simulator_host: "127.0.0.1:5173",
    use_https: false,
    export_dir: "",
    notes: "",
  });
  const [simStatus, setSimStatus] = useState<{
    online: boolean | null;
    latencyMs: number | null;
    label: string;
  }>({ online: null, latencyMs: null, label: "未探测" });
  const [simResult, setSimResult] = useState<{ text: string; isErr: boolean } | null>(null);

  // Refs for clean async guards, file inputs, and RAF loop
  const ioMenuRef = useRef<HTMLDivElement>(null);
  const levelSelectRef = useRef<HTMLSelectElement>(null);
  const aklevelInputRef = useRef<HTMLInputElement>(null);
  const officialInputRef = useRef<HTMLInputElement>(null);
  const arksimInputRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef<boolean>(dirty);
  const originalIdRef = useRef<string>(originalId);
  const levelIdRef = useRef<string>(level.id);
  const simSpeedRef = useRef<number>(simSpeed);
  const simTimeRef = useRef<number>(simTime);
  const didInitialLoadRef = useRef<boolean>(false);
  const draftRevRef = useRef<number>(0);

  dirtyRef.current = dirty;
  originalIdRef.current = originalId;
  levelIdRef.current = level.id;
  simSpeedRef.current = simSpeed;
  simTimeRef.current = simTime;

  // Sync dirty indicator with global AppStore
  useEffect(() => {
    setViewDirty("studio-level", dirty);
  }, [dirty, setViewDirty]);

  useEffect(() => {
    return () => {
      setViewDirty("studio-level", false);
    };
  }, [setViewDirty]);

  // Close I/O dropdown on outside click
  useEffect(() => {
    if (!ioMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (ioMenuRef.current && !ioMenuRef.current.contains(e.target as Node)) {
        setIoMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [ioMenuOpen]);

  // Build 2D wave simulation schedule
  const simSchedule = useMemo(() => buildSimSchedule(level, enemyCache), [level, enemyCache]);
  const simMaxTRef = useRef<number>(simSchedule.maxT);
  simMaxTRef.current = simSchedule.maxT;

  useEffect(() => {
    setSimTime((prev) => (prev > simSchedule.maxT ? simSchedule.maxT : prev));
  }, [simSchedule.maxT]);

  // Smooth RAF playback loop
  useEffect(() => {
    if (!simPlaying) return;
    let rafId = 0;
    let lastTs = 0;

    const step = (ts: number) => {
      if (!lastTs) lastTs = ts;
      const dt = Math.min(0.15, (ts - lastTs) / 1000);
      lastTs = ts;
      const next = simTimeRef.current + dt * simSpeedRef.current;
      const maxT = simMaxTRef.current;
      if (next >= maxT) {
        simTimeRef.current = maxT;
        setSimTime(maxT);
        setSimPlaying(false);
        return;
      }
      simTimeRef.current = next;
      setSimTime(next);
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [simPlaying]);

  // Keyboard shortcuts (1-9 tile brushes, P paint, R route, Space play/pause)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key >= "1" && e.key <= "9") {
        const idx = Number(e.key) - 1;
        if (TILE_ORDER[idx]) {
          setActiveTile(TILE_ORDER[idx]);
          setMode("paint");
        }
        return;
      }
      if (e.key === "p" || e.key === "P") {
        setMode("paint");
        return;
      }
      if (e.key === "r" || e.key === "R") {
        setMode("route");
        return;
      }
      if (e.key === " ") {
        e.preventDefault();
        setSimPlaying((playing) => {
          if (playing) return false;
          if (simTimeRef.current >= simMaxTRef.current) {
            simTimeRef.current = 0;
            setSimTime(0);
          }
          return true;
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Load simulator bridge config
  const loadSimConfig = useCallback(async (silent = true) => {
    try {
      const data = await api<any>("/api/admin/studio/simulator/config");
      const cfg = data.config || data || {};
      setSimConfig({
        simulator_host: String(cfg.simulator_host || cfg.host || ""),
        use_https: Boolean(cfg.use_https),
        export_dir: String(cfg.export_dir || ""),
        notes: String(cfg.notes || ""),
      });
    } catch (e) {
      if (!silent) {
        toast(`加载模拟器联动配置失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    }
  }, [toast]);

  const loadBindings = useCallback(async () => {
    try {
      const bData = await api<any>("/api/admin/studio/levels/bindings");
      setBindings(Array.isArray(bData) ? bData : bData.bindings || bData.level_bindings || []);
    } catch {
      // Keep existing bindings if endpoint unavailable
    }
  }, []);

  // Select a specific level by ID
  const selectLevelById = useCallback(
    async (
      targetId: string,
      opts?: {
        silent?: boolean;
        skipConfirm?: boolean;
        listSnapshot?: AkLevelSummary[];
        expectedRev?: number;
      },
    ) => {
      if (!targetId) return;
      if (!opts?.skipConfirm && dirtyRef.current && String(targetId) !== String(originalIdRef.current)) {
        if (!window.confirm("当前关卡草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
          if (levelSelectRef.current) {
            levelSelectRef.current.value = originalIdRef.current || "";
          }
          return;
        }
      }
      const sourceList = opts?.listSnapshot ?? levels;
      let found: any = sourceList.find((x) => String(x.id) === String(targetId));
      if (!found || !Array.isArray(found.tiles)) {
        try {
          const full = await api<any>(`/api/admin/studio/levels/${encodeURIComponent(targetId)}`);
          found = full.level || full;
        } catch (e) {
          if (!opts?.silent) {
            toast(`读取关卡失败: ${e instanceof Error ? e.message : String(e)}`, "err");
          }
          return;
        }
      }
      if (opts?.expectedRev !== undefined && draftRevRef.current !== opts.expectedRev) {
        return;
      }
      draftRevRef.current += 1;
      setSimPlaying(false);
      setSimTime(0);
      const cloned = cloneLevel(found);
      setLevel(cloned);
      setOriginalId(String(cloned.id || ""));
      setDirty(false);
      setSelectedRouteIdx(0);
    },
    [levels, toast],
  );

  // Load level catalog & bindings
  const loadLevels = useCallback(
    async (opts?: {
      silent?: boolean;
      selectId?: string;
      forceReload?: boolean;
      expectedRev?: number;
    }) => {
      setLoadingLevels(true);
      try {
        const data = await api<any>("/api/admin/studio/levels");
        const list: AkLevelSummary[] = Array.isArray(data) ? data : data.levels || data.items || [];
        setLevels(list);

        if (Array.isArray(data.bindings) || Array.isArray(data.level_bindings)) {
          setBindings(data.bindings || data.level_bindings);
        } else {
          await loadBindings();
        }

        if (opts?.expectedRev !== undefined && draftRevRef.current !== opts.expectedRev) {
          return;
        }

        if (!opts?.selectId && dirtyRef.current && didInitialLoadRef.current) {
          if (!opts?.forceReload) {
            return;
          }
          if (!window.confirm("当前关卡草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
            return;
          }
        }

        const targetId =
          opts?.selectId ||
          originalIdRef.current ||
          (didInitialLoadRef.current ? levelIdRef.current : "") ||
          (list[0] && list[0].id) ||
          "";

        if (targetId) {
          const match = list.find((item) => String(item.id) === String(targetId));
          if (match) {
            if (Array.isArray(match.tiles)) {
              if (opts?.expectedRev !== undefined && draftRevRef.current !== opts.expectedRev) {
                return;
              }
              draftRevRef.current += 1;
              setSimPlaying(false);
              setSimTime(0);
              const cloned = cloneLevel(match);
              setLevel(cloned);
              setOriginalId(String(cloned.id || ""));
              setDirty(false);
              setSelectedRouteIdx(0);
            } else {
              await selectLevelById(targetId, {
                silent: true,
                skipConfirm: true,
                listSnapshot: list,
                expectedRev: opts?.expectedRev,
              });
            }
          } else if (!didInitialLoadRef.current) {
            draftRevRef.current += 1;
            setLevel(createStarterLevel());
            setOriginalId("");
            setDirty(false);
          }
        } else if (!didInitialLoadRef.current) {
          draftRevRef.current += 1;
          setLevel(createStarterLevel());
          setOriginalId("");
          setDirty(false);
        }
        didInitialLoadRef.current = true;
      } catch (e) {
        if (!didInitialLoadRef.current) {
          draftRevRef.current += 1;
          setLevel(createStarterLevel());
          setOriginalId("");
          didInitialLoadRef.current = true;
        }
        if (!opts?.silent) {
          toast(`加载关卡列表失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        }
      } finally {
        setLoadingLevels(false);
      }
    },
    [loadBindings, selectLevelById, toast],
  );

  // Initial mount & global Topbar refresh hook
  useEffect(() => {
    void loadLevels({ silent: didInitialLoadRef.current, forceReload: false });
    void loadSimConfig(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  // Unified native change listener on #studio-level-select (supports both user clicks and DOM automation)
  useEffect(() => {
    const el = levelSelectRef.current;
    if (!el) return;
    const onNativeChange = () => {
      const nextId = el.value;
      if (nextId && nextId !== originalIdRef.current) {
        void selectLevelById(nextId);
      }
    };
    el.addEventListener("change", onNativeChange);
    return () => el.removeEventListener("change", onNativeChange);
  }, [selectLevelById]);

  // Mutate level helper (marks dirty)
  const mutateLevel = useCallback((updater: (prev: AkLevel) => AkLevel) => {
    draftRevRef.current += 1;
    setLevel((prev) => updater(prev));
    setDirty(true);
  }, []);

  // Canvas cell interaction (Paint drag or Route waypoint click)
  const handleCellAction = useCallback(
    (row: number, col: number, isDrag: boolean) => {
      if (mode === "paint") {
        setLevel((prev) => {
          if (!prev.tiles[row] || prev.tiles[row][col] === undefined) return prev;
          if (prev.tiles[row][col] === activeTile) return prev;
          draftRevRef.current += 1;
          const nextTiles = prev.tiles.slice();
          const nextRow = nextTiles[row].slice();
          nextRow[col] = activeTile;
          nextTiles[row] = nextRow;
          setDirty(true);
          return { ...prev, tiles: nextTiles };
        });
        return;
      }

      if (isDrag) return;
      mutateLevel((prev) => {
        const nextRoutes = prev.routes.length
          ? prev.routes.slice()
          : [{ motion_mode: "WALK" as const, start: null, end: null, checkpoints: [] }];
        const idx = Math.max(0, Math.min(nextRoutes.length - 1, selectedRouteIdx));
        const rt = { ...nextRoutes[idx], checkpoints: nextRoutes[idx].checkpoints.slice() };
        if (!rt.start) {
          rt.start = { row, col };
        } else if (!rt.end) {
          rt.end = { row, col };
        } else {
          const last = rt.checkpoints.length ? rt.checkpoints[rt.checkpoints.length - 1] : rt.start;
          if (!last || last.row !== rt.end.row || last.col !== rt.end.col) {
            rt.checkpoints.push({ type: "MOVE", row: rt.end.row, col: rt.end.col, time: 0 });
          }
          rt.end = { row, col };
        }
        nextRoutes[idx] = rt;
        return { ...prev, routes: nextRoutes };
      });
    },
    [mode, activeTile, selectedRouteIdx, mutateLevel],
  );

  // Route mutations
  const handleAddRoute = () => {
    const newIdx = level.routes.length;
    mutateLevel((prev) => ({
      ...prev,
      routes: [
        ...prev.routes,
        {
          motion_mode: "WALK",
          start: { row: Math.min(prev.rows - 1, newIdx), col: 0 },
          end: { row: Math.min(prev.rows - 1, newIdx), col: prev.cols - 1 },
          checkpoints: [],
        },
      ],
    }));
    setSelectedRouteIdx(newIdx);
    setMode("route");
  };

  const handleDeleteRoute = () => {
    if (level.routes.length <= 1) return;
    const targetIdx = Math.max(0, Math.min(level.routes.length - 1, selectedRouteIdx));
    mutateLevel((prev) => {
      const nextRoutes = prev.routes.filter((_, i) => i !== targetIdx);
      const nextSpawns = prev.spawns.map((sp) => {
        if (sp.route_index === targetIdx) return { ...sp, route_index: 0 };
        if (sp.route_index > targetIdx) return { ...sp, route_index: sp.route_index - 1 };
        return sp;
      });
      return { ...prev, routes: nextRoutes, spawns: nextSpawns };
    });
    setSelectedRouteIdx(Math.max(0, targetIdx - 1));
  };

  const handleClearWaypoints = () => {
    const targetIdx = Math.max(0, Math.min(level.routes.length - 1, selectedRouteIdx));
    mutateLevel((prev) => ({
      ...prev,
      routes: prev.routes.map((rt, i) =>
        i === targetIdx ? { ...rt, start: null, end: null, checkpoints: [] } : rt,
      ),
    }));
  };

  const handleUpdateRoute = (idx: number, updater: (rt: AkRoute) => AkRoute) => {
    mutateLevel((prev) => ({
      ...prev,
      routes: prev.routes.map((rt, i) => (i === idx ? updater(rt) : rt)),
    }));
  };

  // Wave / Spawn mutations
  const handleCacheEnemies = useCallback((items: EnemyCatalogItem[]) => {
    setEnemyCache((prev) => {
      const next = { ...prev };
      items.forEach((en) => {
        const eid = String(en.enemy_id || en.id || en.key || "");
        if (eid) next[eid] = en;
      });
      return next;
    });
  }, []);

  const handleAddSpawn = (enemyId: string) => {
    mutateLevel((prev) => {
      const lastAt = prev.spawns.length ? Math.max(...prev.spawns.map((s) => safeNum(s.at, 0))) : 0;
      const newSpawn: AkSpawn = {
        id: `sp_${String(prev.spawns.length + 1).padStart(2, "0")}`,
        wave: prev.spawns.length ? prev.spawns[prev.spawns.length - 1].wave : 0,
        at: Number((lastAt + 3).toFixed(1)),
        enemy_id: enemyId,
        count: 3,
        interval: 2.0,
        route_index: Math.max(0, Math.min(prev.routes.length - 1, selectedRouteIdx)),
        mods: { hp_mult: 1.0, atk_mult: 1.0, def_mult: 1.0, ms_mult: 1.0 },
      };
      return { ...prev, spawns: [...prev.spawns, newSpawn] };
    });
    toast(`已加入波次: ${enemyId}`, "ok");
  };

  const handleUpdateSpawn = (idx: number, updater: (sp: AkSpawn) => AkSpawn) => {
    mutateLevel((prev) => ({
      ...prev,
      spawns: prev.spawns.map((sp, i) => (i === idx ? updater(sp) : sp)),
    }));
  };

  const handleDeleteSpawn = (idx: number) => {
    mutateLevel((prev) => ({
      ...prev,
      spawns: prev.spawns.filter((_, i) => i !== idx),
    }));
  };

  // Level CRUD actions
  const handleNewLevel = () => {
    if (dirty && !window.confirm("当前关卡有未保存修改，新建草稿将丢弃未保存内容，是否继续？")) {
      return;
    }
    draftRevRef.current += 1;
    setSimPlaying(false);
    setSimTime(0);
    setLevel(createStarterLevel());
    setOriginalId("");
    setDirty(true);
    setSelectedRouteIdx(0);
    setMetaOpen(true);
    toast("已新建空白自定义关卡草稿", "info");
  };

  const handleSaveLevel = async () => {
    const spawnCheck = validateSpawnLimits(level.spawns);
    if (spawnCheck.error) {
      toast(`保存校验失败：${spawnCheck.error}`, "err");
      return;
    }
    const payload = buildLevelPayload(level);
    const idStr = String(payload.id || "").trim();
    if (!idStr) {
      setMetaOpen(true);
      toast("请填写关卡 ID (id)", "err");
      return;
    }
    if (
      idStr !== originalId &&
      levels.some((x) => String(x.id) === idStr && !(x.builtin ?? x.is_builtin))
    ) {
      if (!window.confirm(`服务器上已存在同 ID 自定义关卡 "${idStr}"，是否覆盖？`)) {
        return;
      }
    }
    const savedRev = draftRevRef.current;
    setSaving(true);
    try {
      const res = await api<any>("/api/admin/studio/levels", { method: "POST", body: payload });
      const savedId = String((res.level && res.level.id) || res.id || idStr);
      setOriginalId(savedId);
      toast(`已保存自定义关卡: ${savedId}`, "ok");
      if (draftRevRef.current === savedRev) {
        setDirty(false);
        await loadLevels({
          silent: true,
          selectId: savedId,
          forceReload: true,
          expectedRev: savedRev,
        });
      } else {
        await loadLevels({ silent: true, forceReload: false, expectedRev: savedRev });
      }
    } catch (e) {
      toast(`保存关卡失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSaving(false);
    }
  };

  // originalId-safe delete guard & persisted-only operation guard (T4-P1-8)
  const curIdTrimmed = String(level.id || "").trim();
  const isPersistedClean = Boolean(!dirty && originalId && curIdTrimmed === originalId);
  const persistedGuardReason = !originalId
    ? "当前关卡草稿尚未保存，请先点击「保存关卡」"
    : dirty
      ? "当前关卡存在未保存修改，请先点击「保存关卡」后再执行"
      : curIdTrimmed !== originalId
        ? `关卡 ID 已修改（原持久化对象为 ${originalId}），请先保存或恢复原 ID`
        : "";
  const canDelete = Boolean(originalId && !level.builtin && curIdTrimmed === originalId);
  const deleteTitle = level.builtin
    ? "内置关卡不可删除，可修改 ID 后另存为自制关卡"
    : !originalId
      ? "未保存的关卡草稿不可删除"
      : curIdTrimmed !== originalId
        ? `ID 已修改（原持久化对象为 ${originalId}），恢复原 ID 后方可删除`
        : `删除当前自定义关卡 (${originalId})`;

  const handleDeleteLevel = async () => {
    if (!canDelete || !originalId) {
      toast(deleteTitle, "err");
      return;
    }
    if (!window.confirm(`确定永久删除自定义关卡 "${originalId}" 吗？`)) {
      return;
    }
    try {
      await api(`/api/admin/studio/levels/${encodeURIComponent(originalId)}`, { method: "DELETE" });
      toast(`已删除自定义关卡: ${originalId}`, "ok");
      draftRevRef.current += 1;
      setSimPlaying(false);
      setSimTime(0);
      setOriginalId("");
      setDirty(false);
      didInitialLoadRef.current = false;
      await loadLevels({ silent: true, selectId: "", forceReload: true });
    } catch (e) {
      toast(`删除关卡失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  // Import / Export actions
  const handleExportAklevel = () => {
    const payload = buildLevelPayload(level);
    downloadJson(`${String(payload.id || "custom_level")}.aklevel.json`, payload);
    setIoMenuOpen(false);
  };

  const handleImportAklevelFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      const parsed = JSON.parse(text || "{}");
      const cloned = cloneLevel(parsed);
      const spawnCheck = validateSpawnLimits(cloned.spawns);
      if (spawnCheck.error) {
        toast(`已拒绝超大关卡导入：${spawnCheck.error}`, "err");
        return;
      }
      cloned.builtin = false;
      if (!cloned.id) cloned.id = slugFromFilename(file.name, "level");
      draftRevRef.current += 1;
      setSimPlaying(false);
      setSimTime(0);
      setLevel(cloned);
      setOriginalId("");
      setDirty(true);
      setSelectedRouteIdx(0);
      toast(`已导入 ${cloned.name}，记得点击「保存关卡」`, "ok");
    } catch (e) {
      toast(`导入 .aklevel.json 失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  const handleImportOfficialFile = async (file: File | null) => {
    if (!file) return;
    let parsed: unknown;
    try {
      const text = await readFileAsText(file);
      parsed = JSON.parse(text || "{}");
    } catch (e) {
      toast(`官服 JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      return;
    }
    const slug = slugFromFilename(file.name, "official_remix");
    try {
      const res = await api<any>("/api/admin/studio/levels/import/official", {
        method: "POST",
        body: {
          level_id: slug,
          name: file.name.replace(/\.json$/i, ""),
          level_json: parsed,
          save: false,
        },
      });
      const lvObj = res.level || res;
      const cloned = cloneLevel(lvObj);
      const spawnCheck = validateSpawnLimits(cloned.spawns);
      if (spawnCheck.error) {
        toast(`已拒绝超大官服关卡导入：${spawnCheck.error}`, "err");
        return;
      }
      cloned.builtin = false;
      draftRevRef.current += 1;
      setSimPlaying(false);
      setSimTime(0);
      setLevel(cloned);
      setOriginalId("");
      setDirty(true);
      setSelectedRouteIdx(0);
      toast(`已解析官服关卡到编辑器草稿 (${cloned.id})，请检查 ID 后点击「保存关卡」`, "ok");
    } catch (e) {
      toast(`导入官服关卡失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  const handleExportOfficial = async () => {
    setIoMenuOpen(false);
    if (!isPersistedClean) {
      toast(persistedGuardReason || "请先保存当前关卡草稿后再编译导出", "warn");
      return;
    }
    const targetId = originalId;
    try {
      const res = await api<any>(`/api/admin/studio/levels/${encodeURIComponent(targetId)}/compile`);
      const out = res.level_json || res.level_data || res.compiled || res;
      downloadJson(`${targetId}.level.json`, out);
    } catch (e) {
      toast(`导出官方 LevelData 失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  // Carrier Binding actions (T4-P1-8: persisted-clean only + independent bindings refresh)
  const handleBindCarrier = async (stageId: string) => {
    if (!isPersistedClean) {
      toast(persistedGuardReason || "请先保存当前关卡草稿后再挂载实机载体关", "warn");
      return;
    }
    const targetId = originalId;
    try {
      await api(`/api/admin/studio/levels/${encodeURIComponent(targetId)}/bind`, {
        method: "POST",
        body: { stage_id: stageId },
      });
      toast(`已挂载 ${targetId} 到实机载体关 ${stageId}`, "ok");
      await loadBindings();
    } catch (e) {
      toast(`挂载载体失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  const handleUnbindCarrier = async (stageId: string) => {
    if (!stageId) return;
    try {
      await api(`/api/admin/studio/levels/bindings/${encodeURIComponent(stageId)}`, {
        method: "DELETE",
      });
      toast(`已解绑载体关: ${stageId}`, "ok");
      await loadBindings();
    } catch (e) {
      toast(`解绑失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  // Simulator Bridge (arksim-v2) actions
  const fetchArksimV2 = async (): Promise<Record<string, unknown>> => {
    const isPersistedClean = Boolean(
      level.id.trim() && !dirty && originalId && level.id.trim() === originalId,
    );
    if (isPersistedClean) {
      try {
        return await api<Record<string, unknown>>(
          `/api/admin/studio/levels/${encodeURIComponent(level.id.trim())}/export/arksim-v2`,
        );
      } catch {
        // Fallback to local clean-room builder
      }
    }
    return buildArksimV2(level);
  };

  const handleSaveSimConfig = async () => {
    const body = {
      simulator_host: simConfig.simulator_host.trim(),
      use_https: simConfig.use_https,
      export_dir: simConfig.export_dir.trim(),
      notes: simConfig.notes.trim(),
    };
    try {
      const res = await api<any>("/api/admin/studio/simulator/config", { method: "POST", body });
      if (res.config) {
        setSimConfig({
          simulator_host: String(res.config.simulator_host || body.simulator_host),
          use_https: Boolean(res.config.use_https),
          export_dir: String(res.config.export_dir || ""),
          notes: String(res.config.notes || ""),
        });
      }
      toast("已保存外部模拟器联动配置", "ok");
      setSimResult({
        text: `已保存配置: ${body.simulator_host || "(未填主机)"} | 目录: ${body.export_dir || "(默认)"}`,
        isErr: false,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      toast(`保存联动配置失败: ${msg}`, "err");
      setSimResult({ text: `保存失败: ${msg}`, isErr: true });
    }
  };

  const handleProbeSim = async () => {
    try {
      const res = await api<any>("/api/admin/studio/simulator/probe", {
        method: "POST",
        body: {
          simulator_host: simConfig.simulator_host.trim(),
          use_https: simConfig.use_https,
        },
      });
      const online = Boolean(res.online ?? res.reachable ?? res.ok);
      const latency = res.latency_ms ?? res.latencyMs ?? res.ms ?? null;
      const msStr = latency != null ? ` · ${Math.round(Number(latency))}ms` : "";
      setSimStatus({
        online,
        latencyMs: latency != null ? Number(latency) : null,
        label: online ? `在线${msStr}` : "离线",
      });
      const detail = res.message || res.detail || res.error || (online ? "连接正常" : "目标不可达");
      setSimResult({
        text: `探测结果: ${online ? "在线" : "离线"}${latency != null ? ` (${Math.round(Number(latency))}ms)` : ""} — ${detail}`,
        isErr: !online,
      });
      toast(
        online
          ? `模拟器在线${latency != null ? ` (${Math.round(Number(latency))}ms)` : ""}`
          : `模拟器离线: ${detail}`,
        online ? "ok" : "err",
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSimStatus({ online: false, latencyMs: null, label: "离线" });
      setSimResult({ text: `探测失败: ${msg}`, isErr: true });
      toast(`探测连接失败: ${msg}`, "err");
    }
  };

  const handleOpenExternalSim = () => {
    const slashes = "/".repeat(2);
    const sep = `:${slashes}`;
    let raw = simConfig.simulator_host.trim();
    const sepIdx = raw.indexOf(sep);
    if (sepIdx >= 0) raw = raw.slice(sepIdx + sep.length);
    const cleanHost = raw.replace(/^\/+|\/+$/g, "");
    if (!cleanHost) {
      toast("请先填写 simulator_host（例如 127.0.0.1:5173）", "err");
      return;
    }
    if (cleanHost.includes("@") || /\s/.test(cleanHost)) {
      toast("simulator_host 格式非法（禁止包含 @ 或空白字符）", "err");
      return;
    }
    const proto = `${simConfig.use_https ? "https" : "http"}:`;
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(`${proto}${slashes}${cleanHost}`);
      if (!parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
        throw new Error("Invalid host");
      }
    } catch {
      toast(`无效的模拟器地址: ${cleanHost}`, "err");
      return;
    }
    window.open(parsedUrl.href, "_blank", "noopener,noreferrer");
  };

  const handleExportArksimJson = async () => {
    try {
      const out = await fetchArksimV2();
      downloadJson(`${String(out.id || "custom_level")}.arksim-v2.json`, out);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSimResult({ text: `导出 arksim-v2 JSON 失败: ${msg}`, isErr: true });
      toast(`导出 arksim-v2 失败: ${msg}`, "err");
    }
  };

  const handleCopyArksimJson = async () => {
    let out: Record<string, unknown>;
    try {
      out = await fetchArksimV2();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSimResult({ text: `生成 arksim-v2 JSON 失败: ${msg}`, isErr: true });
      toast(`复制 arksim-v2 失败: ${msg}`, "err");
      return;
    }
    const text = JSON.stringify(out, null, 2);
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      toast("已复制 arksim-v2 JSON 到剪贴板", "ok");
      setSimResult({
        text: `已复制 ${String(out.id || level.id)} 的 arksim-v2 JSON（${text.length} 字符）`,
        isErr: false,
      });
    } catch (e) {
      toast(`复制失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  const handleWriteToSimDir = async () => {
    if (!isPersistedClean) {
      toast(persistedGuardReason || "请先保存当前关卡草稿后再写入模拟器目录", "warn");
      return;
    }
    const targetId = originalId;
    try {
      const res = await api<any>(
        `/api/admin/studio/levels/${encodeURIComponent(targetId)}/export-to-simulator`,
        {
          method: "POST",
          body: { export_dir: simConfig.export_dir.trim() || undefined },
        },
      );
      const outPath = res.written_path || res.path || res.output_path || res.file || "";
      setSimResult({
        text: `已写入本地导出目录${outPath ? `: ${outPath}` : ""}`,
        isErr: false,
      });
      toast("已写入模拟器本地导出目录", "ok");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSimResult({ text: `写入本地导出目录失败: ${msg}`, isErr: true });
      toast(`写入失败: ${msg}`, "err");
    }
  };

  const handleImportArksimFile = async (file: File | null) => {
    if (!file) return;
    let parsed: unknown;
    try {
      const text = await readFileAsText(file);
      parsed = JSON.parse(text || "{}");
    } catch (e) {
      toast(`arksim-v2 JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      return;
    }
    const slug = slugFromFilename(file.name, "arksim_imp");
    try {
      const res = await api<any>("/api/admin/studio/levels/import/arksim-v2", {
        method: "POST",
        body: {
          level_id: slug,
          name: file.name.replace(/\.json$/i, ""),
          data: parsed,
          save: false,
        },
      });
      const lvObj = res.level || res;
      const cloned = cloneLevel(lvObj);
      const spawnCheck = validateSpawnLimits(cloned.spawns);
      if (spawnCheck.error) {
        setSimResult({ text: `已拒绝超大 arksim-v2 导入：${spawnCheck.error}`, isErr: true });
        toast(`已拒绝超大 arksim-v2 导入：${spawnCheck.error}`, "err");
        return;
      }
      cloned.builtin = false;
      draftRevRef.current += 1;
      setSimPlaying(false);
      setSimTime(0);
      setLevel(cloned);
      setOriginalId("");
      setDirty(true);
      setSelectedRouteIdx(0);
      setSimResult({
        text: `已解析 arksim-v2 关卡到编辑器草稿 (${cloned.id})，尚未写入磁盘`,
        isErr: false,
      });
      toast(`已解析 arksim-v2 关卡到编辑器草稿 (${cloned.id})，请检查 ID 后点击「保存关卡」`, "ok");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSimResult({ text: `导入 arksim-v2 失败: ${msg}`, isErr: true });
      toast(`导入 arksim-v2 失败: ${msg}`, "err");
    }
  };

  // Simulation controls
  const handleTogglePlay = () => {
    if (simPlaying) {
      setSimPlaying(false);
      return;
    }
    if (simTime >= simSchedule.maxT) {
      setSimTime(0);
      simTimeRef.current = 0;
    }
    setSimPlaying(true);
  };

  const handleResetSim = () => {
    setSimPlaying(false);
    setSimTime(0);
    simTimeRef.current = 0;
  };

  const handleScrub = useCallback((t: number) => {
    const clamped = Math.max(0, Math.min(simMaxTRef.current, Number.isFinite(t) ? t : 0));
    setSimPlaying(false);
    simTimeRef.current = clamped;
    setSimTime(clamped);
  }, []);

  const totalEnemyCount = useMemo(
    () => level.spawns.reduce((acc, s) => acc + Math.max(1, Math.round(safeNum(s.count, 1))), 0),
    [level.spawns],
  );

  const selectedSelectValue = useMemo(() => {
    const candidate = originalId || level.id;
    return levels.some((x) => String(x.id) === String(candidate)) ? candidate : "";
  }, [levels, originalId, level.id]);

  return (
    <div
      data-testid="s5-workbench"
      className="h-full min-h-0 w-full flex flex-col gap-2 overflow-hidden"
    >
      {/* Hidden File Inputs for Imports */}
      <input
        ref={aklevelInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={(e) => {
          void handleImportAklevelFile(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />
      <input
        ref={officialInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={(e) => {
          void handleImportOfficialFile(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />
      <input
        ref={arksimInputRef}
        type="file"
        accept=".json"
        className="hidden"
        onChange={(e) => {
          void handleImportArksimFile(e.target.files?.[0] ?? null);
          e.target.value = "";
        }}
      />

      {/* 1. Compact Command Header Bar (44px) */}
      <header
        data-testid="s5-command-bar"
        className="h-[44px] shrink-0 ak-panel px-2.5 flex items-center justify-between gap-2 relative z-30"
      >
        {/* Left: Emblem + Level Selector + Status Badges */}
        <div className="flex items-center gap-2 min-w-0">
          <span className="ak-mono text-[10px] font-bold tracking-[0.14em] px-1.5 py-1 bg-[var(--active-bg)] text-[var(--active-sub)] border border-[var(--border-strong)] rounded-[2px] shrink-0 endfield:bg-[#0e1116] endfield:text-[#ffe600]">
            S5 // LEVEL
          </span>

          <select
            ref={levelSelectRef}
            id="studio-level-select"
            data-testid="s5-level-select"
            aria-label="选择关卡模板或自制关卡"
            value={selectedSelectValue}
            disabled={loadingLevels && levels.length === 0}
            onChange={() => {
              /* handled once by unified native change listener */
            }}
            className="ak-select ak-select-sm ak-mono w-[340px] sm:w-[372px] xl:w-[396px] shrink-0"
          >
            {levels.length === 0 ? (
              <option value="">{loadingLevels ? "加载关卡中..." : "(未保存草稿)"}</option>
            ) : (
              <>
                {!selectedSelectValue && (
                  <option value="">[草稿] {level.name} ({level.id || "unsaved"})</option>
                )}
                {levels.map((item) => {
                  const isBuiltin = Boolean(item.builtin ?? item.is_builtin);
                  const id = String(item.id || "");
                  return (
                    <option key={id} value={id}>
                      {isBuiltin ? "[内置]" : "[自制]"} {item.name || id} ({id})
                    </option>
                  );
                })}
              </>
            )}
          </select>

          <Badge tone={level.builtin ? "amber" : "cyan"} className="shrink-0">
            <span id="studio-level-mode-tag">{level.builtin ? "内置模板" : "自制草稿"}</span>
          </Badge>

          {dirty && (
            <Badge tone="yellow" className="shrink-0">
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              未保存
            </Badge>
          )}

          <span
            id="studio-level-stats-tag"
            data-testid="s5-stats-pill"
            className="hidden xl:inline-flex items-center ak-mono text-[10.5px] text-[var(--text-muted)] px-2 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] shrink-0"
          >
            {level.rows}×{level.cols} · {level.routes.length} 路线 · {totalEnemyCount} 敌
          </span>
        </div>

        {/* Right: Metadata Toggle + I/O Menu + New / Save / Delete */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            data-testid="s5-meta-toggle"
            variant={metaOpen ? "cyan" : "secondary"}
            size="sm"
            onClick={() => setMetaOpen((v) => !v)}
            title="展开或收起关卡元数据与高级战斗参数"
          >
            <SlidersHorizontal size={12} />
            <span>参数</span>
          </Button>

          {/* Import / Export Dropdown Menu */}
          <div ref={ioMenuRef} className="relative">
            <Button
              data-testid="s5-io-menu-btn"
              variant="secondary"
              size="sm"
              onClick={() => setIoMenuOpen((v) => !v)}
            >
              <FileJson size={12} />
              <span>导入/导出</span>
              <ChevronDown size={11} />
            </Button>

            {ioMenuOpen && (
              <div
                data-testid="s5-io-menu"
                className="absolute right-0 top-[34px] z-50 w-[228px] ak-panel ak-reticle p-1.5 shadow-xl flex flex-col gap-0.5"
              >
                <div className="ak-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--text-dim)] px-2 py-1">
                  STUDIO FORMAT (.aklevel)
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIoMenuOpen(false);
                    aklevelInputRef.current?.click();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[2px] cursor-pointer text-left"
                >
                  <Upload size={12} className="text-[var(--accent-cyan)]" />
                  <span>导入 .aklevel.json</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportAklevel}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[2px] cursor-pointer text-left"
                >
                  <Download size={12} className="text-[var(--accent-cyan)]" />
                  <span>导出 .aklevel.json</span>
                </button>

                <div className="h-[1px] bg-[var(--border-subtle)] my-1" />
                <div className="ak-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--text-dim)] px-2 py-1">
                  OFFICIAL LEVELDATA
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setIoMenuOpen(false);
                    officialInputRef.current?.click();
                  }}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[2px] cursor-pointer text-left"
                >
                  <FileCode2 size={12} className="text-[var(--accent-yellow)] endfield:text-[#7c6500]" />
                  <span>导入官服 level_*.json（草稿）</span>
                </button>
                <button
                  type="button"
                  disabled={!isPersistedClean}
                  title={!isPersistedClean ? persistedGuardReason : "编译并导出已保存的官服 LevelData"}
                  onClick={() => void handleExportOfficial()}
                  className="w-full flex items-center gap-2 px-2 py-1.5 text-[12px] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed rounded-[2px] cursor-pointer text-left"
                >
                  <Download size={12} className="text-[var(--accent-emerald)]" />
                  <span>编译导出官服 LevelData</span>
                </button>
              </div>
            )}
          </div>

          <Button
            id="btn-studio-level-new"
            data-testid="s5-new-btn"
            variant="secondary"
            size="sm"
            onClick={handleNewLevel}
          >
            <Plus size={12} />
            <span>新建</span>
          </Button>

          <Button
            id="btn-studio-level-save"
            data-testid="s5-save-btn"
            variant="primary"
            size="sm"
            chamfer
            loading={saving}
            onClick={() => void handleSaveLevel()}
          >
            <Save size={12} />
            <span>保存关卡</span>
          </Button>

          <Button
            id="btn-studio-level-delete"
            data-testid="s5-delete-btn"
            variant="danger"
            size="sm"
            disabled={!canDelete}
            title={deleteTitle}
            onClick={() => void handleDeleteLevel()}
          >
            <Trash2 size={12} />
            <span>删除</span>
          </Button>
        </div>
      </header>

      {/* Collapsible Metadata & Options Drawer */}
      {metaOpen && (
        <MetadataDrawer
          level={level}
          originalId={originalId}
          onUpdate={mutateLevel}
          onClose={() => setMetaOpen(false)}
        />
      )}

      {/* 2. 3-Pane Tactical Level Workbench (Fits cleanly above the fold at 1440x860!) */}
      <div className="flex-1 min-h-0 flex items-stretch gap-2.5 overflow-hidden">
        {/* Left Pane: Slim Vertical Tool Dock (116px) */}
        <ToolDock
          mode={mode}
          onModeChange={setMode}
          activeTile={activeTile}
          onSelectTile={setActiveTile}
          rows={level.rows}
          cols={level.cols}
          isLight={isLight}
          onResizeGrid={(r, c) => {
            mutateLevel((prev) => resizeLevelGrid(prev, r, c));
            toast(`已调整地图尺寸为 ${r}×${c}`, "ok");
          }}
        />

        {/* Center Pane: Dominant Tactical Stage Canvas + Embedded Wave Timeline Player */}
        <TacticalCanvas
          level={level}
          mode={mode}
          activeTile={activeTile}
          selectedRouteIdx={selectedRouteIdx}
          isLight={isLight}
          simSchedule={simSchedule}
          simTime={simTime}
          simPlaying={simPlaying}
          simSpeed={simSpeed}
          onCellAction={handleCellAction}
          onTogglePlay={handleTogglePlay}
          onResetSim={handleResetSim}
          onSpeedChange={setSimSpeed}
          onScrub={handleScrub}
        />

        {/* Right Pane: Tabbed Tactical Inspector (356px–372px) */}
        <aside
          data-testid="s5-inspector"
          className="w-[356px] xl:w-[372px] shrink-0 h-full ak-panel flex flex-col overflow-hidden"
          aria-label="关卡战术检视器"
        >
          {/* 3-Tab Header */}
          <div
            data-testid="s5-inspector-tabs"
            className="grid grid-cols-3 border-b border-[var(--border-default)] bg-[var(--bg-elevated)] shrink-0"
            role="tablist"
          >
            {(
              [
                {
                  id: "routes" as const,
                  label: "路线",
                  badge: level.routes.length,
                  icon: Waypoints,
                },
                {
                  id: "waves" as const,
                  label: "波次",
                  badge: level.spawns.length,
                  icon: Layers,
                },
                {
                  id: "deploy" as const,
                  label: "实机与模拟",
                  badge: bindings.length > 0 ? bindings.length : null,
                  icon: Radio,
                },
              ] as const
            ).map((tab) => {
              const active = inspectorTab === tab.id;
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`s5-tab-${tab.id}`}
                  onClick={() => setInspectorTab(tab.id)}
                  className={`relative h-[36px] px-2 flex items-center justify-center gap-1.5 text-[11.5px] border-r last:border-r-0 border-[var(--border-subtle)] transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--active-bg)] text-[var(--active-text)] font-semibold"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {active && (
                    <span className="absolute left-0 right-0 bottom-0 h-[2.5px] bg-[var(--active-bar)]" />
                  )}
                  <Icon
                    size={12}
                    className={active ? "text-[var(--active-sub)]" : "opacity-75"}
                  />
                  <span className="truncate">{tab.label}</span>
                  {tab.badge !== null && (
                    <span
                      className={`ak-mono text-[9.5px] px-1 rounded-[1px] leading-tight ${
                        active
                          ? "bg-[var(--active-bar)] text-[#090a0d] font-bold"
                          : "bg-[var(--bg-inset)] text-[var(--text-dim)]"
                      }`}
                    >
                      {tab.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Scrollable Tab Body */}
          <div className="flex-1 min-h-0 overflow-y-auto ak-scroll">
            {inspectorTab === "routes" && (
              <InspectorRoutesTab
                level={level}
                selectedRouteIdx={selectedRouteIdx}
                isLight={isLight}
                enemyCache={enemyCache}
                onSelectRoute={setSelectedRouteIdx}
                onAddRoute={handleAddRoute}
                onDeleteRoute={handleDeleteRoute}
                onClearWaypoints={handleClearWaypoints}
                onUpdateRoute={handleUpdateRoute}
                onJumpToWaves={() => setInspectorTab("waves")}
              />
            )}

            {inspectorTab === "waves" && (
              <InspectorWavesTab
                level={level}
                selectedRouteIdx={selectedRouteIdx}
                enemyCache={enemyCache}
                onCacheEnemies={handleCacheEnemies}
                onAddSpawn={handleAddSpawn}
                onUpdateSpawn={handleUpdateSpawn}
                onDeleteSpawn={handleDeleteSpawn}
              />
            )}

            {inspectorTab === "deploy" && (
              <InspectorDeployTab
                level={level}
                isPersistedClean={isPersistedClean}
                persistedGuardReason={persistedGuardReason}
                bindings={bindings}
                simConfig={simConfig}
                simStatus={simStatus}
                simResult={simResult}
                onBindCarrier={handleBindCarrier}
                onUnbindCarrier={handleUnbindCarrier}
                onSimConfigChange={(patch) => setSimConfig((prev) => ({ ...prev, ...patch }))}
                onSaveSimConfig={handleSaveSimConfig}
                onProbeSim={handleProbeSim}
                onExportArksimJson={handleExportArksimJson}
                onCopyArksimJson={handleCopyArksimJson}
                onImportArksimTrigger={() => arksimInputRef.current?.click()}
                onWriteToSimDir={handleWriteToSimDir}
                onOpenExternalSim={handleOpenExternalSim}
              />
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
