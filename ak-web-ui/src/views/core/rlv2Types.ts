export interface Rlv2RelicItem {
  index: string;
  id: string;
  name?: string;
  layer: number;
  usage?: string;
  desc?: string;
}

export interface Rlv2TroopChar {
  inst_id: string;
  char_id: string;
  name: string;
  profession?: string;
  profession_cn?: string;
  evolve: number;
  level: number;
  type: string;
}

export interface Rlv2ModuleSummary {
  keys?: string[];
  dice?: number;
  dice_id?: string;
  sanity?: number;
  chaos?: number;
  chaos_level?: number;
  chaos_max?: number;
  anti_interference?: number;
  fragment_count?: number;
  fragment_total?: number;
  total_weight?: number;
  limit_weight?: number;
  inspiration?: number;
  copper_count?: number;
  copper_redraw_cost?: number;
  copper_freeze_cnt?: number;
  copper_refresh?: number;
  wrath_count?: number;
  action_point?: number;
  scrap_count?: number;
  weather?: string;
  [key: string]: unknown;
}

export interface Rlv2StateData {
  ok?: boolean;
  player_id?: string;
  active: boolean;
  theme: string;
  theme_name: string;
  mode: string;
  modeGrade: number;
  state: string;
  zone: number;
  gold: number;
  hope: number;
  hp_current: number;
  hp_max: number;
  shield: number;
  capacity: number;
  population_cost?: number;
  population_max?: number;
  level: number;
  exp: number;
  relics: Rlv2RelicItem[];
  troop_chars: Rlv2TroopChar[];
  module_summary: Rlv2ModuleSummary;
  pending_types?: string[];
  recruit_tickets?: unknown[];
}

export const ROGUE_THEMES: ReadonlyArray<{ id: string; code: string; name: string }> = [
  { id: "rogue_1", code: "IS-2", name: "傀影与猩红孤钻" },
  { id: "rogue_2", code: "IS-3", name: "水月与深蓝之树" },
  { id: "rogue_3", code: "IS-4", name: "探索者的银凇止境" },
  { id: "rogue_4", code: "IS-5", name: "萨卡兹的无终奇语" },
  { id: "rogue_5", code: "IS-6", name: "岁的界园志异" },
  { id: "rogue_6", code: "IS-7", name: "沉沦者的黑流树海" },
];

export const TICKET_PROFESSIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "PIONEER", label: "先锋 (VANGUARD)" },
  { value: "WARRIOR", label: "近卫 (GUARD)" },
  { value: "TANK", label: "重装 (DEFENDER)" },
  { value: "SNIPER", label: "狙击 (SNIPER)" },
  { value: "CASTER", label: "术师 (CASTER)" },
  { value: "MEDIC", label: "医疗 (MEDIC)" },
  { value: "SUPPORT", label: "辅助 (SUPPORTER)" },
  { value: "SPECIAL", label: "特种 (SPECIALIST)" },
  { value: "RANDOM", label: "随机职业 (RANDOM)" },
];

export interface SeasonOption {
  id: string;
  label: string;
}

export function normalizeSeasonItems(raw: unknown): SeasonOption[] {
  if (!Array.isArray(raw)) return [];
  const out: SeasonOption[] = [];
  for (const it of raw) {
    if (typeof it === "string" && it.trim()) {
      out.push({ id: it, label: it });
    } else if (it && typeof it === "object") {
      const obj = it as Record<string, unknown>;
      const id = String(obj.id ?? obj.season_id ?? obj.value ?? "").trim();
      const name = String(obj.name ?? obj.label ?? obj.title ?? "").trim();
      if (id) {
        out.push({ id, label: name && name !== id ? `${name} (${id})` : id });
      }
    }
  }
  return out;
}
