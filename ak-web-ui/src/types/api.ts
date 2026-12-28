export type ThemeMode = "prts-dark" | "endfield-light";

export type ViewId =
  | "overview"
  | "rlv2-build"
  | "relics"
  | "snapshots"
  | "special-ops"
  | "trainer"
  | "mod-sandbox"
  | "box-save"
  | "gacha-sandbox"
  | "slots-illusts"
  | "studio-level"
  | "studio-map"
  | "studio-story"
  | "studio-char"
  | "studio-bundle"
  | "studio-reports";

export type NavGroupId = "overview" | "roguelike" | "gameplay" | "studio";

export type ToastKind = "ok" | "err" | "warn" | "info";

export interface ToastItem {
  id: number;
  msg: string;
  kind: ToastKind;
}

export type ProfessionKey =
  | "PIONEER"
  | "WARRIOR"
  | "TANK"
  | "SNIPER"
  | "CASTER"
  | "MEDIC"
  | "SUPPORT"
  | "SPECIAL";

export interface AdminConfig {
  auto_sl?: boolean;
  include_special_ops_in_box?: boolean;
  faketime?: number;
  crisis_v2_season?: string;
  tower_season?: string | null;
  [key: string]: unknown;
}

export interface AdminStatus {
  ok?: boolean;
  game_port: number;
  admin_port: number;
  players: string[];
  default_player: string;
  config: AdminConfig;
  trainer_enabled_count: number;
  [key: string]: unknown;
}

export interface TrainerState {
  revision?: number;
  zero_cost?: boolean;
  zero_deploy_cnt?: boolean;
  deploy_everywhere?: boolean;
  zero_cooldown?: boolean;
  unlimited_token?: boolean;
  no_sp?: boolean;
  withdraw_everything?: boolean;
  heal_everyone?: boolean;
  unlimited_ammo?: boolean;
  instant_kill?: boolean;
  god_mode?: boolean;
  damage_mult?: number;
  speed_mult?: number;
  pause_deploy?: boolean;
  global_range?: boolean;
  anti_air?: boolean;
  true_aoe?: boolean;
  no_ban_card?: boolean;
  allow_dup_char?: boolean;
  auto_skill?: boolean;
  vision?: boolean;
  enabled_count?: number;
  [key: string]: unknown;
}

export interface Rlv2State {
  active: boolean;
  player_id?: string;
  theme?: string;
  theme_name?: string;
  zone?: number;
  mode_grade?: number;
  gold?: number;
  hope?: number;
  hp_current?: number;
  hp_max?: number;
  shield?: number;
  capacity?: number;
  level?: number;
  exp?: number;
  relics?: Array<{
    index: string;
    id: string;
    name?: string;
    count?: number;
    layer?: number;
    description?: string;
    usage?: string;
    [key: string]: unknown;
  }>;
  chars?: Array<{
    inst_id: string | number;
    char_id: string;
    name?: string;
    profession?: string;
    rarity?: number | string;
    stars?: number;
    level?: number;
    evolvePhase?: number;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

export interface SpecialOpItem {
  char_id: string;
  name: string;
  appellation?: string;
  profession?: string;
  sub_profession?: string;
  rarity?: string | number;
  stars?: number;
  group?: string;
  source?: string;
  fallback_used?: boolean;
  tags?: string[];
  description?: string;
  [key: string]: unknown;
}
