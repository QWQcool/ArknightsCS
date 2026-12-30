/* Studio D1 + D2 + D3: Live In-Run Roguelike Map Director & Run Archive API */

import { api, qp, safeNum } from "./client";
import {
  normalizeCustomRewards,
  normalizeStudioZone,
  nodeIdFor,
  type NodeCustomRewards,
  type StudioMapNode,
  type StudioMapZone,
  type StudioStageOption,
} from "../views/studio/mapTypes";

/* ==========================================================================
   Types
   ========================================================================== */

export interface DirectorZonePreset {
  id: string;
  name: string;
  tagline: string;
  description: string;
  node_count: number;
  tags: string[];
  zone_data: StudioMapZone;
}

export interface DirectorEndingOption {
  id: string;
  name: string;
  desc?: string;
}

export interface DirectorLiveCursor {
  zone: number;
  node_id: string;
  x: number | null;
  y: number | null;
}

export interface DirectorLiveZone extends StudioMapZone {
  zone_id?: string;
  is_current?: boolean;
  spliced_count?: number;
}

export interface DirectorLiveResources {
  gold: number;
  hope: number;
  hp_current: number;
  hp_max: number;
  shield: number;
  capacity?: number;
  level?: number;
}

export interface DirectorLiveState {
  active: boolean;
  player_id: string;
  theme: string;
  theme_name: string;
  current_zone: number;
  cursor: DirectorLiveCursor;
  seed: string;
  rules_seed: string;
  target_ending: string;
  resources: DirectorLiveResources;
  splices_count: number;
  zones: DirectorLiveZone[];
  available_endings: DirectorEndingOption[];
  run_id: string;
  started_at?: number;
  relics: Array<{ id: string; name: string; count?: number; layer?: number }>;
  squad: Array<{
    char_id: string;
    name: string;
    profession?: string;
    rarity?: number | string;
    level?: number;
    evolvePhase?: number;
  }>;
  trigger_log: DirectorTriggerLogEntry[];
  fired_triggers: string[];
}

export type DirectorTriggerEvent =
  | "run_start"
  | "enter_zone"
  | "battle_win"
  | "node_complete";

export interface DirectorTriggerWhen {
  event: DirectorTriggerEvent;
  zone?: number | null;
  stage_id?: string;
  node_type?: string;
  has_relic?: string;
  missing_relic?: string;
  min_gold?: number | null;
  min_hope?: number | null;
}

export type DirectorTriggerActionKind =
  | "grant_rewards"
  | "trigger_story"
  | "apply_zone_preset"
  | "splice_shortcut"
  | "set_ending"
  | "banner_note";

export interface DirectorTriggerAction {
  kind: DirectorTriggerActionKind;
  // grant_rewards
  gold?: number;
  hope?: number;
  hp?: number;
  shield?: number;
  relics?: string[];
  tickets?: string[];
  // trigger_story
  story_pack_id?: string;
  // apply_zone_preset & splice_shortcut
  target_zone?: number;
  preset_key?: string;
  template?: "boss_shortcut" | "relic_shop" | "recruit_supply";
  boss_stage_id?: string;
  ending_id?: string;
  clear_run_on_win?: boolean;
  bonus_gold?: number;
  bonus_hope?: number;
  // banner_note
  text?: string;
}

export interface DirectorTriggerRule {
  id: string;
  name: string;
  enabled: boolean;
  theme: string;
  once_per_run: boolean;
  description: string;
  when: DirectorTriggerWhen;
  then: DirectorTriggerAction[];
}

export interface DirectorTriggerLogEntry {
  ts: number;
  rule_id: string;
  rule_name: string;
  event: string;
  zone: number;
  summary: string;
}

export interface DirectorTriggersListResp {
  ok: boolean;
  rules: DirectorTriggerRule[];
  templates: DirectorTriggerRule[];
  trigger_log: DirectorTriggerLogEntry[];
  fired_triggers: string[];
}

export interface DirectorZoneReq {
  player_id?: string;
  target_zone_idx: number;
  preset_id?: string;
  zone_data?: StudioMapZone;
  seed?: string;
  clear_run_on_boss?: boolean;
  ending_id?: string;
}

export interface DirectorSpliceNodePayload {
  id?: string;
  x?: number;
  y?: number;
  type?: string;
  stage?: string;
  zone_end?: boolean;
  clear_run_on_win?: boolean;
  ending_id?: string;
  custom_rewards?: NodeCustomRewards;
  story_pack_id?: string;
  custom_level_id?: string;
}

export interface DirectorSpliceReq {
  player_id?: string;
  zone_idx: number;
  from_node_id?: string;
  template: string;
  node?: DirectorSpliceNodePayload;
}

export interface DirectorNodePatchReq {
  player_id?: string;
  zone_idx: number;
  node_id: string;
  type?: string;
  stage?: string;
  next?: string[];
  zone_end?: boolean;
  clear_run_on_win?: boolean;
  ending_id?: string;
  custom_rewards?: NodeCustomRewards | null;
  story_pack_id?: string;
  custom_level_id?: string;
  delete?: boolean;
}

export interface DirectorEndingReq {
  player_id?: string;
  ending_id?: string;
  trigger_victory_settle?: boolean;
}

export interface DirectorSeedReq {
  player_id?: string;
  seed: string;
  apply_to_rules?: boolean;
}

export interface DirectorArchiveSummary {
  id: string;
  title: string;
  note: string;
  outcome: string;
  theme: string;
  theme_name: string;
  seed: string;
  ending_id: string;
  ending_name: string;
  zone_count: number;
  node_count: number;
  splices_count: number;
  duration_sec: number;
  created_at: number;
}

export interface ReportCardOperatorDps {
  char_id: string;
  name: string;
  profession: string;
  phys_dmg: number;
  arts_dmg: number;
  true_dmg: number;
  elem_dmg: number;
  total_dmg: number;
  heal: number;
  dmg_taken: number;
  dps: number;
}

export interface ReportCardZoneDps {
  zone_index: number;
  name: string;
  total_damage: number;
  battle_count: number;
  duration_sec: number;
  victory?: boolean;
}

export interface DirectorReportCard {
  archive_id: string;
  title: string;
  note: string;
  outcome: string;
  theme: string;
  theme_name: string;
  seed: string;
  ending_id: string;
  ending_name: string;
  created_at: number;
  duration_sec: number;
  splices_count: number;
  zone_count: number;
  node_count: number;
  cleared_nodes: number;
  resources: DirectorLiveResources;
  zones: StudioMapZone[];
  relics: Array<{ id: string; name: string; count?: number; layer?: number }>;
  squad: Array<{
    char_id: string;
    name: string;
    profession: string;
    rarity: number;
    level: number;
    evolvePhase: number;
  }>;
  dps_summary: {
    battle_count: number;
    total_damage: number;
    total_heal: number;
    total_taken: number;
    total_dps: number;
    operators: ReportCardOperatorDps[];
    zones: ReportCardZoneDps[];
  };
}

export interface DirectorArchiveSaveReq {
  player_id?: string;
  title?: string;
  note?: string;
  outcome?: string;
}

export interface DirectorConvertPackReq {
  pack_id?: string;
  name?: string;
  description?: string;
  overwrite?: boolean;
}

export interface DirectorReplayReq {
  player_id?: string;
  mode: "apply_map" | "set_seed_only";
  allow_fallback_pack?: boolean;
}

export interface DirectorReplayResp {
  ok?: boolean;
  mode?: string;
  archive_id?: string;
  seed?: string;
  applied_to_live?: boolean;
  pack_id?: string;
  pack?: any;
  zone_count?: number;
  node_count?: number;
  needs_map_refresh?: boolean;
  message?: string;
  [key: string]: unknown;
}

export interface StoryPickerItem {
  id: string;
  name: string;
  theme: string;
  description: string;
}

export interface LevelPickerItem {
  id: string;
  name: string;
  carrier_stage_id: string;
  description: string;
}

export interface RelicCatalogOption {
  id: string;
  name: string;
  usage: string;
  description: string;
}

export interface TicketCatalogOption {
  id: string;
  name: string;
  type: string;
  usage: string;
  description: string;
}

/* ==========================================================================
   Official Theme Label & Preset Fallback Metadata
   ========================================================================== */

export const THEME_LABELS: Record<string, string> = {
  rogue_1: "傀影与猩红孤钻",
  rogue_2: "水月与深蓝之树",
  rogue_3: "探索者的银凇止境",
  rogue_4: "萨卡兹的无终奇语",
  rogue_5: "岁的界园志异",
  rogue_6: "沉沦者的黑流树海",
};

export function resolveThemeName(theme: string, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  return THEME_LABELS[theme] || theme || "集成战略";
}

export const FALLBACK_ZONE_PRESETS: DirectorZonePreset[] = [
  {
    id: "official_diamond",
    name: "官方标准菱形",
    tagline: "平衡发育 · 经典双线收束",
    description: "6 列经典棱镜分叉，兼顾作战、事件、商店与安全屋，末尾收束至层首领。",
    node_count: 11,
    tags: ["经典", "均衡"],
    zone_data: {
      zone_index: 1,
      name: "标准菱形层",
      nodes: [
        { id: "2", x: 0, y: 2, type: "BATTLE", zone_end: false, stage: "", next: ["101", "103"] },
        { id: "101", x: 1, y: 1, type: "BATTLE", zone_end: false, stage: "", next: ["200", "202"] },
        { id: "103", x: 1, y: 3, type: "ENCOUNTER", zone_end: false, stage: "", next: ["202", "204"] },
        { id: "200", x: 2, y: 0, type: "ELITE", zone_end: false, stage: "", next: ["301"] },
        { id: "202", x: 2, y: 2, type: "SHOP", zone_end: false, stage: "", next: ["301", "303"] },
        { id: "204", x: 2, y: 4, type: "TREASURE", zone_end: false, stage: "", next: ["303"] },
        { id: "301", x: 3, y: 1, type: "WISH", zone_end: false, stage: "", next: ["401", "402"] },
        { id: "303", x: 3, y: 3, type: "BATTLE", zone_end: false, stage: "", next: ["402", "403"] },
        { id: "401", x: 4, y: 1, type: "REST", zone_end: false, stage: "", next: ["502"] },
        { id: "402", x: 4, y: 2, type: "ELITE", zone_end: false, stage: "", next: ["502"] },
        { id: "403", x: 4, y: 3, type: "SHOP", zone_end: false, stage: "", next: ["502"] },
        { id: "502", x: 5, y: 2, type: "BOSS", zone_end: true, stage: "", next: [] },
      ],
    },
  },
  {
    id: "official_wide_explore",
    name: "宽域探索扇面",
    tagline: "三轨并进 · 事件祈愿密集",
    description: "宽敞三线自由换道，大量不期而遇、得偿所愿与失落财宝，适合追隐藏结局。",
    node_count: 13,
    tags: ["探索", "事件"],
    zone_data: {
      zone_index: 1,
      name: "宽域探索层",
      nodes: [
        { id: "2", x: 0, y: 2, type: "ENCOUNTER", zone_end: false, stage: "", next: ["100", "102", "104"] },
        { id: "100", x: 1, y: 0, type: "BATTLE", zone_end: false, stage: "", next: ["200", "201"] },
        { id: "102", x: 1, y: 2, type: "WISH", zone_end: false, stage: "", next: ["201", "203"] },
        { id: "104", x: 1, y: 4, type: "TREASURE", zone_end: false, stage: "", next: ["203", "204"] },
        { id: "200", x: 2, y: 0, type: "ENCOUNTER", zone_end: false, stage: "", next: ["301"] },
        { id: "201", x: 2, y: 1, type: "SHOP", zone_end: false, stage: "", next: ["301", "302"] },
        { id: "203", x: 2, y: 3, type: "BATTLE", zone_end: false, stage: "", next: ["302", "303"] },
        { id: "204", x: 2, y: 4, type: "ENCOUNTER", zone_end: false, stage: "", next: ["303"] },
        { id: "301", x: 3, y: 1, type: "TREASURE", zone_end: false, stage: "", next: ["402"] },
        { id: "302", x: 3, y: 2, type: "PORTAL", zone_end: false, stage: "", next: ["402"] },
        { id: "303", x: 3, y: 3, type: "REST", zone_end: false, stage: "", next: ["402"] },
        { id: "402", x: 4, y: 2, type: "BOSS", zone_end: true, stage: "", next: [] },
      ],
    },
  },
  {
    id: "official_elite_gauntlet",
    name: "高压紧急连战",
    tagline: "高危高压 · 紧急作战拉满",
    description: "密集紧急作战与双安全屋休整，高风险高回报，直面最终强敌。",
    node_count: 10,
    tags: ["高压", "紧急"],
    zone_data: {
      zone_index: 1,
      name: "高压连战层",
      nodes: [
        { id: "2", x: 0, y: 2, type: "BATTLE", zone_end: false, stage: "", next: ["101", "103"] },
        { id: "101", x: 1, y: 1, type: "ELITE", zone_end: false, stage: "", next: ["201", "202"] },
        { id: "103", x: 1, y: 3, type: "ELITE", zone_end: false, stage: "", next: ["202", "203"] },
        { id: "201", x: 2, y: 1, type: "ELITE", zone_end: false, stage: "", next: ["301"] },
        { id: "202", x: 2, y: 2, type: "REST", zone_end: false, stage: "", next: ["301", "303"] },
        { id: "203", x: 2, y: 3, type: "BATTLE_SHOP", zone_end: false, stage: "", next: ["303"] },
        { id: "301", x: 3, y: 1, type: "ELITE", zone_end: false, stage: "", next: ["402"] },
        { id: "303", x: 3, y: 3, type: "TREASURE", zone_end: false, stage: "", next: ["402"] },
        { id: "402", x: 4, y: 2, type: "BOSS", zone_end: true, stage: "", next: [] },
      ],
    },
  },
  {
    id: "official_trade_haven",
    name: "行商补给港湾",
    tagline: "藏品成型 · 商店休整祈愿",
    description: "连续诡意行商、得偿所愿与安全屋，专为中后期成型藏品与招募爽局设计。",
    node_count: 9,
    tags: ["商店", "补给"],
    zone_data: {
      zone_index: 1,
      name: "行商补给层",
      nodes: [
        { id: "2", x: 0, y: 2, type: "SHOP", zone_end: false, stage: "", next: ["101", "103"] },
        { id: "101", x: 1, y: 1, type: "TREASURE", zone_end: false, stage: "", next: ["201", "202"] },
        { id: "103", x: 1, y: 3, type: "WISH", zone_end: false, stage: "", next: ["202", "203"] },
        { id: "201", x: 2, y: 1, type: "SHOP", zone_end: false, stage: "", next: ["302"] },
        { id: "202", x: 2, y: 2, type: "REST", zone_end: false, stage: "", next: ["302"] },
        { id: "203", x: 2, y: 3, type: "BATTLE_SHOP", zone_end: false, stage: "", next: ["302"] },
        { id: "302", x: 3, y: 2, type: "BOSS", zone_end: true, stage: "", next: [] },
      ],
    },
  },
  {
    id: "official_boss_express",
    name: "直通终局速通",
    tagline: "极速决战 · 3 步直达首领",
    description: "极简 3 列直通线路：补给商店 + 休整准备后直接挑战终局 Boss，适合测试与速刷。",
    node_count: 5,
    tags: ["速通", "BOSS"],
    zone_data: {
      zone_index: 1,
      name: "终局速通层",
      nodes: [
        { id: "2", x: 0, y: 2, type: "SHOP", zone_end: false, stage: "", next: ["101", "103"] },
        { id: "101", x: 1, y: 1, type: "TREASURE", zone_end: false, stage: "", next: ["202"] },
        { id: "103", x: 1, y: 3, type: "REST", zone_end: false, stage: "", next: ["202"] },
        { id: "202", x: 2, y: 2, type: "BOSS", zone_end: true, stage: "", clear_run_on_win: true, next: [] },
      ],
    },
  },
];

/* ==========================================================================
   Normalizers
   ========================================================================== */

export function toDisplayZoneNum(rawVal: unknown, fallback = 1): number {
  const n = Math.round(safeNum(rawVal, fallback));
  if (n >= 1000) return Math.max(1, n - 999);
  return Math.max(1, n);
}

export function toDisplayFloorNum(rawVal: unknown): number | null {
  if (rawVal === null || rawVal === undefined || rawVal === "") return null;
  const n = Number(rawVal);
  if (!Number.isFinite(n) || n <= 0) return null;
  return toDisplayZoneNum(n, 1);
}

function isPlainRecord(val: unknown): val is Record<string, any> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function normalizePreset(raw: any): DirectorZonePreset {
  const id = String(raw?.id ?? raw?.preset_id ?? "").trim();
  const fallback = FALLBACK_ZONE_PRESETS.find((p) => p.id === id);
  const rawNodes = Array.isArray(raw?.preview_nodes)
    ? raw.preview_nodes
    : Array.isArray(raw?.nodes)
      ? raw.nodes
      : null;
  const rawZone =
    raw?.zone_data ??
    (rawNodes ? { zone_index: 1, name: raw?.name, nodes: rawNodes } : null);
  const zoneData = rawZone
    ? normalizeStudioZone(rawZone, 1)
    : fallback
      ? { ...fallback.zone_data, nodes: fallback.zone_data.nodes.map((n) => ({ ...n, next: [...n.next] })) }
      : { zone_index: 1, name: String(raw?.name || id), nodes: [] };
  return {
    id: id || "custom_preset",
    name: String(raw?.name || fallback?.name || id),
    tagline: String(raw?.tagline ?? raw?.subtitle ?? fallback?.tagline ?? ""),
    description: String(raw?.description ?? raw?.desc ?? fallback?.description ?? ""),
    node_count: safeNum(raw?.node_count, zoneData.nodes.length),
    tags: Array.isArray(raw?.tags)
      ? raw.tags.map((t: unknown) => String(t)).filter(Boolean)
      : fallback?.tags || [],
    zone_data: zoneData,
  };
}

function normalizeLiveZones(rawZones: any, currentZone: number): DirectorLiveZone[] {
  let list: any[] = [];
  if (Array.isArray(rawZones)) {
    list = rawZones;
  } else if (rawZones && typeof rawZones === "object") {
    list = Object.entries(rawZones).map(([key, val]) => {
      const m = String(key).match(/(\d+)/);
      const parsedIdx = m ? Number(m[1]) : 1;
      return val && typeof val === "object"
        ? { zone_id: key, zone_index: parsedIdx, ...(val as Record<string, unknown>) }
        : { zone_id: key, zone_index: parsedIdx, nodes: [] };
    });
  }
  return list
    .map((z, idx) => {
      const floorNum = toDisplayZoneNum(z?.zone_index ?? z?.index ?? z?.zone, idx + 1);
      const norm = normalizeStudioZone({ ...z, zone_index: floorNum }, floorNum);
      const splicedCount =
        typeof z?.spliced_count === "number"
          ? z.spliced_count
          : norm.nodes.filter((n) => n.spliced).length;
      return {
        ...norm,
        zone_index: floorNum,
        name: String(z?.name || `第 ${floorNum} 层`),
        zone_id: z?.zone_id || z?.id ? String(z.zone_id || z.id) : undefined,
        is_current: Boolean(z?.is_current ?? floorNum === currentZone),
        spliced_count: splicedCount,
      };
    })
    .sort((a, b) => a.zone_index - b.zone_index);
}

export function normalizeDirectorLive(raw: any): DirectorLiveState {
  let src: Record<string, any> = {};
  if (isPlainRecord(raw)) {
    if ("active" in raw || "zones" in raw || "property" in raw || "resources" in raw) {
      src = raw;
    } else if (isPlainRecord(raw.live)) {
      src = raw.live;
    } else if (isPlainRecord(raw.state)) {
      src = raw.state;
    } else {
      src = raw;
    }
  }
  const active = Boolean(src?.active);
  const theme = String(src?.theme || "rogue_5");
  const curRaw = src?.cursor || {};
  const currentZone = toDisplayZoneNum(
    src?.current_zone ?? curRaw?.zone ?? src?.zone,
    1,
  );
  const posObj = curRaw?.position || curRaw?.pos || curRaw;
  const cx = posObj && posObj.x != null ? Math.round(safeNum(posObj.x, 0)) : null;
  const cy = posObj && posObj.y != null ? Math.round(safeNum(posObj.y, 0)) : null;
  const cursorNodeId = String(
    curRaw?.node_id ??
      curRaw?.index ??
      (cx != null && cy != null ? nodeIdFor(cx, cy) : ""),
  );

  const resRaw = src?.resources || src?.property || src || {};
  const resources: DirectorLiveResources = {
    gold: Math.round(safeNum(resRaw.gold, 0)),
    hope: Math.round(safeNum(resRaw.hope, 0)),
    hp_current: Math.round(safeNum(resRaw.hp_current ?? resRaw.hp, 0)),
    hp_max: Math.round(safeNum(resRaw.hp_max ?? resRaw.max_hp, 0)),
    shield: Math.round(safeNum(resRaw.shield, 0)),
    capacity: resRaw.capacity != null ? Math.round(safeNum(resRaw.capacity, 0)) : undefined,
    level: resRaw.level != null ? Math.round(safeNum(resRaw.level, 1)) : undefined,
  };

  const zones = normalizeLiveZones(src?.zones ?? src?.map?.zones ?? [], currentZone);
  const totalSplices =
    src?.spliced_count != null
      ? Math.round(safeNum(src.spliced_count, 0))
      : src?.splices_count != null
        ? Math.round(safeNum(src.splices_count, 0))
        : src?.splice_count != null
          ? Math.round(safeNum(src.splice_count, 0))
          : Array.isArray(src?.splices)
            ? src.splices.length
            : zones.reduce((acc, z) => acc + (z.spliced_count || 0), 0);

  const endingsRaw = Array.isArray(src?.available_endings)
    ? src.available_endings
    : Array.isArray(src?.endings)
      ? src.endings
      : [];
  const availableEndings: DirectorEndingOption[] = endingsRaw
    .map((e: any) => ({
      id: String(e?.id ?? e?.ending_id ?? ""),
      name: String(e?.name ?? e?.title ?? e?.id ?? ""),
      desc: e?.desc ? String(e.desc) : undefined,
    }))
    .filter((e: DirectorEndingOption) => Boolean(e.id));

  const relicsRaw = Array.isArray(src?.relics) ? src.relics : [];
  const relics = relicsRaw.map((r: any) => ({
    id: String(r?.id ?? r?.relic_id ?? ""),
    name: String(r?.name ?? r?.id ?? ""),
    count: r?.count != null ? Math.round(safeNum(r.count, 1)) : undefined,
    layer: r?.layer != null ? Math.round(safeNum(r.layer, 0)) : undefined,
  }));

  const squadRaw = Array.isArray(src?.squad)
    ? src.squad
    : Array.isArray(src?.troop)
      ? src.troop
      : Array.isArray(src?.chars)
        ? src.chars
        : [];
  const squad = squadRaw.map((c: any) => ({
    char_id: String(c?.char_id ?? c?.charId ?? c?.id ?? ""),
    name: String(c?.name ?? c?.char_name ?? c?.charId ?? c?.char_id ?? ""),
    profession: c?.profession ? String(c.profession) : undefined,
    rarity: c?.rarity ?? c?.stars,
    level: c?.level != null ? Math.round(safeNum(c.level, 1)) : undefined,
    evolvePhase: c?.evolvePhase != null ? Math.round(safeNum(c.evolvePhase, 0)) : undefined,
  }));

  const triggerLogRaw = Array.isArray(src?.trigger_log) ? src.trigger_log : [];
  const triggerLog: DirectorTriggerLogEntry[] = triggerLogRaw
    .filter((item: any) => item && typeof item === "object")
    .map((item: any) => ({
      ts: Math.round(safeNum(item.ts, 0)),
      rule_id: String(item.rule_id || ""),
      rule_name: String(item.rule_name || item.rule_id || "剧本规则"),
      event: String(item.event || ""),
      zone: Math.max(1, Math.round(safeNum(item.zone, 1))),
      summary: String(item.summary || ""),
    }));

  const firedTriggers = Array.isArray(src?.fired_triggers)
    ? src.fired_triggers.map((x: unknown) => String(x)).filter(Boolean)
    : [];

  return {
    active,
    player_id: String(src?.player_id ?? src?.player ?? ""),
    theme,
    theme_name: resolveThemeName(theme, src?.theme_name),
    current_zone: currentZone,
    cursor: {
      zone: currentZone,
      node_id: cursorNodeId,
      x: cx,
      y: cy,
    },
    seed: String(src?.seed ?? src?.run_seed ?? ""),
    rules_seed: String(src?.rules_seed ?? ""),
    target_ending: String(src?.to_ending ?? src?.target_ending ?? src?.ending_id ?? src?.ending ?? ""),
    resources,
    splices_count: totalSplices,
    zones,
    available_endings: availableEndings,
    run_id: String(src?.run_id ?? ""),
    started_at: src?.started_at != null ? safeNum(src.started_at, 0) : undefined,
    relics,
    squad,
    trigger_log: triggerLog,
    fired_triggers: firedTriggers,
  };
}

function normalizeArchiveSummary(raw: any): DirectorArchiveSummary {
  const theme = String(raw?.theme || "rogue_5");
  return {
    id: String(raw?.id ?? raw?.archive_id ?? ""),
    title: String(raw?.title || raw?.name || `种子档案 ${String(raw?.id ?? "").slice(-6)}`),
    note: String(raw?.note ?? raw?.description ?? ""),
    outcome: String(raw?.outcome || "in_progress").toLowerCase(),
    theme,
    theme_name: resolveThemeName(theme, raw?.theme_name),
    seed: String(raw?.seed || ""),
    ending_id: String(raw?.ending_id ?? raw?.target_ending ?? ""),
    ending_name: String(raw?.ending_name ?? raw?.ending_id ?? ""),
    zone_count: Math.round(safeNum(raw?.zones_count ?? raw?.zone_count ?? raw?.zones?.length, 0)),
    node_count: Math.round(safeNum(raw?.nodes_count ?? raw?.node_count, 0)),
    splices_count: Math.round(safeNum(raw?.spliced_count ?? raw?.splices_count ?? raw?.splice_count, 0)),
    duration_sec: safeNum(raw?.duration_sec ?? raw?.duration, 0),
    created_at: Math.round(safeNum(raw?.created_at ?? raw?.timestamp ?? raw?.saved_at, 0)),
  };
}

function normalizeReportCard(raw: any, fallbackId: string): DirectorReportCard {
  const card = raw?.report_card || raw?.card || raw?.archive || raw || {};
  const theme = String(card.theme || "rogue_5");
  const zones = normalizeLiveZones(
    card.route_zones ?? card.zones ?? card.map?.zones ?? [],
    1,
  );
  const resRaw = card.resources || card.final_resources || card.property || {};
  const dpsRaw = card.dps_summary || card.dps || card.battle_summary || {};
  const opsRaw = Array.isArray(dpsRaw.operators)
    ? dpsRaw.operators
    : Array.isArray(card.operators_dps)
      ? card.operators_dps
      : [];
  const zonesDpsRaw = Array.isArray(dpsRaw.zones)
    ? dpsRaw.zones
    : Array.isArray(dpsRaw.zone_battles)
      ? dpsRaw.zone_battles
      : Array.isArray(card.zones_dps)
        ? card.zones_dps
        : [];

  const operators: ReportCardOperatorDps[] = opsRaw
    .map((o: any) => {
      const phys = safeNum(o?.phys_dmg ?? o?.physical, 0);
      const arts = safeNum(o?.arts_dmg ?? o?.magic, 0);
      const trueDmg = safeNum(o?.true_dmg ?? o?.true_damage, 0);
      const elem = safeNum(o?.elem_dmg ?? o?.element, 0);
      const total = safeNum(o?.total_dmg ?? o?.total_damage ?? o?.damage, phys + arts + trueDmg + elem);
      return {
        char_id: String(o?.char_id ?? o?.id ?? ""),
        name: String(o?.char_name ?? o?.name ?? o?.char_id ?? "干员"),
        profession: String(o?.profession ?? ""),
        phys_dmg: phys,
        arts_dmg: arts,
        true_dmg: trueDmg,
        elem_dmg: elem,
        total_dmg: total,
        heal: safeNum(o?.heal ?? o?.total_heal, 0),
        dmg_taken: safeNum(o?.dmg_taken ?? o?.taken, 0),
        dps: safeNum(o?.avg_dps ?? o?.dps, 0),
      };
    })
    .sort((a: ReportCardOperatorDps, b: ReportCardOperatorDps) => b.total_dmg - a.total_dmg || b.heal - a.heal);

  const zonesDps: ReportCardZoneDps[] = zonesDpsRaw.map((z: any, i: number) => {
    const floorNum = toDisplayZoneNum(z?.zone_index ?? z?.zone, i + 1);
    return {
      zone_index: floorNum,
      name: String(
        z?.stage_code && z?.stage_name
          ? `${z.stage_code} ${z.stage_name}`
          : z?.stage_name || z?.name || `Zone ${floorNum}`,
      ),
      total_damage: safeNum(z?.total_damage ?? z?.damage, 0),
      battle_count: Math.round(safeNum(z?.battle_count ?? z?.battles, 1)),
      duration_sec: safeNum(z?.duration_sec ?? z?.duration, 0),
      victory: typeof z?.victory === "boolean" ? z.victory : undefined,
    };
  });

  const relicsRaw = Array.isArray(card.relics) ? card.relics : [];
  const relics = relicsRaw.map((r: any) =>
    typeof r === "string"
      ? { id: r, name: r }
      : {
          id: String(r?.id ?? r?.relic_id ?? ""),
          name: String(r?.name ?? r?.id ?? ""),
          count: r?.count != null ? Math.round(safeNum(r.count, 1)) : undefined,
          layer: r?.layer != null ? Math.round(safeNum(r.layer, 0)) : undefined,
        },
  );

  const squadRaw = Array.isArray(card.squad)
    ? card.squad
    : Array.isArray(card.troop)
      ? card.troop
      : Array.isArray(card.roster)
        ? card.roster
        : Array.isArray(card.chars)
          ? card.chars
          : [];
  const squad = squadRaw.map((c: any) => ({
    char_id: String(c?.char_id ?? c?.charId ?? c?.id ?? ""),
    name: String(c?.name ?? c?.char_name ?? c?.charId ?? c?.char_id ?? "干员"),
    profession: String(c?.profession ?? ""),
    rarity: Math.max(1, Math.min(6, Math.round(safeNum(c?.stars ?? c?.rarity, 6)))),
    level: Math.round(safeNum(c?.level, 1)),
    evolvePhase: Math.round(safeNum(c?.evolvePhase ?? c?.evolve_phase, 0)),
  }));

  const totalNodes = zones.reduce((acc, z) => acc + z.nodes.length, 0);
  const clearedNodes =
    card.cleared_nodes != null
      ? Math.round(safeNum(card.cleared_nodes, 0))
      : zones.reduce((acc, z) => acc + z.nodes.filter((n) => n.visited).length, 0);

  return {
    archive_id: String(card.archive_id ?? card.id ?? fallbackId),
    title: String(card.title || card.name || "肉鸽通关战报"),
    note: String(card.note ?? ""),
    outcome: String(card.outcome || "in_progress").toLowerCase(),
    theme,
    theme_name: resolveThemeName(theme, card.theme_name),
    seed: String(card.seed || ""),
    ending_id: String(card.ending_id ?? card.target_ending ?? ""),
    ending_name: String(card.ending_name ?? card.ending_id ?? ""),
    created_at: Math.round(safeNum(card.created_at ?? card.timestamp, 0)),
    duration_sec: safeNum(card.duration_sec ?? card.duration, 0),
    splices_count: Math.round(safeNum(card.spliced_count ?? card.splices_count ?? card.splice_count, 0)),
    zone_count: Math.round(safeNum(card.zones_count ?? card.zone_count, zones.length)),
    node_count: Math.round(safeNum(card.nodes_count ?? card.node_count, totalNodes)),
    cleared_nodes: clearedNodes,
    resources: {
      gold: Math.round(safeNum(resRaw.gold, 0)),
      hope: Math.round(safeNum(resRaw.hope, 0)),
      hp_current: Math.round(safeNum(resRaw.hp_current ?? resRaw.hp, 0)),
      hp_max: Math.round(safeNum(resRaw.hp_max ?? resRaw.max_hp, 0)),
      shield: Math.round(safeNum(resRaw.shield, 0)),
    },
    zones,
    relics,
    squad,
    dps_summary: {
      battle_count: Math.round(
        safeNum(
          dpsRaw.battles_count ?? dpsRaw.battle_count ?? dpsRaw.battles,
          zonesDps.length,
        ),
      ),
      total_damage: safeNum(dpsRaw.total_damage, operators.reduce((s, o) => s + o.total_dmg, 0)),
      total_heal: safeNum(dpsRaw.total_heal, operators.reduce((s, o) => s + o.heal, 0)),
      total_taken: safeNum(dpsRaw.total_taken, operators.reduce((s, o) => s + o.dmg_taken, 0)),
      total_dps: safeNum(dpsRaw.total_dps, operators.reduce((s, o) => s + o.dps, 0)),
      operators,
      zones: zonesDps,
    },
  };
}

/* ==========================================================================
   Director API Functions (Mounted on /api/admin/* FastAPI routers)
   ========================================================================== */

export async function getDirectorPresets(theme?: string): Promise<DirectorZonePreset[]> {
  try {
    const data = await api<any>(`/api/admin/studio/director/presets${qp({ theme })}`);
    const list = Array.isArray(data) ? data : data?.presets || data?.items || [];
    if (Array.isArray(list) && list.length > 0) {
      return list.map(normalizePreset);
    }
  } catch {
    // Graceful fallback to official preset blueprints when endpoint is offline
  }
  return FALLBACK_ZONE_PRESETS;
}

export async function getDirectorLive(playerId?: string): Promise<DirectorLiveState> {
  const data = await api<any>(
    `/api/admin/studio/director/live${qp({ player_id: playerId })}`,
  );
  return normalizeDirectorLive(data);
}

export async function applyDirectorZone(req: DirectorZoneReq): Promise<any> {
  return api<any>("/api/admin/studio/director/zone", {
    method: "POST",
    body: {
      ...req,
      player_id: req.player_id || undefined,
    },
  });
}

export async function spliceDirectorNode(req: DirectorSpliceReq): Promise<any> {
  const cleanNode = req.node
    ? {
        ...req.node,
        custom_rewards: req.node.custom_rewards
          ? normalizeCustomRewards(req.node.custom_rewards)
          : undefined,
      }
    : undefined;
  return api<any>("/api/admin/studio/director/splice", {
    method: "POST",
    body: {
      player_id: req.player_id || undefined,
      zone_idx: req.zone_idx,
      from_node_id: req.from_node_id || undefined,
      template: req.template,
      node: cleanNode,
    },
  });
}

export async function patchDirectorNode(req: DirectorNodePatchReq): Promise<any> {
  const body: Record<string, unknown> = {
    player_id: req.player_id || undefined,
    zone_idx: req.zone_idx,
    node_id: req.node_id,
  };
  if (req.delete) {
    body.delete = true;
  } else {
    if (req.type !== undefined) body.type = req.type;
    if (req.stage !== undefined) body.stage = req.stage;
    if (req.next !== undefined) body.next = req.next;
    if (req.zone_end !== undefined) body.zone_end = req.zone_end;
    if (req.clear_run_on_win !== undefined) body.clear_run_on_win = req.clear_run_on_win;
    if (req.ending_id !== undefined) body.ending_id = req.ending_id;
    if (req.custom_rewards !== undefined) {
      body.custom_rewards = req.custom_rewards
        ? normalizeCustomRewards(req.custom_rewards) ?? null
        : null;
    }
    if (req.story_pack_id !== undefined) body.story_pack_id = req.story_pack_id;
    if (req.custom_level_id !== undefined) body.custom_level_id = req.custom_level_id;
  }
  return api<any>("/api/admin/studio/director/node", {
    method: "POST",
    body,
  });
}

export async function updateDirectorEnding(req: DirectorEndingReq): Promise<any> {
  return api<any>("/api/admin/studio/director/ending", {
    method: "POST",
    body: {
      player_id: req.player_id || undefined,
      ending_id: req.ending_id || undefined,
      trigger_victory_settle: Boolean(req.trigger_victory_settle),
    },
  });
}

export async function updateDirectorSeed(req: DirectorSeedReq): Promise<any> {
  return api<any>("/api/admin/studio/director/seed", {
    method: "POST",
    body: {
      player_id: req.player_id || undefined,
      seed: req.seed,
      apply_to_rules: Boolean(req.apply_to_rules),
    },
  });
}

/* ==========================================================================
   Run Archive Library & Battle Report Card APIs
   ========================================================================== */

export async function listDirectorArchives(): Promise<DirectorArchiveSummary[]> {
  const data = await api<any>("/api/admin/studio/director/archives");
  const list = Array.isArray(data) ? data : data?.archives || data?.items || [];
  return list.map(normalizeArchiveSummary);
}

export async function saveDirectorArchive(req: DirectorArchiveSaveReq): Promise<any> {
  return api<any>("/api/admin/studio/director/archives", {
    method: "POST",
    body: {
      player_id: req.player_id || undefined,
      title: req.title?.trim() || undefined,
      note: req.note?.trim() || undefined,
      outcome: req.outcome || "in_progress",
    },
  });
}

export async function getDirectorArchive(archiveId: string): Promise<any> {
  return api<any>(`/api/admin/studio/director/archives/${encodeURIComponent(archiveId)}`);
}

export async function getDirectorReportCard(archiveId: string): Promise<DirectorReportCard> {
  try {
    const data = await api<any>(
      `/api/admin/studio/director/archives/${encodeURIComponent(archiveId)}/report-card`,
    );
    return normalizeReportCard(data, archiveId);
  } catch {
    const raw = await getDirectorArchive(archiveId);
    return normalizeReportCard(raw, archiveId);
  }
}

export async function deleteDirectorArchive(archiveId: string): Promise<any> {
  return api<any>(`/api/admin/studio/director/archives/${encodeURIComponent(archiveId)}`, {
    method: "DELETE",
  });
}

export async function convertArchiveToPack(
  archiveId: string,
  req: DirectorConvertPackReq = {},
): Promise<{ pack_id: string; pack?: any }> {
  const body: Record<string, unknown> = {
    pack_id: req.pack_id?.trim() || undefined,
    name: req.name?.trim() || undefined,
    description: req.description?.trim() || undefined,
  };
  if (req.overwrite !== undefined) {
    body.overwrite = Boolean(req.overwrite);
  }
  const res = await api<any>(
    `/api/admin/studio/director/archives/${encodeURIComponent(archiveId)}/convert-pack`,
    {
      method: "POST",
      body,
    },
  );
  const packId = String(res?.pack_id ?? res?.pack?.id ?? res?.id ?? "");
  return { pack_id: packId, pack: res?.pack };
}

export async function replayDirectorArchive(
  archiveId: string,
  req: DirectorReplayReq,
): Promise<DirectorReplayResp> {
  const body: Record<string, unknown> = {
    player_id: req.player_id || undefined,
    mode: req.mode,
  };
  if (req.allow_fallback_pack !== undefined) {
    body.allow_fallback_pack = Boolean(req.allow_fallback_pack);
  }
  return api<DirectorReplayResp>(
    `/api/admin/studio/director/archives/${encodeURIComponent(archiveId)}/replay`,
    {
      method: "POST",
      body,
    },
  );
}

/* ==========================================================================
   Reference Pickers (Stories, Levels, Relics Catalog, Endings, Stages)
   ========================================================================== */

export async function listStudioStoriesPicker(): Promise<StoryPickerItem[]> {
  try {
    const data = await api<any>("/api/admin/studio/stories");
    const list = Array.isArray(data) ? data : data?.stories || data?.items || [];
    return list
      .map((s: any) => ({
        id: String(s?.id ?? ""),
        name: String(s?.name ?? s?.title ?? s?.id ?? ""),
        theme: String(s?.theme ?? ""),
        description: String(s?.description ?? s?.desc ?? ""),
      }))
      .filter((s: StoryPickerItem) => Boolean(s.id));
  } catch {
    return [];
  }
}

export async function listStudioLevelsPicker(): Promise<LevelPickerItem[]> {
  try {
    const data = await api<any>("/api/admin/studio/levels");
    const list = Array.isArray(data) ? data : data?.levels || data?.items || [];
    return list
      .map((lv: any) => ({
        id: String(lv?.id ?? ""),
        name: String(lv?.name ?? lv?.title ?? lv?.id ?? ""),
        carrier_stage_id: String(lv?.carrier_stage_id ?? lv?.stage_id ?? ""),
        description: String(lv?.description ?? lv?.desc ?? ""),
      }))
      .filter((lv: LevelPickerItem) => Boolean(lv.id));
  } catch {
    return [];
  }
}

export async function searchRelicsCatalog(
  theme: string,
  q = "",
  limit = 50,
): Promise<RelicCatalogOption[]> {
  try {
    const data = await api<any>(
      `/api/admin/rlv2/catalog${qp({ theme: theme || "rogue_5", q: q.trim(), kind: "relic", limit })}`,
    );
    const list = Array.isArray(data) ? data : data?.items || data?.relics || [];
    return list
      .map((r: any) => ({
        id: String(r?.id ?? r?.relic_id ?? ""),
        name: String(r?.name ?? r?.id ?? ""),
        usage: String(r?.usage ?? ""),
        description: String(r?.description ?? r?.desc ?? ""),
      }))
      .filter((r: RelicCatalogOption) => Boolean(r.id));
  } catch {
    return [];
  }
}

export async function searchTicketsCatalog(
  theme: string,
  q = "",
  limit = 100,
): Promise<TicketCatalogOption[]> {
  try {
    const data = await api<any>(
      `/api/admin/rlv2/catalog${qp({ theme: theme || "rogue_5", q: q.trim(), kind: "ticket", limit })}`,
    );
    const list = Array.isArray(data) ? data : data?.items || [];
    return list
      .map((t: any) => ({
        id: String(t?.id ?? ""),
        name: String(t?.name ?? t?.id ?? ""),
        type: String(t?.type ?? ""),
        usage: String(t?.usage ?? ""),
        description: String(t?.description ?? t?.desc ?? ""),
      }))
      .filter((t: TicketCatalogOption) => Boolean(t.id));
  } catch {
    return [];
  }
}

export async function listThemeEndings(theme: string): Promise<DirectorEndingOption[]> {
  try {
    const data = await api<any>(`/api/admin/rlv2/endings${qp({ theme: theme || "rogue_5" })}`);
    const list = Array.isArray(data) ? data : data?.endings || data?.items || [];
    return list
      .map((e: any) => ({
        id: String(e?.id ?? e?.ending_id ?? ""),
        name: String(e?.name ?? e?.title ?? e?.id ?? ""),
        desc: e?.desc ? String(e.desc) : undefined,
      }))
      .filter((e: DirectorEndingOption) => Boolean(e.id));
  } catch {
    return [];
  }
}

export async function searchDirectorStages(
  theme: string,
  q = "",
  kind = "",
): Promise<StudioStageOption[]> {
  const data = await api<any>(
    `/api/admin/studio/stages${qp({ theme: theme || "rogue_5", q: q.trim(), kind, limit: 50 })}`,
  );
  const list = Array.isArray(data) ? data : data?.stages || data?.items || [];
  return list.slice(0, 50).map((st: any) => ({
    stage_id: String(st?.stage_id || st?.id || st?.level_id || ""),
    code: String(st?.code || ""),
    name: String(st?.name || st?.stage_id || ""),
    kind: st?.kind,
    is_boss: Boolean(st?.is_boss || st?.kind === "boss"),
  }));
}

/* ==========================================================================
   Module 2C-1: Conditional Scripted Trigger Rules APIs
   ========================================================================== */

function normalizeTriggerRule(raw: any): DirectorTriggerRule {
  const whenRaw = raw?.when && typeof raw.when === "object" ? raw.when : {};
  const thenRaw = Array.isArray(raw?.then) ? raw.then : [];
  return {
    id: String(raw?.id || ""),
    name: String(raw?.name || raw?.id || "条件触发规则"),
    enabled: raw?.enabled !== false,
    theme: String(raw?.theme || ""),
    once_per_run: raw?.once_per_run !== false,
    description: String(raw?.description || ""),
    when: {
      event: (whenRaw.event as DirectorTriggerEvent) || "enter_zone",
      zone: whenRaw.zone != null && whenRaw.zone !== "" ? Number(whenRaw.zone) : null,
      stage_id: whenRaw.stage_id ? String(whenRaw.stage_id) : "",
      node_type: whenRaw.node_type ? String(whenRaw.node_type) : "",
      has_relic: whenRaw.has_relic ? String(whenRaw.has_relic) : "",
      missing_relic: whenRaw.missing_relic ? String(whenRaw.missing_relic) : "",
      min_gold:
        whenRaw.min_gold != null && whenRaw.min_gold !== "" ? Number(whenRaw.min_gold) : null,
      min_hope:
        whenRaw.min_hope != null && whenRaw.min_hope !== "" ? Number(whenRaw.min_hope) : null,
    },
    then: thenRaw
      .filter((a: any) => a && typeof a === "object" && a.kind)
      .map((a: any) => ({ ...a, kind: a.kind as DirectorTriggerActionKind })),
  };
}

export async function listDirectorTriggers(playerId?: string): Promise<DirectorTriggersListResp> {
  const data = await api<any>(
    `/api/admin/studio/director/triggers${qp({ player_id: playerId || undefined })}`,
  );
  const rulesRaw = Array.isArray(data?.rules) ? data.rules : [];
  const tplRaw = Array.isArray(data?.templates) ? data.templates : [];
  const logRaw = Array.isArray(data?.trigger_log) ? data.trigger_log : [];
  const firedRaw = Array.isArray(data?.fired_triggers) ? data.fired_triggers : [];
  return {
    ok: data?.ok !== false,
    rules: rulesRaw.map(normalizeTriggerRule),
    templates: tplRaw.map(normalizeTriggerRule),
    trigger_log: logRaw
      .filter((item: any) => item && typeof item === "object")
      .map((item: any) => ({
        ts: Math.round(safeNum(item.ts, 0)),
        rule_id: String(item.rule_id || ""),
        rule_name: String(item.rule_name || item.rule_id || ""),
        event: String(item.event || ""),
        zone: Math.max(1, Math.round(safeNum(item.zone, 1))),
        summary: String(item.summary || ""),
      })),
    fired_triggers: firedRaw.map((x: unknown) => String(x)).filter(Boolean),
  };
}

export async function saveDirectorTrigger(
  rule: DirectorTriggerRule,
): Promise<{ ok: boolean; rule: DirectorTriggerRule; rules: DirectorTriggerRule[] }> {
  const data = await api<any>("/api/admin/studio/director/triggers", {
    method: "POST",
    body: rule,
  });
  return {
    ok: data?.ok !== false,
    rule: normalizeTriggerRule(data?.rule || rule),
    rules: Array.isArray(data?.rules) ? data.rules.map(normalizeTriggerRule) : [],
  };
}

export async function createDirectorTriggerFromTemplate(
  templateId: string,
): Promise<{ ok: boolean; rule: DirectorTriggerRule; rules: DirectorTriggerRule[] }> {
  const data = await api<any>("/api/admin/studio/director/triggers/from-template", {
    method: "POST",
    body: { template_id: templateId },
  });
  return {
    ok: data?.ok !== false,
    rule: normalizeTriggerRule(data?.rule || {}),
    rules: Array.isArray(data?.rules) ? data.rules.map(normalizeTriggerRule) : [],
  };
}

export async function toggleDirectorTrigger(
  ruleId: string,
  enabled: boolean,
): Promise<{ ok: boolean; rule: DirectorTriggerRule; rules: DirectorTriggerRule[] }> {
  const data = await api<any>(
    `/api/admin/studio/director/triggers/${encodeURIComponent(ruleId)}/toggle`,
    {
      method: "POST",
      body: { enabled },
    },
  );
  return {
    ok: data?.ok !== false,
    rule: normalizeTriggerRule(data?.rule || {}),
    rules: Array.isArray(data?.rules) ? data.rules.map(normalizeTriggerRule) : [],
  };
}

export async function deleteDirectorTrigger(
  ruleId: string,
): Promise<{ ok: boolean; deleted: string; rules: DirectorTriggerRule[] }> {
  const data = await api<any>(
    `/api/admin/studio/director/triggers/${encodeURIComponent(ruleId)}`,
    {
      method: "DELETE",
    },
  );
  return {
    ok: data?.ok !== false,
    deleted: String(data?.deleted || ruleId),
    rules: Array.isArray(data?.rules) ? data.rules.map(normalizeTriggerRule) : [],
  };
}

export async function fireDirectorTrigger(
  ruleId: string,
  playerId?: string,
  force = true,
): Promise<{
  ok: boolean;
  fired: boolean;
  entry?: DirectorTriggerLogEntry;
  trigger_log: DirectorTriggerLogEntry[];
  fired_triggers: string[];
}> {
  const data = await api<any>(
    `/api/admin/studio/director/triggers/${encodeURIComponent(ruleId)}/fire`,
    {
      method: "POST",
      body: {
        player_id: playerId || undefined,
        force,
      },
    },
  );
  const logRaw = Array.isArray(data?.trigger_log) ? data.trigger_log : [];
  return {
    ok: data?.ok !== false,
    fired: Boolean(data?.fired),
    entry: data?.entry,
    trigger_log: logRaw.map((item: any) => ({
      ts: Math.round(safeNum(item?.ts, 0)),
      rule_id: String(item?.rule_id || ""),
      rule_name: String(item?.rule_name || item?.rule_id || ""),
      event: String(item?.event || ""),
      zone: Math.max(1, Math.round(safeNum(item?.zone, 1))),
      summary: String(item?.summary || ""),
    })),
    fired_triggers: Array.isArray(data?.fired_triggers)
      ? data.fired_triggers.map((x: unknown) => String(x)).filter(Boolean)
      : [],
  };
}

export type { StudioMapNode, StudioMapZone };
