/* Studio S2 Roguelike Map Types, Constants, Normalizers & Auto-Layout */

import { safeNum } from "../../api/client";

export const STUDIO_GRID_COLS = 8;
export const STUDIO_GRID_ROWS = 5;
export const STUDIO_PAD_X = 72;
export const STUDIO_STEP_X = 105;
export const STUDIO_PAD_Y = 56;
export const STUDIO_STEP_Y = 74;

export type StudioNodeType =
  | "BATTLE"
  | "ELITE"
  | "BOSS"
  | "SHOP"
  | "REST"
  | "ENCOUNTER"
  | "TREASURE"
  | "WISH"
  | "SACRIFICE"
  | "BATTLE_SHOP"
  | "PORTAL";

export interface StudioNodeTypeMeta {
  key: StudioNodeType;
  short: string;
  label: string;
  color: string;
  fillDark: string;
  fillLight: string;
  strokeDark: string;
  strokeLight: string;
  isElite?: boolean;
  isBoss?: boolean;
}

export const STUDIO_NODE_TYPES: Record<StudioNodeType, StudioNodeTypeMeta> = {
  BATTLE: {
    key: "BATTLE",
    short: "战斗",
    label: "BATTLE · 战斗 (作战)",
    color: "#f5c518",
    fillDark: "#241d0a",
    fillLight: "#fef3c7",
    strokeDark: "#f5c518",
    strokeLight: "#b45309",
  },
  ELITE: {
    key: "ELITE",
    short: "紧急",
    label: "ELITE · 紧急 (紧急作战)",
    color: "#e53945",
    fillDark: "#2c0d11",
    fillLight: "#fee2e2",
    strokeDark: "#e53945",
    strokeLight: "#be123c",
    isElite: true,
  },
  BOSS: {
    key: "BOSS",
    short: "首领",
    label: "BOSS · 首领 (险路恶敌)",
    color: "#ffd24c",
    fillDark: "#380a0f",
    fillLight: "#7f1d1d",
    strokeDark: "#e53945",
    strokeLight: "#b91c1c",
    isBoss: true,
  },
  SHOP: {
    key: "SHOP",
    short: "商店",
    label: "SHOP · 商店 (诡意行商)",
    color: "#18b8e8",
    fillDark: "#0a212b",
    fillLight: "#e0f2fe",
    strokeDark: "#22d3ee",
    strokeLight: "#0369a1",
  },
  REST: {
    key: "REST",
    short: "休整",
    label: "REST · 休整 (安全屋)",
    color: "#19c37d",
    fillDark: "#0a241b",
    fillLight: "#d1fae5",
    strokeDark: "#19c37d",
    strokeLight: "#047857",
  },
  ENCOUNTER: {
    key: "ENCOUNTER",
    short: "事件",
    label: "ENCOUNTER · 事件 (不期而遇)",
    color: "#a78bfa",
    fillDark: "#1c1630",
    fillLight: "#ede9fe",
    strokeDark: "#a78bfa",
    strokeLight: "#6d28d9",
  },
  TREASURE: {
    key: "TREASURE",
    short: "宝藏",
    label: "TREASURE · 宝藏 (失落财宝)",
    color: "#ffd24c",
    fillDark: "#2b220a",
    fillLight: "#fef9c3",
    strokeDark: "#ffd24c",
    strokeLight: "#a16207",
  },
  WISH: {
    key: "WISH",
    short: "祈愿",
    label: "WISH · 祈愿 (得偿所愿)",
    color: "#f472b6",
    fillDark: "#2b1121",
    fillLight: "#fce7f3",
    strokeDark: "#f472b6",
    strokeLight: "#be185d",
  },
  SACRIFICE: {
    key: "SACRIFICE",
    short: "献祭",
    label: "SACRIFICE · 献祭 (幕间/献祭)",
    color: "#fb7185",
    fillDark: "#2e1017",
    fillLight: "#ffe4e6",
    strokeDark: "#fb7185",
    strokeLight: "#be123c",
  },
  BATTLE_SHOP: {
    key: "BATTLE_SHOP",
    short: "战商",
    label: "BATTLE_SHOP · 战商 (先战后商)",
    color: "#2dd4bf",
    fillDark: "#0b2523",
    fillLight: "#ccfbf1",
    strokeDark: "#2dd4bf",
    strokeLight: "#0f766e",
  },
  PORTAL: {
    key: "PORTAL",
    short: "传送",
    label: "PORTAL · 传送 (兴致盎然/传送)",
    color: "#60a5fa",
    fillDark: "#121e33",
    fillLight: "#dbeafe",
    strokeDark: "#60a5fa",
    strokeLight: "#1d4ed8",
  },
};

export const STUDIO_NODE_TYPE_LIST: StudioNodeTypeMeta[] = Object.values(STUDIO_NODE_TYPES);

export const STUDIO_NODE_TYPE_INT_TO_NAME: Record<number, StudioNodeType> = {
  1: "BATTLE",
  2: "ELITE",
  4: "BOSS",
  8: "SHOP",
  16: "REST",
  32: "ENCOUNTER",
  64: "TREASURE",
  512: "WISH",
  1024: "SACRIFICE",
  4096: "BATTLE_SHOP",
  8192: "PORTAL",
};

export const ROGUE_THEMES = [
  { value: "rogue_1", label: "rogue_1 傀影与猩红孤钻" },
  { value: "rogue_2", label: "rogue_2 水月与深蓝之树" },
  { value: "rogue_3", label: "rogue_3 探索者的银凇止境" },
  { value: "rogue_4", label: "rogue_4 萨卡兹的无终奇语" },
  { value: "rogue_5", label: "rogue_5 岁的界园志异" },
  { value: "rogue_6", label: "rogue_6 沉沦者的黑流树海" },
] as const;

export interface NodeCustomRewards {
  gold?: number;
  hope?: number;
  hp?: number;
  shield?: number;
  relics?: string[];
  tickets?: string[];
  replace_default_rewards?: boolean;
}

export interface StudioMapNode {
  id: string;
  x: number;
  y: number;
  type: StudioNodeType;
  zone_end: boolean;
  stage: string;
  next: string[];
  clear_run_on_win?: boolean;
  ending_id?: string;
  custom_rewards?: NodeCustomRewards | null;
  story_pack_id?: string;
  custom_level_id?: string;
  spliced?: boolean;
  visited?: boolean;
  state?: number;
  label?: string;
}

export interface StudioMapZone {
  zone_index: number;
  name: string;
  nodes: StudioMapNode[];
}

export interface StudioStartBonus {
  gold: number;
  hope: number;
  hp: number;
  shield: number;
  relics: string[];
  [key: string]: unknown;
}

export interface StudioMapPack {
  id: string;
  name: string;
  theme: string;
  description: string;
  builtin: boolean;
  start_bonus: StudioStartBonus;
  zones: StudioMapZone[];
}

export interface StudioPackSummary {
  id: string;
  name?: string;
  theme?: string;
  builtin?: boolean;
  is_builtin?: boolean;
  zones?: unknown[];
  [key: string]: unknown;
}

export interface StudioStageOption {
  stage_id: string;
  code: string;
  name: string;
  kind?: string;
  is_boss?: boolean;
}

export interface StudioRulesState {
  endless_mode: boolean;
  custom_seed: string;
  chaos_blind_shop: boolean;
  chaos_locked_squad: boolean;
  chaos_gacha_recruit: boolean;
  active_pack_id: string;
}

export interface StudioTechNode {
  id: string;
  branch: string;
  name: string;
  desc: string;
  enabled: boolean;
}

export const STUDIO_TECH_BRANCHES = [
  { key: "economy", label: "经济", code: "ECO", tone: "amber" as const, aliases: ["economy", "econ", "gold", "经济"] },
  { key: "recruit", label: "招募", code: "REC", tone: "cyan" as const, aliases: ["recruit", "recruitment", "squad", "招募"] },
  { key: "combat", label: "战力", code: "CMB", tone: "crimson" as const, aliases: ["combat", "power", "battle", "战力", "战斗"] },
  { key: "explore", label: "探索", code: "EXP", tone: "emerald" as const, aliases: ["explore", "exploration", "map", "探索"] },
];

export function nodeIdFor(x: number, y: number): string {
  return x === 0 ? String(y) : `${x}0${y}`;
}

export function gridToPx(x: number, y: number): { cx: number; cy: number } {
  return {
    cx: STUDIO_PAD_X + x * STUDIO_STEP_X,
    cy: STUDIO_PAD_Y + y * STUDIO_STEP_Y,
  };
}

export function pxToGrid(px: number, py: number): { x: number; y: number } {
  const x = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round((px - STUDIO_PAD_X) / STUDIO_STEP_X)));
  const y = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round((py - STUDIO_PAD_Y) / STUDIO_STEP_Y)));
  return { x, y };
}

export function stageTail(stageId: string): string {
  if (!stageId) return "";
  const parts = String(stageId).split("_");
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join("_");
    return tail.length <= 10 ? tail : tail.slice(-10);
  }
  const s = String(stageId);
  return s.length <= 10 ? s : s.slice(-10);
}

export function normalizeNodeType(rawType: unknown): StudioNodeType {
  if (typeof rawType === "number" && Number.isFinite(rawType)) {
    return STUDIO_NODE_TYPE_INT_TO_NAME[rawType] || "BATTLE";
  }
  const str = String(rawType ?? "BATTLE").trim().toUpperCase();
  if (str in STUDIO_NODE_TYPES) return str as StudioNodeType;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    if (STUDIO_NODE_TYPE_INT_TO_NAME[num]) return STUDIO_NODE_TYPE_INT_TO_NAME[num];
  }
  return "BATTLE";
}

export function nodeMeta(type: unknown): StudioNodeTypeMeta {
  return STUDIO_NODE_TYPES[normalizeNodeType(type)];
}

export function nodeEdgeRadii(nodeType: StudioNodeType): { srcR: number; dstR: number } {
  const m = nodeMeta(nodeType);
  if (m.isBoss) return { srcR: 29, dstR: 33 };
  if (m.isElite) return { srcR: 25, dstR: 29 };
  return { srcR: 23, dstR: 27 };
}

export function normalizeCustomRewards(raw: unknown): NodeCustomRewards | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const gold = Math.max(0, Math.round(safeNum(r.gold, 0)));
  const hope = Math.max(0, Math.round(safeNum(r.hope, 0)));
  const hp = Math.max(0, Math.round(safeNum(r.hp, 0)));
  const shield = Math.max(0, Math.round(safeNum(r.shield, 0)));
  const relics = Array.isArray(r.relics)
    ? [...new Set(r.relics.map((v) => String(v ?? "").trim()).filter(Boolean))]
    : [];
  const tickets = Array.isArray(r.tickets)
    ? [...new Set(r.tickets.map((v) => String(v ?? "").trim()).filter(Boolean))]
    : [];
  const replace_default_rewards = Boolean(r.replace_default_rewards);
  if (!gold && !hope && !hp && !shield && !relics.length && !tickets.length && !replace_default_rewards) {
    return undefined;
  }
  return {
    gold,
    hope,
    hp,
    shield,
    relics,
    tickets,
    replace_default_rewards,
  };
}

export function hasCustomRewards(rewards?: NodeCustomRewards | null): boolean {
  if (!rewards) return false;
  return Boolean(
    (rewards.gold && rewards.gold > 0) ||
      (rewards.hope && rewards.hope > 0) ||
      (rewards.hp && rewards.hp > 0) ||
      (rewards.shield && rewards.shield > 0) ||
      (Array.isArray(rewards.relics) && rewards.relics.length > 0) ||
      (Array.isArray(rewards.tickets) && rewards.tickets.length > 0) ||
      rewards.replace_default_rewards,
  );
}

export function normalizeStudioZone(z: any, fallbackIndex = 1): StudioMapZone {
  const rawNodes = z?.nodes;
  let zNodes: any[] = [];
  if (Array.isArray(rawNodes)) {
    zNodes = rawNodes;
  } else if (rawNodes && typeof rawNodes === "object") {
    zNodes = Object.entries(rawNodes).map(([key, val]) =>
      val && typeof val === "object" ? { id: key, ...(val as Record<string, unknown>) } : { id: key },
    );
  }

  const coordToId = new Map<string, string>();
  const staged = zNodes.map((n: any) => {
    const nx = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round(safeNum(n?.x ?? n?.pos?.x, 0))));
    const ny = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round(safeNum(n?.y ?? n?.pos?.y, 2))));
    const rawId = n?.id ?? n?.index ?? n?.node_id;
    const nid = rawId != null && String(rawId).trim() !== "" ? String(rawId).trim() : nodeIdFor(nx, ny);
    coordToId.set(`${nx},${ny}`, nid);
    return { raw: n, nx, ny, nid };
  });

  const zoneIndex = Math.max(
    1,
    Math.round(safeNum(z?.zone_index ?? z?.zone ?? z?.index ?? z?.id, fallbackIndex)),
  );

  return {
    zone_index: zoneIndex,
    name: String(z?.name || `第 ${zoneIndex} 层`),
    nodes: staged.map(({ raw: n, nx, ny, nid }) => {
      const nextRaw = Array.isArray(n?.next) ? n.next : Array.isArray(n?.edges) ? n.edges : [];
      const nextIds = nextRaw
        .map((e: any) => {
          if (e && typeof e === "object") {
            if (e.id != null && String(e.id) !== "") return String(e.id);
            if (e.x != null && e.y != null) {
              const ex = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round(safeNum(e.x, 0))));
              const ey = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round(safeNum(e.y, 0))));
              return coordToId.get(`${ex},${ey}`) || nodeIdFor(ex, ey);
            }
            return "";
          }
          return String(e ?? "").trim();
        })
        .filter(Boolean);

      const customRewards = normalizeCustomRewards(n?.custom_rewards ?? n?.customRewards);
      const endingId = String(n?.ending_id ?? n?.endingId ?? "").trim();
      const storyPackId = String(n?.story_pack_id ?? n?.storyPackId ?? "").trim();
      const customLevelId = String(n?.custom_level_id ?? n?.customLevelId ?? "").trim();

      return {
        id: nid,
        x: nx,
        y: ny,
        type: normalizeNodeType(n?.type),
        zone_end: Boolean(n?.zone_end ?? n?.zoneEnd ?? n?.is_zone_end),
        stage: String(n?.stage ?? n?.stage_id ?? n?.stageId ?? ""),
        next: [...new Set<string>(nextIds)],
        clear_run_on_win: Boolean(n?.clear_run_on_win ?? n?.clearRunOnWin),
        ending_id: endingId || undefined,
        custom_rewards: customRewards,
        story_pack_id: storyPackId || undefined,
        custom_level_id: customLevelId || undefined,
        spliced: Boolean(n?.spliced ?? n?.is_spliced),
        visited: Boolean(n?.visited ?? n?.cleared ?? (typeof n?.state === "number" && n.state >= 2)),
        state: typeof n?.state === "number" ? n.state : undefined,
        label: n?.label ? String(n.label) : undefined,
      };
    }),
  };
}

export function clonePack(raw: unknown): StudioMapPack {
  const src = raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const bonus = src.start_bonus && typeof src.start_bonus === "object" ? (src.start_bonus as Record<string, any>) : {};
  const bonusRelics = Array.isArray(bonus.relics)
    ? bonus.relics.map((r: unknown) => String(r).trim()).filter(Boolean)
    : [];
  const rawZones = Array.isArray(src.zones) ? src.zones : [];
  const zones: StudioMapZone[] = rawZones.length
    ? rawZones.map((z: any, idx: number) => normalizeStudioZone(z, idx + 1))
    : [{ zone_index: 1, name: "第 1 层", nodes: [] }];

  return {
    id: String(src.id || ""),
    name: String(src.name || "未命名地图包"),
    theme: String(src.theme || "rogue_5"),
    description: String(src.description ?? src.desc ?? ""),
    builtin: Boolean(src.builtin ?? src.is_builtin),
    start_bonus: {
      ...bonus,
      gold: Math.max(0, Math.round(safeNum(bonus.gold, 0))),
      hope: Math.max(0, Math.round(safeNum(bonus.hope, 0))),
      hp: Math.max(0, Math.round(safeNum(bonus.hp, 0))),
      shield: Math.max(0, Math.round(safeNum(bonus.shield, 0))),
      relics: bonusRelics,
    },
    zones,
  };
}

export function createStarterPack(): StudioMapPack {
  const suffix = Date.now().toString(36).slice(-4);
  return {
    id: `custom_${suffix}`,
    name: `自制肉鸽路线 ${suffix.toUpperCase()}`,
    theme: "rogue_5",
    description: "自定义分层路线示例",
    builtin: false,
    start_bonus: { gold: 20, hope: 6, hp: 5, shield: 3, relics: [] },
    zones: [
      {
        zone_index: 1,
        name: "第 1 层",
        nodes: [
          { id: "2", x: 0, y: 2, type: "BATTLE", zone_end: false, stage: "", next: ["101", "103"] },
          { id: "101", x: 1, y: 1, type: "ELITE", zone_end: false, stage: "", next: ["202"] },
          { id: "103", x: 1, y: 3, type: "ENCOUNTER", zone_end: false, stage: "", next: ["202"] },
          { id: "202", x: 2, y: 2, type: "SHOP", zone_end: false, stage: "", next: ["301", "303"] },
          { id: "301", x: 3, y: 1, type: "TREASURE", zone_end: false, stage: "", next: ["402"] },
          { id: "303", x: 3, y: 3, type: "REST", zone_end: false, stage: "", next: ["402"] },
          { id: "402", x: 4, y: 2, type: "BOSS", zone_end: true, stage: "", next: [] },
        ],
      },
    ],
  };
}

export function buildPackPayload(p: StudioMapPack) {
  return {
    id: p.id.trim(),
    name: p.name.trim() || "未命名地图包",
    theme: p.theme || "rogue_5",
    description: p.description.trim(),
    start_bonus: {
      ...p.start_bonus,
      gold: Math.max(0, Math.round(safeNum(p.start_bonus.gold, 0))),
      hope: Math.max(0, Math.round(safeNum(p.start_bonus.hope, 0))),
      hp: Math.max(0, Math.round(safeNum(p.start_bonus.hp, 0))),
      shield: Math.max(0, Math.round(safeNum(p.start_bonus.shield, 0))),
      relics: Array.isArray(p.start_bonus.relics) ? p.start_bonus.relics.slice() : [],
    },
    zones: p.zones.map((z, idx) => ({
      zone_index: Math.max(1, Math.round(safeNum(z.zone_index, idx + 1))),
      name: z.name || "",
      nodes: z.nodes.map((n) => {
        const rewards = normalizeCustomRewards(n.custom_rewards);
        const out: Record<string, unknown> = {
          id: n.id,
          x: n.x,
          y: n.y,
          type: normalizeNodeType(n.type),
          zone_end: Boolean(n.zone_end),
          stage: n.stage || "",
          next: Array.isArray(n.next) ? n.next : [],
        };
        if (n.clear_run_on_win) out.clear_run_on_win = true;
        if (n.ending_id && n.ending_id.trim()) out.ending_id = n.ending_id.trim();
        if (rewards) out.custom_rewards = rewards;
        if (n.story_pack_id && n.story_pack_id.trim()) out.story_pack_id = n.story_pack_id.trim();
        if (n.custom_level_id && n.custom_level_id.trim()) out.custom_level_id = n.custom_level_id.trim();
        return out;
      }),
    })),
  };
}

export interface AutoLayoutResult {
  nodes: StudioMapNode[];
  idMap: Map<string, string>;
}

/**
 * Topological longest-path layout with guaranteed unique grid coordinates in 8x5.
 */
export function computeAutoLayout(nodesInput: StudioMapNode[]): AutoLayoutResult | { error: string } {
  const maxSlots = STUDIO_GRID_COLS * STUDIO_GRID_ROWS;
  if (nodesInput.length > maxSlots) {
    return { error: `当前层节点数 (${nodesInput.length}) 超过网格容量 (${maxSlots})，无法自动排版` };
  }
  const nodes = nodesInput.map((n) => ({ ...n, next: [...n.next] }));
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDeg = new Map(nodes.map((n) => [n.id, 0]));
  nodes.forEach((n) => {
    n.next.forEach((tid) => {
      if (nodeMap.has(tid)) inDeg.set(tid, (inDeg.get(tid) || 0) + 1);
    });
  });

  const depth = new Map(nodes.map((n) => [n.id, 0]));
  const queue = nodes.filter((n) => (inDeg.get(n.id) || 0) === 0).map((n) => n.id);
  if (!queue.length && nodes.length) queue.push(nodes[0].id);

  const relaxLimit = nodes.length * 4;
  let steps = 0;
  while (queue.length && steps < relaxLimit) {
    steps++;
    const curId = queue.shift()!;
    const cur = nodeMap.get(curId);
    if (!cur) continue;
    const curD = depth.get(curId) || 0;
    cur.next.forEach((tid) => {
      if (!nodeMap.has(tid)) return;
      const nextD = Math.min(STUDIO_GRID_COLS - 1, curD + 1);
      if (nextD > (depth.get(tid) || 0)) {
        depth.set(tid, nextD);
        queue.push(tid);
      }
    });
  }

  const cols: StudioMapNode[][] = Array.from({ length: STUDIO_GRID_COLS }, () => []);
  nodes.forEach((n) => {
    const col = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, depth.get(n.id) || 0));
    cols[col].push(n);
  });

  const placements = new Map<StudioMapNode, { x: number; y: number }>();
  const idMap = new Map<string, string>();
  const occupied = new Set<string>();
  const rowOrders: Record<number, number[]> = {
    1: [2],
    2: [1, 3],
    3: [0, 2, 4],
    4: [0, 1, 3, 4],
    5: [0, 1, 2, 3, 4],
  };

  const findFreeSlot = (prefX: number, prefRowOrder: number[]) => {
    const colOrder = [prefX];
    for (let d = 1; d < STUDIO_GRID_COLS; d++) {
      if (prefX + d < STUDIO_GRID_COLS) colOrder.push(prefX + d);
      if (prefX - d >= 0) colOrder.push(prefX - d);
    }
    for (const cx of colOrder) {
      const rowsTry = cx === prefX ? prefRowOrder : [2, 1, 3, 0, 4];
      for (const cy of rowsTry) {
        if (!occupied.has(`${cx},${cy}`)) return { x: cx, y: cy };
      }
      for (let cy = 0; cy < STUDIO_GRID_ROWS; cy++) {
        if (!occupied.has(`${cx},${cy}`)) return { x: cx, y: cy };
      }
    }
    return null;
  };

  for (let x = 0; x < cols.length; x++) {
    const colNodes = cols[x];
    colNodes.sort((a, b) => a.y - b.y);
    const preferred = rowOrders[colNodes.length] || [2, 1, 3, 0, 4];
    for (let idx = 0; idx < colNodes.length; idx++) {
      const n = colNodes[idx];
      const startRow = preferred[idx] !== undefined ? preferred[idx] : idx % STUDIO_GRID_ROWS;
      const orderedRows = [startRow, ...preferred.filter((r) => r !== startRow)];
      const slot = findFreeSlot(x, orderedRows);
      if (!slot) return { error: "网格无足够空位完成自动排版" };
      occupied.add(`${slot.x},${slot.y}`);
      placements.set(n, slot);
      idMap.set(n.id, nodeIdFor(slot.x, slot.y));
    }
  }

  const laidOut = nodes.map((n) => {
    const slot = placements.get(n)!;
    const mappedId = idMap.get(n.id) || n.id;
    const mappedNext = [
      ...new Set(n.next.map((eid) => idMap.get(eid) || eid).filter((eid) => eid !== mappedId)),
    ];
    return {
      ...n,
      id: mappedId,
      x: slot.x,
      y: slot.y,
      next: mappedNext,
    };
  });

  return { nodes: laidOut, idMap };
}

export function normalizeTechNodes(data: unknown): StudioTechNode[] {
  const src = data as any;
  let nodes: any[] = [];
  if (Array.isArray(src)) {
    nodes = src;
  } else if (Array.isArray(src?.nodes)) {
    nodes = src.nodes;
  } else if (Array.isArray(src?.tech_tree)) {
    nodes = src.tech_tree;
  } else if (Array.isArray(src?.items)) {
    nodes = src.items;
  } else if (src?.branches && typeof src.branches === "object") {
    Object.entries(src.branches).forEach(([branch, list]) => {
      (Array.isArray(list) ? list : []).forEach((item) => nodes.push({ ...item, branch: item.branch || branch }));
    });
  }
  return nodes.map((n, idx) => ({
    id: String(n?.id ?? n?.node_id ?? `tech_${idx}`),
    branch: String(n?.branch ?? n?.category ?? "explore"),
    name: String(n?.name ?? n?.title ?? n?.id ?? `节点 ${idx + 1}`),
    desc: String(n?.desc ?? n?.description ?? ""),
    enabled: Boolean(n?.enabled ?? n?.active ?? n?.unlocked),
  }));
}

export function resolveTechBranchKey(rawBranch: string): string {
  const low = String(rawBranch || "").toLowerCase();
  for (const def of STUDIO_TECH_BRANCHES) {
    if (def.aliases.some((a) => low.includes(a))) return def.key;
  }
  return "explore";
}
