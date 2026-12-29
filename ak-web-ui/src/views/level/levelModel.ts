/* ArknightsCS Web GM — Studio S5 Level Data Model, Conversion & 2D Wave Sim Math */

import type { CSSProperties } from "react";
import { safeNum } from "../../api/client";
import type {
  AkCheckpoint,
  AkLevel,
  AkRoute,
  AkSpawn,
  EnemyCatalogItem,
  GridPos,
  RoutePoint,
  SimInstance,
  SimSchedule,
  SimSegment,
  TileKey,
  TileMeta,
} from "./types";

export const STUDIO_LEVEL_CELL = 56;

export const TILE_ORDER: TileKey[] = [
  "tile_road",
  "tile_floor",
  "tile_wall",
  "tile_forbidden",
  "tile_start",
  "tile_end",
  "tile_hole",
  "tile_healing",
  "tile_gazebo",
];

export const TILE_META: Record<TileKey, TileMeta> = {
  tile_road: {
    key: "tile_road",
    label: "地面",
    shortLabel: "地面",
    hotkey: "1",
    glyph: "",
    buildableType: "MELEE",
    heightType: "LOWLAND",
    passableMask: "ALL",
    arksimChar: "r",
  },
  tile_floor: {
    key: "tile_floor",
    label: "禁布地面",
    shortLabel: "禁布",
    hotkey: "2",
    glyph: "×",
    buildableType: "NONE",
    heightType: "LOWLAND",
    passableMask: "ALL",
    arksimChar: "f",
  },
  tile_wall: {
    key: "tile_wall",
    label: "高台",
    shortLabel: "高台",
    hotkey: "3",
    glyph: "▲",
    buildableType: "RANGED",
    heightType: "HIGHLAND",
    passableMask: "FLY_ONLY",
    arksimChar: "h",
  },
  tile_forbidden: {
    key: "tile_forbidden",
    label: "围墙",
    shortLabel: "围墙",
    hotkey: "4",
    glyph: "",
    buildableType: "NONE",
    heightType: "HIGHLAND",
    passableMask: "NONE",
    arksimChar: "X",
  },
  tile_start: {
    key: "tile_start",
    label: "红门",
    shortLabel: "红门",
    hotkey: "5",
    glyph: "红",
    buildableType: "NONE",
    heightType: "LOWLAND",
    passableMask: "ALL",
    arksimChar: "S",
  },
  tile_end: {
    key: "tile_end",
    label: "蓝门",
    shortLabel: "蓝门",
    hotkey: "6",
    glyph: "蓝",
    buildableType: "NONE",
    heightType: "LOWLAND",
    passableMask: "ALL",
    arksimChar: "E",
  },
  tile_hole: {
    key: "tile_hole",
    label: "地穴",
    shortLabel: "地穴",
    hotkey: "7",
    glyph: "▼",
    buildableType: "NONE",
    heightType: "LOWLAND",
    passableMask: "FLY_ONLY",
    arksimChar: "#",
  },
  tile_healing: {
    key: "tile_healing",
    label: "治疗格",
    shortLabel: "治疗格",
    hotkey: "8",
    glyph: "+",
    buildableType: "ALL",
    heightType: "LOWLAND",
    passableMask: "ALL",
    arksimChar: "r",
  },
  tile_gazebo: {
    key: "tile_gazebo",
    label: "狙击台",
    shortLabel: "狙击台",
    hotkey: "9",
    glyph: "◎",
    buildableType: "RANGED",
    heightType: "HIGHLAND",
    passableMask: "FLY_ONLY",
    arksimChar: "h",
  },
};

export const ROUTE_COLORS_DARK: string[] = [
  "#22d3ee",
  "#ffe600",
  "#19c37d",
  "#e53945",
  "#a78bfa",
  "#ff8c2b",
  "#2dd4bf",
  "#f472b6",
];

export const ROUTE_COLORS_LIGHT: string[] = [
  "#0284c7",
  "#d97706",
  "#0d9460",
  "#d92638",
  "#7c3aed",
  "#ea580c",
  "#0d9488",
  "#db2777",
];

export function routeColorFor(index: number, isLight: boolean): string {
  const palette = isLight ? ROUTE_COLORS_LIGHT : ROUTE_COLORS_DARK;
  return palette[index % palette.length];
}

export function clampInt(val: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(safeNum(val, fallback));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizePos(rawPos: unknown, rows: number, cols: number): GridPos | null {
  if (!rawPos || typeof rawPos !== "object") return null;
  const o = rawPos as Record<string, unknown>;
  if (o.row === undefined && o.col === undefined && o.r === undefined && o.c === undefined) {
    return null;
  }
  const r = clampInt(o.row ?? o.r, 0, Math.max(0, rows - 1), 0);
  const c = clampInt(o.col ?? o.c, 0, Math.max(0, cols - 1), 0);
  return { row: r, col: c };
}

export function normalizeTileKey(k: unknown): TileKey {
  const key = String(k || "tile_road").trim() as TileKey;
  return TILE_META[key] ? key : "tile_road";
}

export function slugFromFilename(fname: string, fallbackPrefix: string): string {
  const base = String(fname || "")
    .replace(/\.(aklevel|arksim-v2|level)\.json$/i, "")
    .replace(/\.json$/i, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return base || `${fallbackPrefix}_${Date.now().toString(36).slice(-4)}`;
}

export function extractSpawns(raw: Record<string, unknown>): AkSpawn[] {
  if (Array.isArray(raw.spawns)) {
    return raw.spawns.map((sp, idx) => {
      const o = sp && typeof sp === "object" ? (sp as Record<string, unknown>) : {};
      const m = o.mods && typeof o.mods === "object" ? (o.mods as Record<string, unknown>) : {};
      return {
        id: String(o.id || `sp_${String(idx + 1).padStart(2, "0")}`).trim(),
        wave: Math.max(0, Math.round(safeNum(o.wave, 0))),
        at: Math.max(0, safeNum(o.at ?? o.delay ?? o.preDelay ?? o.time, 0)),
        enemy_id: String(o.enemy_id ?? o.enemyId ?? o.key ?? "enemy_1007_slime").trim(),
        count: Math.max(1, Math.round(safeNum(o.count, 1))),
        interval: Math.max(0, safeNum(o.interval, 1.5)),
        route_index: Math.max(0, Math.round(safeNum(o.route_index ?? o.routeIndex, 0))),
        mods: {
          hp_mult: Math.max(0.1, safeNum(m.hp_mult ?? o.hp_mult ?? o.hpMult, 1.0)),
          atk_mult: Math.max(0.1, safeNum(m.atk_mult ?? o.atk_mult ?? o.atkMult, 1.0)),
          def_mult: Math.max(0.1, safeNum(m.def_mult ?? o.def_mult ?? o.defMult, 1.0)),
          ms_mult: Math.max(0.1, safeNum(m.ms_mult ?? o.ms_mult ?? o.msMult, 1.0)),
        },
      };
    });
  }
  const out: AkSpawn[] = [];
  if (Array.isArray(raw.waves)) {
    raw.waves.forEach((w, wIdx) => {
      const wObj = w && typeof w === "object" ? (w as Record<string, unknown>) : {};
      const frags = Array.isArray(wObj.fragments) ? wObj.fragments : [];
      let baseT = safeNum(wObj.preDelay, 0);
      frags.forEach((frag) => {
        const fObj = frag && typeof frag === "object" ? (frag as Record<string, unknown>) : {};
        const fragT = baseT + safeNum(fObj.preDelay, 0);
        const acts = Array.isArray(fObj.actions) ? fObj.actions : [];
        acts.forEach((act) => {
          if (!act || typeof act !== "object") return;
          const aObj = act as Record<string, unknown>;
          const atype = String(aObj.actionType ?? "SPAWN").toUpperCase();
          if (atype !== "SPAWN" && atype !== "0") return;
          out.push({
            id: `sp_${String(out.length + 1).padStart(2, "0")}`,
            wave: wIdx,
            at: Math.max(0, Number((fragT + safeNum(aObj.preDelay, 0)).toFixed(2))),
            enemy_id: String(aObj.key || "enemy_1007_slime").trim(),
            count: Math.max(1, Math.round(safeNum(aObj.count, 1))),
            interval: Math.max(0, safeNum(aObj.interval, 1.5)),
            route_index: Math.max(0, Math.round(safeNum(aObj.routeIndex ?? aObj.route_index, 0))),
            mods: {
              hp_mult: 1.0,
              atk_mult: 1.0,
              def_mult: 1.0,
              ms_mult: 1.0,
            },
          });
        });
        baseT = fragT;
      });
    });
  }
  return out;
}

export function cloneLevel(raw: unknown): AkLevel {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawTiles = Array.isArray(src.tiles) ? src.tiles : null;
  const rows = clampInt(
    src.rows ?? src.height ?? (rawTiles ? rawTiles.length : 6),
    3,
    16,
    6,
  );
  const cols = clampInt(
    src.cols ?? src.width ?? (rawTiles && Array.isArray(rawTiles[0]) ? rawTiles[0].length : 10),
    4,
    20,
    10,
  );
  const opts =
    src.options && typeof src.options === "object"
      ? (src.options as Record<string, unknown>)
      : {};

  const tiles: TileKey[][] = [];
  for (let r = 0; r < rows; r++) {
    const rowArr: TileKey[] = [];
    const srcRow = rawTiles && Array.isArray(rawTiles[r]) ? (rawTiles[r] as unknown[]) : [];
    for (let c = 0; c < cols; c++) {
      rowArr.push(normalizeTileKey(srcRow[c] || "tile_road"));
    }
    tiles.push(rowArr);
  }

  const rawRoutes = Array.isArray(src.routes) ? src.routes : [];
  const routes: AkRoute[] = rawRoutes.map((rt) => {
    const rObj = rt && typeof rt === "object" ? (rt as Record<string, unknown>) : {};
    const mRaw = String(rObj.motion_mode ?? rObj.motion ?? rObj.motionMode ?? "WALK").toUpperCase();
    const motion_mode = mRaw === "FLY" || mRaw === "1" ? "FLY" : "WALK";
    const start = normalizePos(rObj.start || rObj.startPosition, rows, cols);
    const end = normalizePos(rObj.end || rObj.endPosition, rows, cols);
    const cpsRaw = Array.isArray(rObj.checkpoints) ? rObj.checkpoints : [];
    const checkpoints: AkCheckpoint[] = [];
    cpsRaw.forEach((cp) => {
      if (!cp || typeof cp !== "object") return;
      const cpObj = cp as Record<string, unknown>;
      const pos = normalizePos(cpObj.position || cpObj, rows, cols);
      if (!pos) return;
      const cType = String(cpObj.type || "MOVE").toUpperCase();
      const isWait = cType === "WAIT_FOR_SECONDS" || cType === "1";
      const outCp: AkCheckpoint = {
        type: isWait ? "WAIT_FOR_SECONDS" : "MOVE",
        row: pos.row,
        col: pos.col,
        time: isWait ? Math.max(0.1, safeNum(cpObj.time ?? cpObj.wait ?? cpObj.duration, 2)) : 0,
      };
      const rawReach = cpObj.reach_distance ?? cpObj.reachDistance;
      if (rawReach !== undefined && rawReach !== null) {
        outCp.reach_distance = Math.max(0, safeNum(rawReach, isWait ? 0 : 0.1));
      }
      checkpoints.push(outCp);
    });
    const outRoute: AkRoute = { motion_mode, start, end, checkpoints };
    const rawOffset = rObj.spawn_offset ?? rObj.spawnOffset;
    if (rawOffset && typeof rawOffset === "object") {
      const off = rawOffset as Record<string, unknown>;
      outRoute.spawn_offset = {
        x: safeNum(off.x, 0),
        y: safeNum(off.y, 0),
      };
    }
    const rawVisit = rObj.visit_every_tile_center ?? rObj.visitEveryTileCenter;
    if (rawVisit !== undefined) {
      outRoute.visit_every_tile_center = Boolean(rawVisit);
    }
    return outRoute;
  });

  if (!routes.length) {
    routes.push({
      motion_mode: "WALK",
      start: { row: Math.floor(rows / 2), col: 0 },
      end: { row: Math.floor(rows / 2), col: cols - 1 },
      checkpoints: [],
    });
  }

  const spawns = extractSpawns(src);
  const clonedOpts: Record<string, unknown> = JSON.parse(JSON.stringify(opts));
  delete clonedOpts.initial_cost;
  delete clonedOpts.max_cost;
  delete clonedOpts.max_life_point;
  delete clonedOpts.character_limit;

  return {
    schema: String(src.schema || "aklevel/v1"),
    id: String(src.id || ""),
    name: String(src.name || "未命名关卡"),
    description: String(src.description ?? src.desc ?? ""),
    difficulty: String(src.difficulty || "NORMAL").toUpperCase(),
    tags: Array.isArray(src.tags)
      ? src.tags.map((t) => String(t).trim()).filter(Boolean)
      : [],
    builtin: Boolean(src.builtin ?? src.is_builtin),
    rows,
    cols,
    options: {
      ...clonedOpts,
      initialCost: Math.max(
        0,
        Math.round(safeNum(opts.initialCost ?? opts.initial_cost ?? src.initialCost ?? src.initial_cost, 12)),
      ),
      maxCost: Math.max(
        1,
        Math.round(safeNum(opts.maxCost ?? opts.max_cost ?? src.maxCost ?? src.max_cost, 99)),
      ),
      maxLifePoint: Math.max(
        1,
        Math.round(safeNum(opts.maxLifePoint ?? opts.max_life_point ?? src.maxLifePoint ?? src.max_life_point, 3)),
      ),
      characterLimit: Math.max(
        1,
        Math.round(safeNum(opts.characterLimit ?? opts.character_limit ?? src.characterLimit ?? src.character_limit, 8)),
      ),
    },
    tiles,
    routes,
    spawns,
  };
}

export function createStarterLevel(): AkLevel {
  const suffix = Date.now().toString(36).slice(-4);
  const rows = 6;
  const cols = 10;
  const tiles: TileKey[][] = [];
  for (let r = 0; r < rows; r++) {
    const row: TileKey[] = [];
    for (let c = 0; c < cols; c++) {
      if (r === 0 || r === rows - 1) row.push("tile_forbidden");
      else if ((r === 1 || r === 4) && c >= 2 && c <= 7) row.push("tile_wall");
      else row.push("tile_road");
    }
    tiles.push(row);
  }
  tiles[2][0] = "tile_start";
  tiles[3][0] = "tile_start";
  tiles[2][9] = "tile_end";
  tiles[3][9] = "tile_end";
  tiles[2][5] = "tile_healing";
  tiles[4][4] = "tile_gazebo";

  return {
    schema: "aklevel/v1",
    id: `custom_level_${suffix}`,
    name: `战术演练 ${suffix.toUpperCase()}`,
    description: "双高台标准测试图，可自由绘制地形、路线与波次",
    difficulty: "NORMAL",
    tags: [],
    builtin: false,
    rows,
    cols,
    options: {
      initialCost: 12,
      maxCost: 99,
      maxLifePoint: 3,
      characterLimit: 8,
      costIncreaseTime: 1.0,
    },
    tiles,
    routes: [
      {
        motion_mode: "WALK",
        start: { row: 2, col: 0 },
        end: { row: 2, col: 9 },
        checkpoints: [{ type: "MOVE", row: 2, col: 5, time: 0 }],
      },
    ],
    spawns: [
      {
        id: "sp_01",
        wave: 0,
        at: 1.5,
        enemy_id: "enemy_1007_slime",
        count: 4,
        interval: 2.0,
        route_index: 0,
        mods: {
          hp_mult: 1.0,
          atk_mult: 1.0,
          def_mult: 1.0,
          ms_mult: 1.0,
        },
      },
    ],
  };
}

export function buildLevelPayload(lv: AkLevel): Record<string, unknown> {
  const baseOpts =
    lv.options && typeof lv.options === "object"
      ? (JSON.parse(JSON.stringify(lv.options)) as Record<string, unknown>)
      : {};
  return {
    schema: "aklevel/v1",
    id: String(lv.id || "").trim(),
    name: String(lv.name || "").trim() || "未命名关卡",
    description: String(lv.description || "").trim(),
    difficulty: String(lv.difficulty || "NORMAL").toUpperCase(),
    tags: Array.isArray(lv.tags) ? lv.tags.slice() : [],
    rows: lv.rows,
    cols: lv.cols,
    options: {
      ...baseOpts,
      initialCost: Math.max(0, Math.round(safeNum(lv.options.initialCost, 12))),
      maxCost: Math.max(1, Math.round(safeNum(lv.options.maxCost, 99))),
      maxLifePoint: Math.max(1, Math.round(safeNum(lv.options.maxLifePoint, 3))),
      characterLimit: Math.max(1, Math.round(safeNum(lv.options.characterLimit, 8))),
    },
    tiles: lv.tiles.map((row) => row.slice()),
    routes: lv.routes.map((rt) => {
      const routeOut: Record<string, unknown> = {
        motion_mode: rt.motion_mode === "FLY" ? "FLY" : "WALK",
        start: rt.start ? { row: rt.start.row, col: rt.start.col } : { row: 0, col: 0 },
        end: rt.end ? { row: rt.end.row, col: rt.end.col } : { row: 0, col: lv.cols - 1 },
        checkpoints: (rt.checkpoints || []).map((cp) => {
          const cpOut: Record<string, unknown> = {
            type: cp.type === "WAIT_FOR_SECONDS" ? "WAIT_FOR_SECONDS" : "MOVE",
            row: cp.row,
            col: cp.col,
            time: cp.type === "WAIT_FOR_SECONDS" ? Math.max(0.1, safeNum(cp.time, 2)) : 0,
          };
          if (cp.reach_distance !== undefined && cp.reach_distance !== null) {
            cpOut.reach_distance = Math.max(
              0,
              safeNum(cp.reach_distance, cpOut.type === "MOVE" ? 0.1 : 0),
            );
          }
          return cpOut;
        }),
      };
      if (rt.spawn_offset && typeof rt.spawn_offset === "object") {
        routeOut.spawn_offset = {
          x: safeNum(rt.spawn_offset.x, 0),
          y: safeNum(rt.spawn_offset.y, 0),
        };
      }
      if (rt.visit_every_tile_center !== undefined) {
        routeOut.visit_every_tile_center = Boolean(rt.visit_every_tile_center);
      }
      return routeOut;
    }),
    spawns: (lv.spawns || []).map((sp, idx) => {
      const m = sp.mods && typeof sp.mods === "object" ? sp.mods : { hp_mult: 1, atk_mult: 1, def_mult: 1, ms_mult: 1 };
      return {
        id: String(sp.id || `sp_${String(idx + 1).padStart(2, "0")}`).trim(),
        wave: Math.max(0, Math.round(safeNum(sp.wave, 0))),
        at: Math.max(0, safeNum(sp.at, 0)),
        enemy_id: String(sp.enemy_id || "").trim(),
        count: Math.max(1, Math.round(safeNum(sp.count, 1))),
        interval: Math.max(0, safeNum(sp.interval, 1.5)),
        route_index: Math.max(0, Math.round(safeNum(sp.route_index, 0))),
        mods: {
          hp_mult: Math.max(0.1, safeNum(m.hp_mult, 1.0)),
          atk_mult: Math.max(0.1, safeNum(m.atk_mult, 1.0)),
          def_mult: Math.max(0.1, safeNum(m.def_mult, 1.0)),
          ms_mult: Math.max(0.1, safeNum(m.ms_mult, 1.0)),
        },
      };
    }),
  };
}

export const MAX_SPAWNS = 500;
export const MAX_SPAWN_COUNT = 500;
export const MAX_EXPANDED_SPAWNS = 5000;

export function validateSpawnLimits(spawns: AkSpawn[]): { totalUnits: number; error: string | null } {
  if (spawns.length > MAX_SPAWNS) {
    return {
      totalUnits: 0,
      error: `波次出怪组数量 (${spawns.length}) 超过上限 (${MAX_SPAWNS})`,
    };
  }
  let totalUnits = 0;
  for (let i = 0; i < spawns.length; i++) {
    const sp = spawns[i];
    const count = Math.round(safeNum(sp.count, 1));
    if (!Number.isFinite(count) || count < 1 || count > MAX_SPAWN_COUNT) {
      return {
        totalUnits,
        error: `出怪组 ${sp.id || `#${i + 1}`} 数量 (${count}) 超出合法范围 (1–${MAX_SPAWN_COUNT})`,
      };
    }
    totalUnits += count;
    if (totalUnits > MAX_EXPANDED_SPAWNS) {
      return {
        totalUnits,
        error: `总展开敌人数 (${totalUnits}) 超过上限 (${MAX_EXPANDED_SPAWNS})`,
      };
    }
  }
  return { totalUnits, error: null };
}

export function buildArksimV2(lv: AkLevel): Record<string, unknown> {
  const payload = buildLevelPayload(lv);
  const tiles = payload.tiles as TileKey[][];
  const routes = payload.routes as Array<{
    motion_mode: string;
    start: GridPos;
    end: GridPos;
    checkpoints: AkCheckpoint[];
  }>;
  const spawns = payload.spawns as AkSpawn[];
  const options = payload.options as AkLevel["options"];

  const limitCheck = validateSpawnLimits(spawns);
  if (limitCheck.error) {
    throw new Error(`无法导出 arksim-v2：${limitCheck.error}`);
  }

  const tileRows = tiles.map((row) =>
    row.map((tk) => TILE_META[tk]?.arksimChar || "r").join(""),
  );
  const exportedRoutes = routes.map((rt, idx) => ({
    id: `route_${idx}`,
    motion: rt.motion_mode,
    start: { r: rt.start.row, c: rt.start.col },
    end: { r: rt.end.row, c: rt.end.col },
    checkpoints: (rt.checkpoints || []).map((cp) => ({
      type: cp.type,
      r: cp.row,
      c: cp.col,
      time: cp.time,
    })),
  }));

  const expandedSpawns: Array<{ id: string; at: number; enemy: string; route: number }> = [];
  spawns.forEach((sp) => {
    for (let i = 0; i < sp.count; i++) {
      expandedSpawns.push({
        id: sp.count === 1 ? sp.id : `${sp.id}_${i + 1}`,
        at: Number((sp.at + i * sp.interval).toFixed(3)),
        enemy: sp.enemy_id,
        route: sp.route_index,
      });
    }
  });
  expandedSpawns.sort((a, b) => a.at - b.at || a.route - b.route || a.id.localeCompare(b.id));

  return {
    v: 2,
    id: String(payload.id || "custom_level"),
    name: String(payload.name || "未命名关卡"),
    meta: {
      difficulty: String(payload.difficulty || "NORMAL"),
      tags: Array.isArray(payload.tags) ? (payload.tags as string[]).slice() : [],
      note: String(payload.description || ""),
      deployLimit: Number(options.characterLimit),
      lifeLimit: Number(options.maxLifePoint),
    },
    stage: {
      rows: tileRows,
      rect: { r0: 0, r1: Number(payload.rows) - 1, c0: 0, c1: Number(payload.cols) - 1 },
      routes: exportedRoutes,
    },
    spawns: expandedSpawns,
  };
}

export function resizeLevelGrid(lv: AkLevel, newRows: number, newCols: number): AkLevel {
  const rows = clampInt(newRows, 3, 16, lv.rows);
  const cols = clampInt(newCols, 4, 20, lv.cols);
  const nextTiles: TileKey[][] = [];
  for (let r = 0; r < rows; r++) {
    const rowArr: TileKey[] = [];
    for (let c = 0; c < cols; c++) {
      rowArr.push((lv.tiles[r] && lv.tiles[r][c]) || "tile_road");
    }
    nextTiles.push(rowArr);
  }
  const nextRoutes = lv.routes.map((rt) => ({
    ...rt,
    start: rt.start
      ? { row: Math.min(rows - 1, rt.start.row), col: Math.min(cols - 1, rt.start.col) }
      : null,
    end: rt.end
      ? { row: Math.min(rows - 1, rt.end.row), col: Math.min(cols - 1, rt.end.col) }
      : null,
    checkpoints: rt.checkpoints.map((cp) => ({
      ...cp,
      row: Math.min(rows - 1, cp.row),
      col: Math.min(cols - 1, cp.col),
    })),
  }));
  return {
    ...lv,
    rows,
    cols,
    tiles: nextTiles,
    routes: nextRoutes,
  };
}

export function getRoutePoints(rt: AkRoute | null | undefined): RoutePoint[] {
  const pts: RoutePoint[] = [];
  if (!rt) return pts;
  if (rt.start) {
    pts.push({ kind: "start", row: rt.start.row, col: rt.start.col, waitSec: 0, cpIdx: -1 });
  }
  (rt.checkpoints || []).forEach((cp, idx) => {
    pts.push({
      kind: cp.type === "WAIT_FOR_SECONDS" ? "wait" : "cp",
      row: cp.row,
      col: cp.col,
      waitSec: cp.type === "WAIT_FOR_SECONDS" ? Math.max(0.1, safeNum(cp.time, 2)) : 0,
      cpIdx: idx,
    });
  });
  if (rt.end) {
    pts.push({ kind: "end", row: rt.end.row, col: rt.end.col, waitSec: 0, cpIdx: -1 });
  }
  return pts;
}

export function enemyShortLabel(enemyId: string): string {
  const parts = String(enemyId || "E").split("_").filter(Boolean);
  if (!parts.length) return "E";
  const last = parts[parts.length - 1];
  if (/^\d+$/.test(last) && parts.length >= 2) {
    const prev = parts[parts.length - 2];
    if (!/^\d+$/.test(prev)) {
      return (prev.slice(0, 2) + last).slice(0, 3).toUpperCase();
    }
  }
  return last.slice(0, 3).toUpperCase();
}

export function buildSimSchedule(
  lv: AkLevel | null,
  enemyCache: Record<string, EnemyCatalogItem>,
): SimSchedule {
  if (!lv) return { instances: [], maxT: 30, capped: false };
  const instances: SimInstance[] = [];
  let maxEnd = 10;
  let capped = false;

  lv.spawns.forEach((sp, spIdx) => {
    const rIdx = Math.max(0, Math.min(lv.routes.length - 1, Math.round(safeNum(sp.route_index, 0))));
    const rt = lv.routes[rIdx];
    const pts = getRoutePoints(rt);
    if (!pts.length) return;
    const enemyMeta = enemyCache[sp.enemy_id] || {};
    const m = sp.mods || { hp_mult: 1, atk_mult: 1, def_mult: 1, ms_mult: 1 };
    const baseSpeed = Math.max(0.25, safeNum(enemyMeta.move_speed ?? enemyMeta.ms, 1.0));
    const tileSpeed = Math.max(0.2, baseSpeed * Math.max(0.1, safeNum(m.ms_mult, 1)));
    const rawCount = Math.max(1, Math.round(safeNum(sp.count, 1)));
    if (rawCount > 40) capped = true;
    const count = Math.min(40, rawCount);
    const interval = Math.max(0, safeNum(sp.interval, 1.5));
    const at = Math.max(0, safeNum(sp.at, 0));

    const segs: SimSegment[] = [];
    let relT = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i > 0) {
        const prev = pts[i - 1];
        const dist = Math.hypot(p.col - prev.col, p.row - prev.row);
        const dur = dist / tileSpeed;
        if (dur > 0) {
          segs.push({
            t0: relT,
            t1: relT + dur,
            r0: prev.row,
            c0: prev.col,
            r1: p.row,
            c1: p.col,
            wait: false,
          });
          relT += dur;
        }
      }
      if (p.waitSec > 0) {
        segs.push({
          t0: relT,
          t1: relT + p.waitSec,
          r0: p.row,
          c0: p.col,
          r1: p.row,
          c1: p.col,
          wait: true,
        });
        relT += p.waitSec;
      }
    }

    const levelType = String(enemyMeta.level_type ?? enemyMeta.levelType ?? "").toUpperCase();
    const isHeavy =
      safeNum(m.hp_mult, 1) >= 2 ||
      levelType === "BOSS" ||
      /^enemy_15\d\d_/i.test(sp.enemy_id);

    for (let n = 0; n < count; n++) {
      const spawnTime = at + n * interval;
      const endTime = spawnTime + relT;
      if (endTime > maxEnd) maxEnd = endTime;
      instances.push({
        key: `${sp.id || spIdx}_${n}`,
        spawnTime,
        endTime,
        routeIdx: rIdx,
        enemyId: sp.enemy_id,
        shortLabel: enemyShortLabel(sp.enemy_id),
        isHeavy,
        segs,
        startPos: pts[0],
      });
    }
  });

  return {
    instances,
    maxT: Math.max(10, Math.ceil(maxEnd + 2)),
    capped,
  };
}

export function tileSurfaceStyle(key: TileKey, isLight: boolean): CSSProperties {
  if (isLight) {
    switch (key) {
      case "tile_road":
        return {
          background: "#f3f5f9",
          boxShadow: "inset 0 0 0 1px rgba(15, 23, 42, 0.08)",
          color: "#64748b",
        };
      case "tile_floor":
        return {
          background: "repeating-linear-gradient(-45deg, #e1e6ef 0 5px, #eceff5 5px 10px)",
          boxShadow: "inset 0 0 0 1px rgba(15, 23, 42, 0.08)",
          color: "rgba(71, 85, 105, 0.72)",
        };
      case "tile_wall":
        return {
          background: "linear-gradient(180deg, #cfd6e3 0%, #b3bdce 78%, #9aa6ba 100%)",
          boxShadow:
            "inset 0 2px 0 rgba(255, 255, 255, 0.78), inset 1px 0 0 rgba(255, 255, 255, 0.45), inset 0 -4px 0 #748096, inset -1px 0 0 rgba(15, 23, 42, 0.16)",
          color: "#1e293b",
        };
      case "tile_forbidden":
        return {
          background: "repeating-linear-gradient(45deg, #cdd4e0 0 5px, #dce1eb 5px 10px)",
          boxShadow: "inset 0 0 0 1px rgba(15, 23, 42, 0.1)",
          color: "rgba(71, 85, 105, 0.5)",
        };
      case "tile_start":
        return {
          background: "radial-gradient(circle at 50% 50%, #fdd8dc 0%, #f5adb6 82%)",
          boxShadow: "inset 0 0 0 2px #d92638, inset 0 0 12px rgba(217, 38, 56, 0.28)",
          color: "#991522",
        };
      case "tile_end":
        return {
          background: "radial-gradient(circle at 50% 50%, #d2effd 0%, #9cd8f6 82%)",
          boxShadow: "inset 0 0 0 2px #0284c7, inset 0 0 12px rgba(2, 132, 199, 0.28)",
          color: "#075985",
        };
      case "tile_hole":
        return {
          background: "radial-gradient(circle at 50% 50%, #11151d 38%, #2a3240 100%)",
          boxShadow: "inset 0 0 0 1px rgba(14, 17, 22, 0.45), inset 0 4px 10px rgba(0, 0, 0, 0.65)",
          color: "#94a3b8",
        };
      case "tile_healing":
        return {
          background: "radial-gradient(circle at 50% 50%, #d6faea 0%, #a5ebd0 82%)",
          boxShadow: "inset 0 0 0 1.5px #0d9460, inset 0 0 10px rgba(13, 148, 96, 0.22)",
          color: "#065f46",
        };
      case "tile_gazebo":
        return {
          background: "radial-gradient(circle at 50% 50%, #fef0c7 0%, #f5d68a 82%)",
          boxShadow: "inset 0 0 0 1.5px #c97704, inset 0 0 10px rgba(201, 119, 4, 0.22)",
          color: "#92400e",
        };
    }
  }

  switch (key) {
    case "tile_road":
      return {
        background: "#1c212b",
        boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.045)",
        color: "#6b7485",
      };
    case "tile_floor":
      return {
        background: "repeating-linear-gradient(-45deg, #13161d 0 5px, #1a1f28 5px 10px)",
        boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.035)",
        color: "rgba(139, 147, 160, 0.55)",
      };
    case "tile_wall":
      return {
        background: "linear-gradient(180deg, #525c6e 0%, #3d4555 78%, #282e39 100%)",
        boxShadow:
          "inset 0 2px 0 rgba(243, 245, 248, 0.34), inset 1px 0 0 rgba(255, 255, 255, 0.12), inset 0 -5px 0 #151922, inset -1px 0 0 rgba(0, 0, 0, 0.48)",
        color: "#eef2f6",
      };
    case "tile_forbidden":
      return {
        background: "repeating-linear-gradient(45deg, #090b0f 0 5px, #151922 5px 10px)",
        boxShadow: "inset 0 0 0 1px rgba(255, 255, 255, 0.03)",
        color: "rgba(139, 147, 160, 0.38)",
      };
    case "tile_start":
      return {
        background: "radial-gradient(circle at 50% 50%, #63131d 0%, #24070b 82%)",
        boxShadow: "inset 0 0 0 2px #e53945, inset 0 0 16px rgba(229, 57, 69, 0.58)",
        color: "#ff9aa2",
      };
    case "tile_end":
      return {
        background: "radial-gradient(circle at 50% 50%, #0b465e 0%, #061b26 82%)",
        boxShadow: "inset 0 0 0 2px #18b8e8, inset 0 0 16px rgba(24, 184, 232, 0.58)",
        color: "#82e9ff",
      };
    case "tile_hole":
      return {
        background: "radial-gradient(circle at 50% 50%, #020305 40%, #0d1016 100%)",
        boxShadow: "inset 0 0 0 1px rgba(139, 147, 160, 0.34), inset 0 4px 10px rgba(0, 0, 0, 0.88)",
        color: "#6f7887",
      };
    case "tile_healing":
      return {
        background: "radial-gradient(circle at 50% 50%, #104030 0%, #081f18 82%)",
        boxShadow: "inset 0 0 0 1.5px #19c37d, inset 0 0 12px rgba(25, 195, 125, 0.34)",
        color: "#6ef5be",
      };
    case "tile_gazebo":
      return {
        background: "radial-gradient(circle at 50% 50%, #44310a 0%, #201705 82%)",
        boxShadow: "inset 0 0 0 1.5px #f5c518, inset 0 0 12px rgba(245, 197, 24, 0.3)",
        color: "#ffe14d",
      };
  }
}
