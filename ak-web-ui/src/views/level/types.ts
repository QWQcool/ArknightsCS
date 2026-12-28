/* ArknightsCS Web GM — Studio S5 Visual Level Editor Types */

export type TileKey =
  | "tile_road"
  | "tile_floor"
  | "tile_wall"
  | "tile_forbidden"
  | "tile_start"
  | "tile_end"
  | "tile_hole"
  | "tile_healing"
  | "tile_gazebo";

export type MotionMode = "WALK" | "FLY";
export type CheckpointType = "MOVE" | "WAIT_FOR_SECONDS";
export type EditorMode = "paint" | "route";
export type InspectorTab = "routes" | "waves" | "deploy";

export interface GridPos {
  row: number;
  col: number;
}

export interface AkCheckpoint {
  type: CheckpointType;
  row: number;
  col: number;
  time: number;
  reach_distance?: number;
}

export interface AkRoute {
  motion_mode: MotionMode;
  start: GridPos | null;
  end: GridPos | null;
  checkpoints: AkCheckpoint[];
  spawn_offset?: { x: number; y: number };
  visit_every_tile_center?: boolean;
}

export interface AkSpawnMods {
  hp_mult: number;
  atk_mult: number;
  def_mult: number;
  ms_mult: number;
}

export interface AkSpawn {
  id: string;
  wave: number;
  at: number;
  enemy_id: string;
  count: number;
  interval: number;
  route_index: number;
  mods: AkSpawnMods;
}

export interface AkLevelOptions {
  initialCost: number;
  maxCost: number;
  maxLifePoint: number;
  characterLimit: number;
  costIncreaseTime?: number;
  moveMultiplier?: number;
  steeringEnabled?: boolean;
  isTrainingLevel?: boolean;
  isHardTrainingLevel?: boolean;
  isPredefinedCardsSelectable?: boolean;
  maxPlayTime?: number;
  functionDisableMask?: string;
  [extraKey: string]: unknown;
}

export interface AkLevel {
  schema: string;
  id: string;
  name: string;
  description: string;
  difficulty: string;
  tags: string[];
  builtin: boolean;
  rows: number;
  cols: number;
  options: AkLevelOptions;
  tiles: TileKey[][];
  routes: AkRoute[];
  spawns: AkSpawn[];
}

export interface AkLevelSummary {
  id: string;
  name?: string;
  builtin?: boolean;
  is_builtin?: boolean;
  rows?: number;
  cols?: number;
  difficulty?: string;
  tiles?: unknown;
  [k: string]: unknown;
}

export interface LevelBinding {
  stage_id?: string;
  stageId?: string;
  level_key?: string;
  levelKey?: string;
  level_id?: string;
  custom_level_name?: string;
  name?: string;
}

export interface EnemyCatalogItem {
  enemy_id?: string;
  id?: string;
  key?: string;
  name?: string;
  enemy_index?: string;
  code?: string;
  level_type?: string;
  levelType?: string;
  max_hp?: number;
  hp?: number;
  atk?: number;
  def?: number;
  move_speed?: number;
  ms?: number;
}

export interface StageCatalogItem {
  stage_id?: string;
  id?: string;
  level_id?: string;
  code?: string;
  name?: string;
}

export interface SimulatorBridgeConfig {
  simulator_host: string;
  use_https: boolean;
  export_dir: string;
  notes: string;
}

export interface RoutePoint {
  kind: "start" | "end" | "cp" | "wait";
  row: number;
  col: number;
  waitSec: number;
  cpIdx: number;
}

export interface SimSegment {
  t0: number;
  t1: number;
  r0: number;
  c0: number;
  r1: number;
  c1: number;
  wait: boolean;
}

export interface SimInstance {
  key: string;
  spawnTime: number;
  endTime: number;
  routeIdx: number;
  enemyId: string;
  shortLabel: string;
  isHeavy: boolean;
  segs: SimSegment[];
  startPos: RoutePoint;
}

export interface SimSchedule {
  instances: SimInstance[];
  maxT: number;
  capped: boolean;
}

export interface TileMeta {
  key: TileKey;
  label: string;
  shortLabel: string;
  hotkey: string;
  glyph: string;
  buildableType: "MELEE" | "RANGED" | "ALL" | "NONE";
  heightType: "LOWLAND" | "HIGHLAND";
  passableMask: "ALL" | "FLY_ONLY" | "NONE";
  arksimChar: string;
}
