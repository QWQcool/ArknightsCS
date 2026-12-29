import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Copy,
  Download,
  Film,
  Network,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  Wifi,
} from "lucide-react";
import {
  api,
  clampStars,
  fmtBytes,
  fmtNum,
  fmtTime,
  normalizeStars,
  qp,
  safeNum,
} from "../api/client";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  Input,
  OperatorClassIcon,
  PageHeader,
  Panel,
  Textarea,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";

interface OpModParams {
  hp_mult: number;
  atk_mult: number;
  def_mult: number;
  res_add: number;
  cost_delta: number;
  block_add: number;
  atk_speed_add: number;
  respawn_mult: number;
  sp_cost_mult: number;
  init_sp_add: number;
  note: string;
  name?: string;
  [key: string]: unknown;
}

const DEFAULT_OPMOD: OpModParams = {
  hp_mult: 1,
  atk_mult: 1,
  def_mult: 1,
  res_add: 0,
  cost_delta: 0,
  block_add: 0,
  atk_speed_add: 0,
  respawn_mult: 1,
  sp_cost_mult: 1,
  init_sp_add: 0,
  note: "",
};

interface ModOperatorRecord {
  char_id?: string;
  charId?: string;
  id?: string;
  name?: string;
  profession?: string;
  profession_cn?: string;
  stars?: number;
  rarity?: string | number;
  base_stats?: Record<string, unknown>;
  base?: Record<string, unknown>;
  vanilla_stats?: Record<string, unknown>;
  stats?: Record<string, unknown>;
  skills?: Array<Record<string, unknown>>;
  skill_list?: Array<Record<string, unknown>>;
  mod?: Partial<OpModParams> | null;
}

interface ReplayItem {
  stage_id?: string;
  stageId?: string;
  code?: string;
  name?: string;
  size?: number;
  size_bytes?: number;
  updated_at?: number | string;
  mtime?: number;
  updated?: string;
}

interface TopologyRow {
  tid: string;
  name?: string;
  count: string | number;
  source: string;
  note: string;
}

interface LanInfoState {
  gameBind: string;
  adminBind: string;
  lanEnabled: boolean;
  available: boolean;
  addresses: string[];
  errorMsg?: string;
}

function getOpId(op: ModOperatorRecord | null | undefined): string {
  if (!op) return "";
  return op.char_id || op.charId || op.id || "";
}

function stripScheme(raw: unknown): string {
  const s = String(raw ?? "").trim();
  const idx = s.indexOf("://");
  return idx >= 0 ? s.slice(idx + 3) : s;
}

function extractBaseStats(op: ModOperatorRecord) {
  const src = (op.base_stats || op.base || op.vanilla_stats || op.stats || op) as Record<
    string,
    unknown
  >;
  const bat = safeNum(src.baseAttackTime ?? src.base_attack_time ?? src.attack_interval, 1.0);
  return {
    maxHp: safeNum(src.maxHp ?? src.max_hp, 0),
    atk: safeNum(src.atk, 0),
    def: safeNum(src.def, 0),
    magicResistance: safeNum(src.magicResistance ?? src.magic_resistance ?? src.res, 0),
    cost: safeNum(src.cost, 0),
    blockCnt: safeNum(src.blockCnt ?? src.block_cnt ?? src.block, 0),
    baseAttackTime: bat > 0 ? bat : 1.0,
    respawnTime: safeNum(src.respawnTime ?? src.respawn_time ?? src.respawn, 70),
  };
}

function extractSkills(op: ModOperatorRecord) {
  const raw = op.skills || op.skill_list || [];
  if (!Array.isArray(raw)) return [];
  return raw.map((sk) => ({
    skillId: String(sk.skillId ?? sk.skill_id ?? sk.id ?? "--"),
    name: String(sk.name ?? sk.skill_name ?? "--"),
    spCost: safeNum(sk.spCost ?? sk.sp_cost, 0),
    initSp: safeNum(sk.initSp ?? sk.init_sp, 0),
    duration: String(sk.duration ?? sk.dur ?? "--"),
  }));
}

function computeModdedStats(base: ReturnType<typeof extractBaseStats>, mod: OpModParams) {
  const aspd = Math.max(10, 100 + safeNum(mod.atk_speed_add, 0));
  const effectiveAttackInterval = Number(((base.baseAttackTime * 100) / aspd).toFixed(3));
  const resRaw = base.magicResistance + safeNum(mod.res_add, 0);
  return {
    maxHp: Math.max(1, Math.round(base.maxHp * Math.max(0.05, safeNum(mod.hp_mult, 1)))),
    atk: Math.max(0, Math.round(base.atk * Math.max(0, safeNum(mod.atk_mult, 1)))),
    def: Math.max(0, Math.round(base.def * Math.max(0, safeNum(mod.def_mult, 1)))),
    magicResistance: Number(Math.max(0, Math.min(100, resRaw)).toFixed(2)),
    cost: Math.max(0, Math.round(base.cost + safeNum(mod.cost_delta, 0))),
    blockCnt: Math.max(0, Math.round(base.blockCnt + safeNum(mod.block_add, 0))),
    effectiveAttackInterval,
    respawnTime: Math.max(1, Math.round(base.respawnTime * Math.max(0.05, safeNum(mod.respawn_mult, 1)))),
  };
}

function normalizeModMap(raw: unknown): Record<string, OpModParams> {
  const map: Record<string, OpModParams> = {};
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (entry && typeof entry === "object") {
        const obj = entry as Record<string, unknown>;
        const cid = String(obj.char_id ?? obj.charId ?? obj.id ?? "");
        if (cid) {
          const inner = (obj.mod && typeof obj.mod === "object" ? obj.mod : obj) as Partial<OpModParams>;
          map[cid] = { ...DEFAULT_OPMOD, ...inner };
        }
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [cid, val] of Object.entries(raw as Record<string, unknown>)) {
      if (cid && val && typeof val === "object") {
        map[cid] = { ...DEFAULT_OPMOD, ...(val as Partial<OpModParams>) };
      }
    }
  }
  return map;
}

function formatModBadges(mod: Partial<OpModParams>): string[] {
  const parts: string[] = [];
  if (mod.hp_mult != null && Number(mod.hp_mult) !== 1) parts.push(`HP×${mod.hp_mult}`);
  if (mod.atk_mult != null && Number(mod.atk_mult) !== 1) parts.push(`ATK×${mod.atk_mult}`);
  if (mod.def_mult != null && Number(mod.def_mult) !== 1) parts.push(`DEF×${mod.def_mult}`);
  if (mod.res_add) parts.push(`RES${Number(mod.res_add) > 0 ? "+" : ""}${mod.res_add}`);
  if (mod.cost_delta) parts.push(`COST${Number(mod.cost_delta) > 0 ? "+" : ""}${mod.cost_delta}`);
  if (mod.block_add) parts.push(`BLK${Number(mod.block_add) > 0 ? "+" : ""}${mod.block_add}`);
  if (mod.atk_speed_add) parts.push(`ASPD${Number(mod.atk_speed_add) > 0 ? "+" : ""}${mod.atk_speed_add}`);
  if (mod.respawn_mult != null && Number(mod.respawn_mult) !== 1) parts.push(`CD×${mod.respawn_mult}`);
  if (mod.sp_cost_mult != null && Number(mod.sp_cost_mult) !== 1) parts.push(`SP×${mod.sp_cost_mult}`);
  if (mod.init_sp_add) parts.push(`ISP${Number(mod.init_sp_add) > 0 ? "+" : ""}${mod.init_sp_add}`);
  return parts;
}

const MOD_PRESETS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "super_3x", label: "超大杯 3x" },
  { id: "zero_cost_fast", label: "0 费瞬发战神" },
  { id: "wall_99", label: "99 阻挡叹息之墙" },
  { id: "turbo_aspd", label: "鬼畜高攻速" },
];

export default function ModSandboxView() {
  const { playerId, refreshTick, getPlayerEpoch, isStaleEpoch, toast } = useApp();

  // --- Operator Mod Sandbox ---
  const [opQuery, setOpQuery] = useState<string>("");
  const [modOps, setModOps] = useState<ModOperatorRecord[]>([]);
  const [selectedOp, setSelectedOp] = useState<ModOperatorRecord | null>(null);
  const [modForm, setModForm] = useState<OpModParams>({ ...DEFAULT_OPMOD });
  const [activeMods, setActiveMods] = useState<Record<string, OpModParams>>({});
  const [activeRev, setActiveRev] = useState<number>(0);
  const [modLoaderEnabled, setModLoaderEnabled] = useState<boolean>(false);
  const [importFeedback, setImportFeedback] = useState<{
    tone: "ok" | "warn" | "danger";
    text: string;
  } | null>(null);
  const [abPacks, setAbPacks] = useState<string[]>([]);
  const [modJsonText, setModJsonText] = useState<string>("");
  const [importReplace, setImportReplace] = useState<boolean>(false);

  // --- Replays ---
  const [replays, setReplays] = useState<ReplayItem[]>([]);
  const [replayStageId, setReplayStageId] = useState<string>("");
  const [replayJsonText, setReplayJsonText] = useState<string>("");

  // --- Topology & LAN ---
  const [topoRows, setTopoRows] = useState<TopologyRow[]>([]);
  const [topoNote, setTopoNote] = useState<string>("");
  const [lanInfo, setLanInfo] = useState<LanInfoState>({
    gameBind: "--",
    adminBind: "--",
    lanEnabled: false,
    available: true,
    addresses: [],
  });

  const [busy, setBusy] = useState<string>("");

  const loadActiveMods = useCallback(
    async (silent = true) => {
      try {
        const data = await api<Record<string, unknown>>("/api/admin/mods/active");
        const map = normalizeModMap(data.mods ?? data.entries ?? data.operators ?? {});
        setActiveMods(map);
        setActiveRev(Number(data.revision ?? data.rev ?? 0));
        const loaderOn = Boolean(
          data.mod_loader_enabled ??
            data.loader_enabled ??
            data.ab_loader_enabled ??
            data.enabled ??
            false,
        );
        setModLoaderEnabled(loaderOn);
        const rawPacks = Array.isArray(data.ab_packs) ? data.ab_packs : [];
        setAbPacks(
          rawPacks.map((pk) => {
            if (typeof pk === "string") return pk;
            const obj = pk as Record<string, unknown>;
            const nm = String(obj.filename ?? obj.name ?? obj.id ?? "pack.dat");
            const sz = obj.size ?? obj.size_bytes;
            return sz != null ? `${nm} (${fmtBytes(Number(sz))})` : nm;
          }),
        );
      } catch (e) {
        if (!silent) toast(`读取魔改状态失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [toast],
  );

  const searchModOps = useCallback(
    async (qOverride?: string, silent = true) => {
      const q = (qOverride !== undefined ? qOverride : opQuery).trim();
      try {
        const data = await api<unknown>(`/api/admin/mods/operators${qp({ q, limit: 40 })}`);
        const obj = data as Record<string, unknown>;
        const list = (
          Array.isArray(data) ? data : (obj.operators ?? obj.items ?? obj.data ?? [])
        ) as ModOperatorRecord[];
        setModOps(list);
      } catch (e) {
        if (!silent) toast(`检索干员失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [opQuery, toast],
  );

  const loadReplays = useCallback(
    async (silent = true) => {
      if (!playerId) return;
      const reqEpoch = getPlayerEpoch();
      const reqPlayer = playerId;
      try {
        const data = await api<unknown>(`/api/admin/replays${qp({ player_id: reqPlayer })}`);
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        const obj = data as Record<string, unknown>;
        const list = (
          Array.isArray(data) ? data : (obj.replays ?? obj.items ?? obj.stages ?? [])
        ) as ReplayItem[];
        setReplays(list);
      } catch (e) {
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        setReplays([]);
        if (!silent) toast(`加载录像失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [playerId, getPlayerEpoch, isStaleEpoch, toast],
  );

  const loadTopology = useCallback(
    async (silent = true) => {
      try {
        const data = await api<Record<string, unknown>>("/api/admin/rlv2/topology-status");
        const rawThemes = data.themes ?? data.items ?? {};
        const entries: Array<[string, unknown]> = Array.isArray(rawThemes)
          ? rawThemes.map((t) => {
              const obj = t as Record<string, unknown>;
              return [String(obj.theme ?? obj.id ?? obj.theme_id ?? "--"), obj];
            })
          : Object.entries(rawThemes as Record<string, unknown>);
        setTopoRows(
          entries.map(([tid, info]) => {
            const obj = (info && typeof info === "object" ? info : { zone_count: info }) as Record<
              string,
              unknown
            >;
            return {
              tid,
              name: obj.name ? String(obj.name) : undefined,
              count: (obj.zone_count ?? obj.zones ?? obj.count ?? "--") as string | number,
              source: String(obj.source ?? obj.origin ?? "--"),
              note: String(obj.note ?? obj.desc ?? "--"),
            };
          }),
        );
        const noteText =
          typeof data.official_zip_note === "string" && data.official_zip_note.trim()
            ? data.official_zip_note
            : typeof data.note === "string"
              ? data.note
              : "";
        setTopoNote(noteText);
      } catch (e) {
        if (!silent) toast(`加载拓扑状态失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [toast],
  );

  const loadLanInfo = useCallback(
    async (silent = true) => {
      try {
        const data = await api<Record<string, unknown>>("/api/admin/network/lan-info");
        const gameHost = stripScheme(data.game_host || "127.0.0.1");
        const gamePort = data.game_port ?? "--";
        const adminHost = stripScheme(data.admin_host || "127.0.0.1");
        const adminPort = data.admin_port ?? "--";
        const lanEnabled = Boolean(
          data.lan_enabled ??
            data.is_lan_exposed ??
            data.enabled ??
            (gameHost === "0.0.0.0" || gameHost === "::"),
        );
        const rawIps =
          data.lan_addresses ?? data.addresses ?? data.lan_ips ?? data.detected_ips ?? data.ips ?? [];
        const addresses = (Array.isArray(rawIps) ? rawIps : [])
          .map((it) => {
            if (typeof it === "string") {
              const clean = stripScheme(it);
              return clean.includes(":") ? clean : `${clean}:${gamePort}`;
            }
            if (it && typeof it === "object") {
              const obj = it as Record<string, unknown>;
              if (obj.addr || obj.address || obj.endpoint) {
                return stripScheme(obj.addr || obj.address || obj.endpoint);
              }
              const ip = stripScheme(obj.ip || obj.host || "");
              const port = obj.port ?? gamePort;
              return ip ? `${ip}:${port}` : "";
            }
            return "";
          })
          .filter(Boolean);
        setLanInfo({
          gameBind: `${gameHost}:${gamePort}`,
          adminBind: `${adminHost}:${adminPort}`,
          lanEnabled,
          available: true,
          addresses,
        });
      } catch (e) {
        setLanInfo({
          gameBind: "--",
          adminBind: "--",
          lanEnabled: false,
          available: false,
          addresses: [],
          errorMsg: e instanceof Error ? e.message : String(e),
        });
        if (!silent) toast(`加载局域网信息失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [toast],
  );

  useEffect(() => {
    void Promise.allSettled([
      loadActiveMods(true),
      searchModOps("", true),
      loadTopology(true),
      loadLanInfo(true),
    ]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  useEffect(() => {
    setReplays([]);
    void loadReplays(true);
  }, [loadReplays, refreshTick]);

  // Debounced operator search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void searchModOps(opQuery, true);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [opQuery, searchModOps]);

  const selectOperator = (op: ModOperatorRecord) => {
    const cid = getOpId(op);
    setSelectedOp(op);
    const activeMod = op.mod ?? activeMods[cid] ?? null;
    setModForm({ ...DEFAULT_OPMOD, ...(activeMod || {}) });
  };

  const handleSaveMod = async (preset: string | null) => {
    if (!selectedOp) {
      toast("请先选择一名干员", "warn");
      return;
    }
    const cid = getOpId(selectedOp);
    const payload = preset ? { char_id: cid, preset } : { char_id: cid, ...modForm };
    setBusy(preset ? `preset-${preset}` : "save-mod");
    try {
      const res = await api<{ mod?: Partial<OpModParams> }>("/api/admin/mods/operator", {
        method: "POST",
        body: payload,
      });
      const updatedMod: OpModParams = { ...DEFAULT_OPMOD, ...(res.mod ?? (preset ? {} : modForm)) };
      setModForm(updatedMod);
      setActiveMods((prev) => ({ ...prev, [cid]: updatedMod }));
      toast(preset ? `已应用预设 ${preset} -> ${cid}` : `已保存干员魔改: ${cid}`, "ok");
      await Promise.all([loadActiveMods(true), searchModOps(opQuery, true)]);
    } catch (e) {
      toast(`保存魔改失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDeleteMod = async (cid: string) => {
    setBusy(`del-mod-${cid}`);
    try {
      await api(`/api/admin/mods/operator/${encodeURIComponent(cid)}`, { method: "DELETE" });
      setActiveMods((prev) => {
        const next = { ...prev };
        delete next[cid];
        return next;
      });
      if (selectedOp && getOpId(selectedOp) === cid) {
        setModForm({ ...DEFAULT_OPMOD });
      }
      toast(`已还原干员: ${cid}`, "ok");
      await Promise.all([loadActiveMods(true), searchModOps(opQuery, true)]);
    } catch (e) {
      toast(`还原干员失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleResetAllMods = async () => {
    if (!window.confirm("确定要清空全部干员魔改吗？此操作无法撤销。")) return;
    setBusy("reset-mods");
    try {
      await api("/api/admin/mods/reset-all", { method: "POST" });
      setActiveMods({});
      if (selectedOp) setModForm({ ...DEFAULT_OPMOD });
      toast("已清空全部干员魔改", "ok");
      await Promise.all([loadActiveMods(true), searchModOps(opQuery, true)]);
    } catch (e) {
      toast(`清空魔改失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleToggleLoader = async (next: boolean) => {
    const prev = modLoaderEnabled;
    setModLoaderEnabled(next);
    try {
      const res = await api<Record<string, unknown>>("/api/admin/mods/toggle-loader", {
        method: "POST",
        body: { enabled: Boolean(next) },
      });
      const actual = Boolean(res.mod_loader_enabled ?? res.loader_enabled ?? res.enabled ?? next);
      setModLoaderEnabled(actual);
      toast(`AB .dat Mod 加载器已${actual ? "开启" : "关闭"}`, "ok");
      await loadActiveMods(true);
    } catch (e) {
      setModLoaderEnabled(prev);
      toast(`切换加载器失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  const handleImportModsJson = async () => {
    const raw = modJsonText.trim();
    if (!raw) {
      toast("请先在文本框中粘贴魔改 JSON", "warn");
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      toast(`JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      toast("魔改 JSON 必须为对象格式（如 {\"mods\": {...}}）", "err");
      return;
    }
    const obj = parsed as Record<string, unknown>;
    const modsCandidate =
      "mods" in obj ? obj.mods : obj;
    if (!modsCandidate || typeof modsCandidate !== "object" || Array.isArray(modsCandidate)) {
      toast("魔改 JSON 的 mods 字段必须为干员 ID 映射对象", "err");
      return;
    }
    const mods = modsCandidate as Record<string, unknown>;
    const entryCount = Object.keys(mods).length;
    if (importReplace && entryCount === 0) {
      const ok = window.confirm(
        "当前导入的 mods 为空且已勾选「替换全部现有魔改」，确认清空全部现有干员魔改吗？",
      );
      if (!ok) return;
    }
    setBusy("import-mods");
    setImportFeedback(null);
    try {
      const res = await api<{
        ok?: boolean;
        imported?: number;
        skipped?: string[] | number;
        count?: number;
      }>("/api/admin/mods/import", {
        method: "POST",
        body: {
          mods,
          replace: importReplace,
          allow_empty: importReplace && entryCount === 0,
        },
      });
      const importedCount = Number(res.imported ?? 0);
      const skippedList = Array.isArray(res.skipped) ? res.skipped.map(String) : [];
      const skippedCount = Array.isArray(res.skipped)
        ? skippedList.length
        : Math.max(0, Number(res.skipped ?? 0));
      const skippedPreview =
        skippedList.length > 0
          ? `：${skippedList.slice(0, 5).join(", ")}${skippedList.length > 5 ? ` 等 ${skippedList.length} 项` : ""}`
          : "";

      if (importedCount === 0 && entryCount > 0) {
        const msg = `导入未生效：已导入 0 项，跳过 ${skippedCount} 项${skippedPreview}`;
        setImportFeedback({ tone: "danger", text: msg });
        toast(msg, "err");
      } else if (skippedCount > 0) {
        const msg = `部分导入完成：已导入 ${importedCount} 项，跳过 ${skippedCount} 项${skippedPreview}`;
        setImportFeedback({ tone: "warn", text: msg });
        toast(msg, "warn");
      } else if (importedCount === 0 && entryCount === 0 && importReplace) {
        const msg = "已确认空替换：已导入 0 项，跳过 0 项（当前生效魔改已清空）";
        setImportFeedback({ tone: "ok", text: msg });
        toast(msg, "ok");
      } else {
        const msg = `导入完成：已导入 ${importedCount} 项，跳过 0 项`;
        setImportFeedback({ tone: "ok", text: msg });
        toast(msg, "ok");
      }
      await Promise.all([loadActiveMods(true), searchModOps(opQuery, true)]);
    } catch (e) {
      const msg = `导入魔改失败: ${e instanceof Error ? e.message : String(e)}`;
      setImportFeedback({ tone: "danger", text: msg });
      toast(msg, "err");
    } finally {
      setBusy("");
    }
  };

  const handleExportReplay = async (stageId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`exp-rp-${stageId}`);
    try {
      const data = await api<Record<string, unknown>>(
        `/api/admin/replays/${encodeURIComponent(stageId)}${qp({ player_id: reqPlayer })}`,
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setReplayStageId(stageId);
      const decoded = data.decoded ?? data.replay ?? data.battle_replay ?? data.battleReplay ?? data;
      setReplayJsonText(typeof decoded === "string" ? decoded : JSON.stringify(decoded, null, 2));
      toast(`已导出代理录像: ${stageId}`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`导出录像失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleImportReplay = async () => {
    const stageId = replayStageId.trim();
    const raw = replayJsonText.trim();
    if (!stageId) {
      toast("请填写目标关卡 stage_id", "warn");
      return;
    }
    if (!raw) {
      toast("请粘贴录像 JSON 或编码字符串", "warn");
      return;
    }
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    const body: { player_id: string; encoded?: string; decoded?: Record<string, unknown> } = {
      player_id: reqPlayer,
    };

    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }

    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      if (typeof obj.encoded === "string" && obj.encoded.trim()) {
        body.encoded = obj.encoded.trim();
      } else if (typeof obj.battleReplay === "string" && obj.battleReplay.trim()) {
        body.encoded = obj.battleReplay.trim();
      } else if (typeof obj.battle_replay === "string" && obj.battle_replay.trim()) {
        body.encoded = obj.battle_replay.trim();
      } else if (obj.decoded && typeof obj.decoded === "object" && !Array.isArray(obj.decoded)) {
        body.decoded = obj.decoded as Record<string, unknown>;
      } else if (obj.replay && typeof obj.replay === "object" && !Array.isArray(obj.replay)) {
        body.decoded = obj.replay as Record<string, unknown>;
      } else {
        body.decoded = obj;
      }
    } else if (typeof parsed === "string" && parsed.trim()) {
      body.encoded = parsed.trim();
    } else {
      body.encoded = raw;
    }

    setBusy("imp-replay");
    try {
      await api(`/api/admin/replays/${encodeURIComponent(stageId)}`, {
        method: "POST",
        body,
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已导入代理录像: ${stageId}`, "ok");
      await loadReplays(true);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`导入录像失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDeleteReplay = async (stageId: string) => {
    if (!window.confirm(`确定删除关卡 ${stageId} 的代理录像吗？`)) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`del-rp-${stageId}`);
    try {
      await api(
        `/api/admin/replays/${encodeURIComponent(stageId)}${qp({ player_id: reqPlayer })}`,
        { method: "DELETE" },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已删除代理录像: ${stageId}`, "ok");
      await loadReplays(true);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`删除录像失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleEditActiveMod = async (cid: string) => {
    let found = modOps.find((x) => getOpId(x) === cid);
    if (!found) {
      try {
        const res = await api<unknown>(`/api/admin/mods/operators${qp({ q: cid, limit: 10 })}`);
        const obj = res as Record<string, unknown>;
        const list = (
          Array.isArray(res) ? res : (obj.operators ?? obj.items ?? obj.data ?? [])
        ) as ModOperatorRecord[];
        found = list.find((x) => getOpId(x) === cid) ?? list[0];
      } catch (e) {
        toast(`加载干员 ${cid} 失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        return;
      }
    }
    if (found) selectOperator(found);
  };

  const activeEntries = Object.entries(activeMods);
  const selectedId = getOpId(selectedOp);

  // Live stat & skill comparison
  const comparisonRows = useMemo(() => {
    if (!selectedOp) return [];
    const base = extractBaseStats(selectedOp);
    const eff = computeModdedStats(base, modForm);
    return [
      { label: "最大生命", code: "HP", v0: base.maxHp, v1: eff.maxHp, digits: 0, suffix: "", higherGood: true },
      { label: "攻击力", code: "ATK", v0: base.atk, v1: eff.atk, digits: 0, suffix: "", higherGood: true },
      { label: "防御力", code: "DEF", v0: base.def, v1: eff.def, digits: 0, suffix: "", higherGood: true },
      { label: "法术抗性", code: "RES", v0: base.magicResistance, v1: eff.magicResistance, digits: 1, suffix: "", higherGood: true },
      { label: "部署费用", code: "COST", v0: base.cost, v1: eff.cost, digits: 0, suffix: "", higherGood: false },
      { label: "阻挡数", code: "BLK", v0: base.blockCnt, v1: eff.blockCnt, digits: 0, suffix: "", higherGood: true },
      { label: "攻击间隔", code: "INTV", v0: base.baseAttackTime, v1: eff.effectiveAttackInterval, digits: 3, suffix: "s", higherGood: false },
      { label: "再部署时间", code: "CD", v0: base.respawnTime, v1: eff.respawnTime, digits: 0, suffix: "s", higherGood: false },
    ];
  }, [selectedOp, modForm]);

  const skillRows = useMemo(() => {
    if (!selectedOp) return [];
    const spMult = Math.max(0.05, safeNum(modForm.sp_cost_mult, 1));
    const initAdd = safeNum(modForm.init_sp_add, 0);
    return extractSkills(selectedOp).map((sk) => ({
      ...sk,
      effSpCost: sk.spCost > 0 ? Math.max(1, Math.round(sk.spCost * spMult)) : sk.spCost,
      effInitSp: Math.max(0, Math.round(sk.initSp + initAdd)),
    }));
  }, [selectedOp, modForm]);

  const copyAddr = (addr: string) => {
    navigator.clipboard?.writeText(addr).then(
      () => toast(`已复制局域网地址: ${addr}`, "info"),
      () => toast(addr, "info"),
    );
  };

  return (
    <div className="space-y-5">
      <PageHeader
        code="07 // OPERATOR MOD SANDBOX · REPLAYS · LAN"
        title="干员魔改与代理录像"
        subtitle="实时魔改干员白值与技能回转、管理 AB .dat 资源加载器、导入导出战斗代理录像并检视肉鸽拓扑与局域网接入地址"
      />

      {/* Panel 1: Operator Mod Sandbox */}
      <Panel
        title="干员数值与技能魔改沙盒"
        code={`REV ${activeRev}`}
        accent="yellow"
        actions={
          <div className="flex items-center gap-1.5 flex-wrap">
            <Badge tone="yellow">{activeEntries.length} 项魔改</Badge>
            <Badge tone={modLoaderEnabled ? "emerald" : "neutral"}>
              AB 加载器: {modLoaderEnabled ? "ON" : "OFF"}
            </Badge>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => void Promise.all([loadActiveMods(false), searchModOps(opQuery, true)])}
            >
              <RefreshCw size={12} />
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {/* Picker + Editor */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-3.5">
            {/* Left picker */}
            <div className="xl:col-span-4 p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2.5">
              <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                干员检索（最多 40 条）
              </div>
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1">
                  <Search
                    size={13}
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-dim)] pointer-events-none"
                  />
                  <Input
                    compact
                    value={opQuery}
                    onChange={(e) => setOpQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void searchModOps(opQuery, false);
                    }}
                    placeholder="中文名或 char_id（如 史尔特尔）"
                    className="pl-8"
                  />
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void searchModOps(opQuery, false)}
                >
                  搜索
                </Button>
              </div>
              <div className="max-h-[540px] overflow-y-auto ak-scroll space-y-1 pr-1">
                {modOps.length === 0 ? (
                  <EmptyState title="未检索到匹配干员" className="py-8" />
                ) : (
                  modOps.map((op) => {
                    const cid = getOpId(op);
                    const isModded = Boolean(op.mod || activeMods[cid]);
                    const isSel = cid === selectedId;
                    const stars = clampStars(normalizeStars(op));
                    return (
                      <button
                        key={cid}
                        type="button"
                        onClick={() => selectOperator(op)}
                        className={`w-full text-left flex items-center justify-between gap-2 px-2.5 py-2 rounded-[2px] border transition-colors cursor-pointer ${
                          isSel
                            ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)]"
                            : "bg-[var(--bg-panel)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <OperatorClassIcon profession={op.profession} size={14} />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="ak-mono text-[10.5px] text-[var(--rarity-5)]">
                                {stars}★
                              </span>
                              <span className="text-[12.5px] font-semibold truncate">
                                {op.name || cid}
                              </span>
                              {isModded && <Badge tone="amber">已魔改</Badge>}
                            </div>
                            <div
                              className={`ak-mono text-[10px] truncate ${
                                isSel ? "text-[var(--active-text)]/70" : "text-[var(--text-dim)]"
                              }`}
                            >
                              {cid}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right editor */}
            <div className="xl:col-span-8 p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
              {!selectedOp ? (
                <EmptyState
                  icon={<Sparkles size={24} />}
                  title="未选中干员"
                  description="从左侧列表选择一名干员，或在下方「已生效魔改」中点击编辑"
                  className="h-full min-h-[360px]"
                />
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <OperatorClassIcon profession={selectedOp.profession} size={18} boxed />
                      <span className="text-[15px] font-bold text-[var(--text-primary)]">
                        {selectedOp.name || selectedId}
                      </span>
                      <Badge tone="yellow">{clampStars(normalizeStars(selectedOp))}★</Badge>
                      <span className="ak-mono text-[11px] text-[var(--text-muted)]">
                        {selectedId}
                      </span>
                    </div>
                    <Badge tone={activeMods[selectedId] ? "amber" : "neutral"}>
                      {activeMods[selectedId] ? "已魔改" : "原版数值"}
                    </Badge>
                  </div>

                  {/* Quick fun presets */}
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="ak-mono text-[10.5px] text-[var(--text-muted)] mr-1">
                      整活预设:
                    </span>
                    {MOD_PRESETS.map((pr) => (
                      <Button
                        key={pr.id}
                        variant="secondary"
                        size="xs"
                        loading={busy === `preset-${pr.id}`}
                        onClick={() => void handleSaveMod(pr.id)}
                      >
                        {pr.label}
                      </Button>
                    ))}
                  </div>

                  {/* Live stats + skills diff */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-[2px]">
                      <table className="w-full text-left border-collapse text-[11.5px]">
                        <thead className="bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] text-[var(--text-muted)] ak-mono text-[10.5px]">
                          <tr>
                            <th className="py-1.5 px-2.5">属性</th>
                            <th className="py-1.5 px-2">原版精二</th>
                            <th className="py-1.5 px-2">魔改实时</th>
                            <th className="py-1.5 px-2 text-right">变化</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-panel)]/40">
                          {comparisonRows.map((r) => {
                            const diff = Number((r.v1 - r.v0).toFixed(r.digits));
                            const better = r.higherGood ? diff > 0 : diff < 0;
                            const cls =
                              diff === 0
                                ? "text-[var(--text-dim)]"
                                : better
                                  ? "text-[var(--accent-emerald)] font-semibold"
                                  : "text-[var(--accent-crimson)] font-semibold";
                            return (
                              <tr key={r.code}>
                                <td className="py-1 px-2.5 text-[var(--text-secondary)]">{r.label}</td>
                                <td className="py-1 px-2 ak-mono text-[var(--text-muted)]">
                                  {fmtNum(r.v0, r.digits)}
                                  {r.suffix}
                                </td>
                                <td className={`py-1 px-2 ak-mono ${cls}`}>
                                  {fmtNum(r.v1, r.digits)}
                                  {r.suffix}
                                </td>
                                <td className={`py-1 px-2 ak-mono text-right ${cls}`}>
                                  {diff === 0
                                    ? "0"
                                    : `${diff > 0 ? "+" : ""}${fmtNum(diff, r.digits)}${r.suffix}`}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-[2px]">
                      <table className="w-full text-left border-collapse text-[11.5px]">
                        <thead className="bg-[var(--bg-panel)] border-b border-[var(--border-subtle)] text-[var(--text-muted)] ak-mono text-[10.5px]">
                          <tr>
                            <th className="py-1.5 px-2.5">技能</th>
                            <th className="py-1.5 px-2">技力消耗</th>
                            <th className="py-1.5 px-2">初始技力</th>
                            <th className="py-1.5 px-2 text-right">持续</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)] bg-[var(--bg-panel)]/40">
                          {skillRows.length === 0 ? (
                            <tr>
                              <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                                该干员暂无技能数据
                              </td>
                            </tr>
                          ) : (
                            skillRows.map((sk) => (
                              <tr key={sk.skillId}>
                                <td className="py-1.5 px-2.5">
                                  <div className="font-medium text-[var(--text-primary)]">{sk.name}</div>
                                  <div className="ak-mono text-[10px] text-[var(--text-dim)]">{sk.skillId}</div>
                                </td>
                                <td className="py-1.5 px-2 ak-mono">
                                  {sk.effSpCost !== sk.spCost ? (
                                    <span>
                                      {sk.spCost} →{" "}
                                      <span
                                        className={
                                          sk.effSpCost < sk.spCost
                                            ? "text-[var(--accent-emerald)] font-semibold"
                                            : "text-[var(--accent-crimson)]"
                                        }
                                      >
                                        {sk.effSpCost}
                                      </span>
                                    </span>
                                  ) : (
                                    sk.spCost
                                  )}
                                </td>
                                <td className="py-1.5 px-2 ak-mono">
                                  {sk.effInitSp !== sk.initSp ? (
                                    <span>
                                      {sk.initSp} →{" "}
                                      <span
                                        className={
                                          sk.effInitSp > sk.initSp
                                            ? "text-[var(--accent-emerald)] font-semibold"
                                            : "text-[var(--accent-crimson)]"
                                        }
                                      >
                                        {sk.effInitSp}
                                      </span>
                                    </span>
                                  ) : (
                                    sk.initSp
                                  )}
                                </td>
                                <td className="py-1.5 px-2 ak-mono text-right text-[var(--text-muted)]">
                                  {sk.duration}
                                </td>
                              </tr>
                            ))
                          )}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* 10 Mod Inputs */}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <Field label="生命倍率">
                      <Input
                        compact
                        mono
                        type="number"
                        step="0.1"
                        min={0.05}
                        value={modForm.hp_mult}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, hp_mult: safeNum(e.target.value, 1) }))
                        }
                      />
                    </Field>
                    <Field label="攻击倍率">
                      <Input
                        compact
                        mono
                        type="number"
                        step="0.1"
                        min={0.05}
                        value={modForm.atk_mult}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, atk_mult: safeNum(e.target.value, 1) }))
                        }
                      />
                    </Field>
                    <Field label="防御倍率">
                      <Input
                        compact
                        mono
                        type="number"
                        step="0.1"
                        min={0}
                        value={modForm.def_mult}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, def_mult: safeNum(e.target.value, 1) }))
                        }
                      />
                    </Field>
                    <Field label="法抗增减">
                      <Input
                        compact
                        mono
                        type="number"
                        step="1"
                        value={modForm.res_add}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, res_add: safeNum(e.target.value, 0) }))
                        }
                      />
                    </Field>
                    <Field label="费用增减">
                      <Input
                        compact
                        mono
                        type="number"
                        step="1"
                        value={modForm.cost_delta}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, cost_delta: safeNum(e.target.value, 0) }))
                        }
                      />
                    </Field>
                    <Field label="阻挡增减">
                      <Input
                        compact
                        mono
                        type="number"
                        step="1"
                        value={modForm.block_add}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, block_add: safeNum(e.target.value, 0) }))
                        }
                      />
                    </Field>
                    <Field label="攻速加成">
                      <Input
                        compact
                        mono
                        type="number"
                        step="5"
                        value={modForm.atk_speed_add}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, atk_speed_add: safeNum(e.target.value, 0) }))
                        }
                      />
                    </Field>
                    <Field label="再部署倍率">
                      <Input
                        compact
                        mono
                        type="number"
                        step="0.05"
                        min={0.05}
                        value={modForm.respawn_mult}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, respawn_mult: safeNum(e.target.value, 1) }))
                        }
                      />
                    </Field>
                    <Field label="技力消耗倍率">
                      <Input
                        compact
                        mono
                        type="number"
                        step="0.05"
                        min={0.05}
                        value={modForm.sp_cost_mult}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, sp_cost_mult: safeNum(e.target.value, 1) }))
                        }
                      />
                    </Field>
                    <Field label="初始技力加成">
                      <Input
                        compact
                        mono
                        type="number"
                        step="1"
                        value={modForm.init_sp_add}
                        onChange={(e) =>
                          setModForm((p) => ({ ...p, init_sp_add: safeNum(e.target.value, 0) }))
                        }
                      />
                    </Field>
                  </div>

                  <Field label="备注说明">
                    <Input
                      compact
                      value={modForm.note}
                      onChange={(e) => setModForm((p) => ({ ...p, note: e.target.value }))}
                      placeholder="例如：高难整活测试 / 单核开荒配置"
                    />
                  </Field>

                  <div className="flex items-center justify-between gap-2 flex-wrap pt-1">
                    <div className="flex items-center gap-2">
                      <Button
                        variant="primary"
                        size="sm"
                        chamfer
                        loading={busy === "save-mod"}
                        onClick={() => void handleSaveMod(null)}
                      >
                        <Save size={13} />
                        保存干员魔改
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={busy === `del-mod-${selectedId}`}
                        onClick={() => void handleDeleteMod(selectedId)}
                      >
                        <RotateCcw size={12} />
                        还原该干员
                      </Button>
                    </div>
                    <Button
                      variant="danger"
                      size="sm"
                      loading={busy === "reset-mods"}
                      onClick={() => void handleResetAllMods()}
                    >
                      <Trash2 size={12} />
                      清空全部魔改
                    </Button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Active Mods + AB Loader & JSON Import/Export */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
            <div className="p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  已生效魔改列表与 AB .dat 加载器
                </span>
                <span className="ak-mono text-[11px] text-[var(--text-muted)]">
                  {activeEntries.length} 项 · rev {activeRev}
                </span>
              </div>

              <div className="max-h-[190px] overflow-y-auto ak-scroll space-y-1.5 pr-1">
                {activeEntries.length === 0 ? (
                  <div className="py-5 text-center text-[12px] text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-[2px]">
                    当前没有已生效的干员魔改
                  </div>
                ) : (
                  activeEntries.map(([cid, mod]) => {
                    const badges = formatModBadges(mod);
                    return (
                      <div
                        key={cid}
                        className="flex items-center justify-between gap-2 px-2.5 py-2 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2">
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                              {mod.name || cid}
                            </span>
                            <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">{cid}</span>
                          </div>
                          <div className="flex flex-wrap gap-1">
                            {badges.length > 0 ? (
                              badges.map((b) => (
                                <Badge key={b} tone="neutral">
                                  {b}
                                </Badge>
                              ))
                            ) : (
                              <Badge tone="neutral">自定义参数</Badge>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            variant="cyan"
                            size="xs"
                            onClick={() => void handleEditActiveMod(cid)}
                          >
                            编辑
                          </Button>
                          <Button
                            variant="danger"
                            size="xs"
                            loading={busy === `del-mod-${cid}`}
                            onClick={() => void handleDeleteMod(cid)}
                          >
                            还原
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                <div className="flex items-center justify-between gap-3 px-2.5 py-2 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
                  <div>
                    <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                      AB .dat Mod 资源加载器
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      允许客户端加载本地 mods 目录下的 .dat 魔改资源包
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={modLoaderEnabled}
                    onChange={(next) => void handleToggleLoader(next)}
                    ariaLabel="切换 AB .dat 加载器"
                  />
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">已检测 .dat:</span>
                  {abPacks.length === 0 ? (
                    <span className="text-[11px] text-[var(--text-muted)]">暂无 .dat 资源包</span>
                  ) : (
                    abPacks.map((pk) => (
                      <Badge key={pk} tone="cyan">
                        {pk}
                      </Badge>
                    ))
                  )}
                </div>
              </div>
            </div>

            <div className="p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  魔改方案 JSON 导入 / 导出
                </span>
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={importReplace}
                    onChange={(e) => setImportReplace(e.target.checked)}
                  />
                  <span>替换全部现有魔改</span>
                </label>
              </div>
              <Textarea
                mono
                rows={7}
                value={modJsonText}
                onChange={(e) => setModJsonText(e.target.value)}
                placeholder='{"mods": {"char_350_surtr": {"atk_mult": 3, "hp_mult": 3}}}'
              />
              <div className="flex items-center gap-2 flex-wrap">
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => {
                    setModJsonText(JSON.stringify({ mods: activeMods }, null, 2));
                    toast("已导出当前魔改 JSON 到文本框", "ok");
                  }}
                >
                  <Download size={12} />
                  导出当前 JSON
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  loading={busy === "import-mods"}
                  onClick={() => void handleImportModsJson()}
                >
                  <Upload size={12} />
                  导入魔改 JSON
                </Button>
                <Button variant="ghost" size="xs" onClick={() => { setModJsonText(""); setImportFeedback(null); }}>
                  清空
                </Button>
              </div>
              {importFeedback && (
                <Banner tone={importFeedback.tone}>{importFeedback.text}</Banner>
              )}
            </div>
          </div>
        </div>
      </Panel>

      {/* Panel 2: Battle Replays */}
      <Panel
        title="战斗代理录像管理"
        code={`${replays.length} REPLAYS`}
        accent="cyan"
        actions={
          <Button variant="ghost" size="xs" onClick={() => void loadReplays(false)}>
            <RefreshCw size={12} />
            刷新录像
          </Button>
        }
      >
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <div className="xl:col-span-7 overflow-x-auto border border-[var(--border-default)] rounded-[2px]">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead className="bg-[var(--bg-elevated)] border-b border-[var(--border-default)] text-[var(--text-muted)] ak-mono text-[11px]">
                <tr>
                  <th className="py-2 px-3">关卡代码</th>
                  <th className="py-2 px-3">名称</th>
                  <th className="py-2 px-3">stage_id</th>
                  <th className="py-2 px-3">大小</th>
                  <th className="py-2 px-3">更新时间</th>
                  <th className="py-2 px-3 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {replays.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[var(--text-muted)]">
                      当前玩家存档暂无战斗代理录像
                    </td>
                  </tr>
                ) : (
                  replays.map((it) => {
                    const sid = it.stage_id || it.stageId || "";
                    const upd =
                      typeof it.updated_at === "number"
                        ? fmtTime(it.updated_at)
                        : typeof it.mtime === "number"
                          ? fmtTime(it.mtime)
                          : String(it.updated_at ?? it.updated ?? "--");
                    return (
                      <tr key={sid} className="hover:bg-[var(--bg-hover)]/45">
                        <td className="py-2 px-3 ak-mono font-semibold text-[var(--text-primary)]">
                          {it.code || "--"}
                        </td>
                        <td className="py-2 px-3 text-[var(--text-secondary)]">{it.name || "--"}</td>
                        <td className="py-2 px-3 ak-mono text-[var(--text-muted)]">{sid}</td>
                        <td className="py-2 px-3 ak-mono text-[var(--text-muted)]">
                          {fmtBytes(it.size ?? it.size_bytes)}
                        </td>
                        <td className="py-2 px-3 ak-mono text-[var(--text-dim)]">{upd}</td>
                        <td className="py-2 px-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="cyan"
                              size="xs"
                              loading={busy === `exp-rp-${sid}`}
                              onClick={() => void handleExportReplay(sid)}
                            >
                              导出
                            </Button>
                            <Button
                              variant="danger"
                              size="xs"
                              loading={busy === `del-rp-${sid}`}
                              onClick={() => void handleDeleteReplay(sid)}
                            >
                              删除
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="xl:col-span-5 p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-2.5">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
              <Film size={13} />
              导入 / 预览代理录像
            </div>
            <Field label="目标关卡 ID" hint="stage_id">
              <Input
                compact
                mono
                value={replayStageId}
                onChange={(e) => setReplayStageId(e.target.value)}
                placeholder="例如：main_01-07"
              />
            </Field>
            <Field label="录像内容" hint="自动识别 encoded 字符串或 decoded JSON">
              <Textarea
                mono
                rows={7}
                value={replayJsonText}
                onChange={(e) => setReplayJsonText(e.target.value)}
                placeholder="点击左侧「导出」可预览解码 JSON，或在此粘贴编码字符串/JSON 对象后点击导入"
              />
            </Field>
            <div className="flex items-center gap-2">
              <Button
                variant="primary"
                size="sm"
                loading={busy === "imp-replay"}
                onClick={() => void handleImportReplay()}
              >
                <Upload size={13} />
                导入代理录像
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setReplayJsonText("")}>
                清空
              </Button>
            </div>
          </div>
        </div>
      </Panel>

      {/* Panel 3: Rlv2 Topology & LAN Info */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Panel
          title="肉鸽拓扑状态"
          code={`${topoRows.length} THEMES`}
          className="xl:col-span-7"
          actions={
            <Button variant="ghost" size="xs" onClick={() => void loadTopology(false)}>
              <RefreshCw size={12} />
            </Button>
          }
        >
          <div className="space-y-3">
            <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-[2px]">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead className="bg-[var(--bg-elevated)] border-b border-[var(--border-default)] text-[var(--text-muted)] ak-mono text-[11px]">
                  <tr>
                    <th className="py-2 px-3">主题</th>
                    <th className="py-2 px-3">Zone 数</th>
                    <th className="py-2 px-3">数据来源</th>
                    <th className="py-2 px-3">备注</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {topoRows.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                        暂无肉鸽拓扑数据
                      </td>
                    </tr>
                  ) : (
                    topoRows.map((row) => (
                      <tr key={row.tid}>
                        <td className="py-2 px-3 ak-mono text-[var(--text-primary)]">
                          {row.name ? `${row.name} (${row.tid})` : row.tid}
                        </td>
                        <td className="py-2 px-3 ak-mono">{row.count}</td>
                        <td className="py-2 px-3">
                          <Badge tone="neutral">{row.source}</Badge>
                        </td>
                        <td className="py-2 px-3 text-[var(--text-muted)]">{row.note}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {topoNote && <Banner tone="info">{topoNote}</Banner>}
          </div>
        </Panel>

        <Panel
          title="局域网联机信息"
          code="NETWORK"
          className="xl:col-span-5"
          actions={
            <div className="flex items-center gap-1.5">
              <Badge tone={!lanInfo.available ? "crimson" : lanInfo.lanEnabled ? "emerald" : "amber"}>
                {!lanInfo.available ? "接口不可用" : lanInfo.lanEnabled ? "LAN 已开启" : "仅本机监听"}
              </Badge>
              <Button variant="ghost" size="xs" onClick={() => void loadLanInfo(false)}>
                <RefreshCw size={12} />
              </Button>
            </div>
          }
        >
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
                <div className="ak-mono text-[10px] text-[var(--text-dim)]">GAME LISTEN</div>
                <div className="ak-mono text-[13px] font-semibold text-[var(--text-primary)] mt-0.5">
                  {lanInfo.gameBind}
                </div>
              </div>
              <div className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
                <div className="ak-mono text-[10px] text-[var(--text-dim)]">ADMIN LISTEN</div>
                <div className="ak-mono text-[13px] font-semibold text-[var(--text-primary)] mt-0.5">
                  {lanInfo.adminBind}
                </div>
              </div>
            </div>

            <div className="p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-2">
              <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                <Wifi size={12} />
                已探测局域网地址（裸 IP:PORT，点击复制）
              </div>
              {lanInfo.addresses.length === 0 ? (
                <div className="text-[11.5px] text-[var(--text-muted)]">
                  {lanInfo.errorMsg ? `网络接口暂不可用: ${lanInfo.errorMsg}` : "未探测到可用局域网地址"}
                </div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {lanInfo.addresses.map((addr) => (
                    <button
                      key={addr}
                      type="button"
                      onClick={() => copyAddr(addr)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[var(--bg-panel)] border border-[var(--border-default)] hover:border-[var(--accent-cyan)] rounded-[2px] ak-mono text-[11.5px] text-[var(--text-primary)] cursor-pointer transition-colors"
                    >
                      <Network size={11} className="text-[var(--accent-cyan)]" />
                      {addr}
                      <Copy size={10} className="text-[var(--text-dim)]" />
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">
              Android 真机或 MuMu 12 模拟器局域网接入时，请以管理员权限运行{" "}
              <code>scripts/setup-lan.ps1 -Enable</code> 放行防火墙并填写上方裸{" "}
              <code>IP:PORT</code>。
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
