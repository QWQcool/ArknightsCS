/* ArknightsCS Web GM — Studio S5 Visual Level Editor & Simulator Bridge (Layer 3) */
import {
  state,
  $,
  esc,
  toast,
  api,
  qp,
  safeNum,
} from "./core.js";
import {
  studioDownloadJson,
  studioRenderSummary,
  loadStudioSummary,
} from "./studio_core.js";

// -------------------------------------------------------------------------
// S5: Visual Level Editor & Simulator Bridge (arksim-v2)
// -------------------------------------------------------------------------
export const STUDIO_LEVEL_CELL = 56;
export const STUDIO_TILE_META = {
  tile_road: { label: "地面", cls: "tile-road", glyph: "", buildableType: "MELEE", heightType: "LOWLAND", passableMask: "ALL" },
  tile_floor: { label: "禁布地面", cls: "tile-floor", glyph: "×", buildableType: "NONE", heightType: "LOWLAND", passableMask: "ALL" },
  tile_wall: { label: "高台", cls: "tile-wall", glyph: "▲", buildableType: "RANGED", heightType: "HIGHLAND", passableMask: "FLY_ONLY" },
  tile_forbidden: { label: "围墙", cls: "tile-forbidden", glyph: "", buildableType: "NONE", heightType: "HIGHLAND", passableMask: "NONE" },
  tile_start: { label: "红门", cls: "tile-start", glyph: "红", buildableType: "NONE", heightType: "LOWLAND", passableMask: "ALL" },
  tile_end: { label: "蓝门", cls: "tile-end", glyph: "蓝", buildableType: "NONE", heightType: "LOWLAND", passableMask: "ALL" },
  tile_hole: { label: "地穴", cls: "tile-hole", glyph: "▼", buildableType: "NONE", heightType: "LOWLAND", passableMask: "FLY_ONLY" },
  tile_healing: { label: "治疗格", cls: "tile-healing", glyph: "+", buildableType: "ALL", heightType: "LOWLAND", passableMask: "ALL" },
  tile_gazebo: { label: "狙击台", cls: "tile-gazebo", glyph: "◎", buildableType: "RANGED", heightType: "HIGHLAND", passableMask: "FLY_ONLY" },
};
export const STUDIO_ROUTE_COLORS = [
  "#22d3ee",
  "#f5c518",
  "#18c984",
  "#e53945",
  "#a78bfa",
  "#ff8c2b",
  "#2dd4bf",
  "#f472b6",
];

export function studioClampInt(val, min, max, fallback) {
  const n = Math.round(safeNum(val, fallback));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function studioNormalizePos(rawPos, rows, cols) {
  if (!rawPos || typeof rawPos !== "object") return null;
  if (rawPos.row === undefined && rawPos.col === undefined && rawPos.r === undefined && rawPos.c === undefined) {
    return null;
  }
  const r = studioClampInt(rawPos.row ?? rawPos.r, 0, Math.max(0, rows - 1), 0);
  const c = studioClampInt(rawPos.col ?? rawPos.c, 0, Math.max(0, cols - 1), 0);
  return { row: r, col: c };
}

export function studioNormalizeTileKey(k) {
  const key = String(k || "tile_road").trim();
  return STUDIO_TILE_META[key] ? key : "tile_road";
}

export function studioSlugFromFilename(fname, fallbackPrefix) {
  const base = String(fname || "")
    .replace(/\.(aklevel|arksim-v2|level)\.json$/i, "")
    .replace(/\.json$/i, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return base || `${fallbackPrefix}_${Date.now().toString(36).slice(-4)}`;
}

export function studioExtractSpawns(raw) {
  if (Array.isArray(raw.spawns)) {
    return raw.spawns.map((sp, idx) => {
      const o = sp && typeof sp === "object" ? sp : {};
      const m = o.mods && typeof o.mods === "object" ? o.mods : {};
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
  const out = [];
  if (Array.isArray(raw.waves)) {
    raw.waves.forEach((w, wIdx) => {
      const frags = Array.isArray(w && w.fragments) ? w.fragments : [];
      let baseT = safeNum(w && w.preDelay, 0);
      frags.forEach((frag) => {
        const fragT = baseT + safeNum(frag && frag.preDelay, 0);
        const acts = Array.isArray(frag && frag.actions) ? frag.actions : [];
        acts.forEach((act) => {
          if (!act || typeof act !== "object") return;
          const atype = String(act.actionType ?? "SPAWN").toUpperCase();
          if (atype !== "SPAWN" && atype !== "0") return;
          out.push({
            id: `sp_${String(out.length + 1).padStart(2, "0")}`,
            wave: wIdx,
            at: Math.max(0, Number((fragT + safeNum(act.preDelay, 0)).toFixed(2))),
            enemy_id: String(act.key || "enemy_1007_slime").trim(),
            count: Math.max(1, Math.round(safeNum(act.count, 1))),
            interval: Math.max(0, safeNum(act.interval, 1.5)),
            route_index: Math.max(0, Math.round(safeNum(act.routeIndex ?? act.route_index, 0))),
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

export function studioCloneLevel(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawTiles = Array.isArray(src.tiles) ? src.tiles : null;
  const rows = studioClampInt(
    src.rows ?? src.height ?? (rawTiles ? rawTiles.length : 6),
    3,
    16,
    6
  );
  const cols = studioClampInt(
    src.cols ?? src.width ?? (rawTiles && Array.isArray(rawTiles[0]) ? rawTiles[0].length : 10),
    4,
    20,
    10
  );
  const opts = src.options && typeof src.options === "object" ? src.options : {};
  const tiles = [];
  for (let r = 0; r < rows; r++) {
    const rowArr = [];
    const srcRow = rawTiles && Array.isArray(rawTiles[r]) ? rawTiles[r] : [];
    for (let c = 0; c < cols; c++) {
      rowArr.push(studioNormalizeTileKey(srcRow[c] || "tile_road"));
    }
    tiles.push(rowArr);
  }

  const rawRoutes = Array.isArray(src.routes) ? src.routes : [];
  const routes = rawRoutes.map((rt) => {
    const rObj = rt && typeof rt === "object" ? rt : {};
    const mRaw = String(rObj.motion_mode ?? rObj.motion ?? rObj.motionMode ?? "WALK").toUpperCase();
    const motion_mode = mRaw === "FLY" || mRaw === "1" ? "FLY" : "WALK";
    const start = studioNormalizePos(rObj.start || rObj.startPosition, rows, cols);
    const end = studioNormalizePos(rObj.end || rObj.endPosition, rows, cols);
    const cpsRaw = Array.isArray(rObj.checkpoints) ? rObj.checkpoints : [];
    const checkpoints = cpsRaw
      .map((cp) => {
        if (!cp || typeof cp !== "object") return null;
        const pos = studioNormalizePos(cp.position || cp, rows, cols);
        if (!pos) return null;
        const cType = String(cp.type || "MOVE").toUpperCase();
        const isWait = cType === "WAIT_FOR_SECONDS" || cType === "1";
        const outCp = {
          type: isWait ? "WAIT_FOR_SECONDS" : "MOVE",
          row: pos.row,
          col: pos.col,
          time: isWait ? Math.max(0.1, safeNum(cp.time ?? cp.wait ?? cp.duration, 2)) : 0,
        };
        const rawReach = cp.reach_distance ?? cp.reachDistance;
        if (rawReach !== undefined && rawReach !== null) {
          outCp.reach_distance = Math.max(0, safeNum(rawReach, isWait ? 0 : 0.1));
        }
        return outCp;
      })
      .filter(Boolean);
    const outRoute = { motion_mode, start, end, checkpoints };
    const rawOffset = rObj.spawn_offset ?? rObj.spawnOffset;
    if (rawOffset && typeof rawOffset === "object") {
      outRoute.spawn_offset = {
        x: safeNum(rawOffset.x, 0),
        y: safeNum(rawOffset.y, 0),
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

  const spawns = studioExtractSpawns(src);
  const clonedOpts = opts && typeof opts === "object" ? JSON.parse(JSON.stringify(opts)) : {};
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
    tags: Array.isArray(src.tags) ? src.tags.map((t) => String(t).trim()).filter(Boolean) : [],
    builtin: Boolean(src.builtin ?? src.is_builtin),
    rows,
    cols,
    options: {
      ...clonedOpts,
      initialCost: Math.max(0, Math.round(safeNum(opts.initialCost ?? opts.initial_cost ?? src.initialCost ?? src.initial_cost, 12))),
      maxCost: Math.max(1, Math.round(safeNum(opts.maxCost ?? opts.max_cost ?? src.maxCost ?? src.max_cost, 99))),
      maxLifePoint: Math.max(1, Math.round(safeNum(opts.maxLifePoint ?? opts.max_life_point ?? src.maxLifePoint ?? src.max_life_point, 3))),
      characterLimit: Math.max(1, Math.round(safeNum(opts.characterLimit ?? opts.character_limit ?? src.characterLimit ?? src.character_limit, 8))),
    },
    tiles,
    routes,
    spawns,
  };
}

export function studioCreateStarterLevel() {
  const suffix = Date.now().toString(36).slice(-4);
  const rows = 6;
  const cols = 10;
  const tiles = [];
  for (let r = 0; r < rows; r++) {
    const row = [];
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

export function studioUpdateLevelDeleteBtn() {
  const delBtn = $("btn-studio-level-delete");
  const lv = state.studioLevel;
  if (!delBtn || !lv) return;
  const origId = state.studioLevelOriginalId || "";
  const curId = String(lv.id || "").trim();
  const canDelete = Boolean(origId && !lv.builtin && curId === origId);
  delBtn.disabled = !canDelete;
  if (lv.builtin) {
    delBtn.title = "内置关卡不可删除，可修改 ID 后另存为自制关卡";
  } else if (!origId) {
    delBtn.title = "未保存的关卡草稿不可删除";
  } else if (curId !== origId) {
    delBtn.title = `ID 已修改（原持久化对象为 ${origId}），恢复原 ID 后方可删除`;
  } else {
    delBtn.title = `删除当前自定义关卡 (${origId})`;
  }
}

export function studioReadLevelMetaToState(markDirty = true) {
  const lv = state.studioLevel;
  if (!lv) return;
  lv.id = $("studio-level-id").value.trim();
  lv.name = $("studio-level-name").value.trim() || "未命名关卡";
  lv.description = $("studio-level-desc").value.trim();
  lv.difficulty = $("studio-level-difficulty").value || "NORMAL";
  lv.options.initialCost = Math.max(0, Math.round(safeNum($("studio-level-init-cost").value, 12)));
  lv.options.maxCost = Math.max(1, Math.round(safeNum($("studio-level-max-cost").value, 99)));
  lv.options.maxLifePoint = Math.max(1, Math.round(safeNum($("studio-level-max-life").value, 3)));
  lv.options.characterLimit = Math.max(1, Math.round(safeNum($("studio-level-char-limit").value, 8)));
  if (markDirty) state.studioDirty.level = true;
  studioUpdateLevelDeleteBtn();
}

export function studioBuildLevelPayload() {
  studioReadLevelMetaToState(false);
  const lv = state.studioLevel || studioCreateStarterLevel();
  const baseOpts = lv.options && typeof lv.options === "object" ? JSON.parse(JSON.stringify(lv.options)) : {};
  return {
    schema: "aklevel/v1",
    id: lv.id,
    name: lv.name,
    description: lv.description,
    difficulty: lv.difficulty,
    tags: Array.isArray(lv.tags) ? lv.tags.slice() : [],
    rows: lv.rows,
    cols: lv.cols,
    options: {
      ...baseOpts,
      initialCost: lv.options.initialCost,
      maxCost: lv.options.maxCost,
      maxLifePoint: lv.options.maxLifePoint,
      characterLimit: lv.options.characterLimit,
    },
    tiles: lv.tiles.map((row) => row.slice()),
    routes: lv.routes.map((rt) => {
      const routeOut = {
        motion_mode: rt.motion_mode === "FLY" ? "FLY" : "WALK",
        start: rt.start ? { row: rt.start.row, col: rt.start.col } : { row: 0, col: 0 },
        end: rt.end ? { row: rt.end.row, col: rt.end.col } : { row: 0, col: lv.cols - 1 },
        checkpoints: (rt.checkpoints || []).map((cp) => {
          const cpOut = {
            type: cp.type === "WAIT_FOR_SECONDS" ? "WAIT_FOR_SECONDS" : "MOVE",
            row: cp.row,
            col: cp.col,
            time: cp.type === "WAIT_FOR_SECONDS" ? Math.max(0.1, safeNum(cp.time, 2)) : 0,
          };
          if (cp.reach_distance !== undefined && cp.reach_distance !== null) {
            cpOut.reach_distance = Math.max(0, safeNum(cp.reach_distance, cpOut.type === "MOVE" ? 0.1 : 0));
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
      const m = sp.mods && typeof sp.mods === "object" ? sp.mods : sp;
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

export const STUDIO_ARKSIM_TILE_CHAR = {
  tile_road: "r",
  tile_floor: "f",
  tile_wall: "h",
  tile_forbidden: "X",
  tile_hole: "#",
  tile_start: "S",
  tile_end: "E",
  tile_healing: "r",
  tile_gazebo: "h",
};

export function studioBuildArksimV2(lv) {
  const payload = studioBuildLevelPayload();
  const tileRows = payload.tiles.map((row) =>
    row.map((tk) => STUDIO_ARKSIM_TILE_CHAR[tk] || "r").join("")
  );
  const exportedRoutes = payload.routes.map((rt, idx) => ({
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
  const expandedSpawns = [];
  payload.spawns.forEach((sp) => {
    const count = sp.count;
    for (let i = 0; i < count; i++) {
      expandedSpawns.push({
        id: count === 1 ? sp.id : `${sp.id}_${i + 1}`,
        at: Number((sp.at + i * sp.interval).toFixed(3)),
        enemy: sp.enemy_id,
        route: sp.route_index,
      });
    }
  });
  expandedSpawns.sort((a, b) => a.at - b.at || a.route - b.route || a.id.localeCompare(b.id));

  return {
    v: 2,
    id: payload.id || "custom_level",
    name: payload.name,
    meta: {
      difficulty: payload.difficulty,
      tags: Array.isArray(payload.tags) ? payload.tags.slice() : [],
      note: payload.description || "",
      deployLimit: Number(payload.options.characterLimit),
      lifeLimit: Number(payload.options.maxLifePoint),
    },
    stage: {
      rows: tileRows,
      rect: { r0: 0, r1: payload.rows - 1, c0: 0, c1: payload.cols - 1 },
      routes: exportedRoutes,
    },
    spawns: expandedSpawns,
  };
}

export function studioResizeLevelGrid(newRows, newCols) {
  const lv = state.studioLevel;
  if (!lv) return;
  const rows = studioClampInt(newRows, 3, 16, lv.rows);
  const cols = studioClampInt(newCols, 4, 20, lv.cols);
  const nextTiles = [];
  for (let r = 0; r < rows; r++) {
    const rowArr = [];
    for (let c = 0; c < cols; c++) {
      rowArr.push((lv.tiles[r] && lv.tiles[r][c]) || "tile_road");
    }
    nextTiles.push(rowArr);
  }
  lv.rows = rows;
  lv.cols = cols;
  lv.tiles = nextTiles;
  lv.routes.forEach((rt) => {
    if (rt.start) {
      rt.start.row = Math.min(rows - 1, rt.start.row);
      rt.start.col = Math.min(cols - 1, rt.start.col);
    }
    if (rt.end) {
      rt.end.row = Math.min(rows - 1, rt.end.row);
      rt.end.col = Math.min(cols - 1, rt.end.col);
    }
    rt.checkpoints.forEach((cp) => {
      cp.row = Math.min(rows - 1, cp.row);
      cp.col = Math.min(cols - 1, cp.col);
    });
  });
  $("studio-level-rows").value = rows;
  $("studio-level-cols").value = cols;
  state.studioDirty.level = true;
  studioRenderLevelEditor();
  toast(`已调整地图尺寸为 ${rows}×${cols}`, "ok");
}

export function studioCurrentRoute() {
  const lv = state.studioLevel;
  if (!lv || !Array.isArray(lv.routes) || !lv.routes.length) return null;
  const idx = Math.max(0, Math.min(lv.routes.length - 1, state.studioSelectedRouteIdx));
  state.studioSelectedRouteIdx = idx;
  return lv.routes[idx];
}

export function studioRenderLevelSelect() {
  const sel = $("studio-level-select");
  if (!sel) return;
  const curId = state.studioLevelOriginalId || (state.studioLevel ? state.studioLevel.id : "");
  if (!state.studioLevels.length) {
    sel.innerHTML = '<option value="">(暂无关卡)</option>';
    return;
  }
  sel.innerHTML = state.studioLevels
    .map((item) => {
      const isBuiltin = Boolean(item.builtin ?? item.is_builtin);
      const id = String(item.id || "");
      const label = `${isBuiltin ? "[内置]" : "[自制]"} ${item.name || id} (${id})`;
      return `<option value="${esc(id)}" ${id === curId ? "selected" : ""}>${esc(label)}</option>`;
    })
    .join("");
}

export function studioRenderLevelStats() {
  const lv = state.studioLevel;
  if (!lv) return;
  const modeTag = $("studio-level-mode-tag");
  if (modeTag) {
    modeTag.textContent = lv.builtin ? "内置模板" : "自制草稿";
    modeTag.className = lv.builtin ? "tag tag-amber" : "tag tag-cyan";
  }
  studioUpdateLevelDeleteBtn();
  const statsTag = $("studio-level-stats-tag");
  if (statsTag) {
    statsTag.textContent = `${lv.rows}×${lv.cols} · ${lv.routes.length} 路线 · ${lv.spawns.length} 出怪`;
  }
  const spTag = $("studio-level-spawns-tag");
  if (spTag) {
    const totalCnt = lv.spawns.reduce((acc, s) => acc + Math.max(1, Math.round(safeNum(s.count, 1))), 0);
    spTag.textContent = `${lv.spawns.length} 组出怪 · 共 ${totalCnt} 只`;
  }
}

export function studioRenderLevelMeta() {
  const lv = state.studioLevel;
  if (!lv) return;
  $("studio-level-id").value = lv.id || "";
  $("studio-level-name").value = lv.name || "";
  $("studio-level-desc").value = lv.description || "";
  $("studio-level-difficulty").value = lv.difficulty || "NORMAL";
  $("studio-level-rows").value = lv.rows;
  $("studio-level-cols").value = lv.cols;
  $("studio-level-init-cost").value = lv.options.initialCost;
  $("studio-level-max-cost").value = lv.options.maxCost;
  $("studio-level-max-life").value = lv.options.maxLifePoint;
  $("studio-level-char-limit").value = lv.options.characterLimit;
}

export function studioRenderLevelModeAndPalette() {
  const isRoute = state.studioLevelMode === "route";
  const btnPaint = $("btn-studio-level-mode-paint");
  const btnRoute = $("btn-studio-level-mode-route");
  if (btnPaint) {
    btnPaint.classList.toggle("active", !isRoute);
    btnPaint.classList.toggle("btn-cyan", !isRoute);
    btnPaint.classList.toggle("btn-ghost", isRoute);
  }
  if (btnRoute) {
    btnRoute.classList.toggle("active", isRoute);
    btnRoute.classList.toggle("btn-cyan", isRoute);
    btnRoute.classList.toggle("btn-ghost", !isRoute);
  }
  document.querySelectorAll("#studio-level-tile-palette .studio-tile-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tileKey === state.studioActiveTile);
  });
  const hint = $("studio-level-canvas-hint");
  if (hint) {
    const tileLabel = (STUDIO_TILE_META[state.studioActiveTile] || {}).label || state.studioActiveTile;
    hint.textContent = isRoute
      ? `绘路模式（当前 R${state.studioSelectedRouteIdx}）：点击格子依次设置起点 / 中途节点 / 终点（row=0 在顶部）`
      : `绘地模式（当前画笔: ${tileLabel}）：点击或拖拽格子绘制地形（row=0 在顶部）`;
  }
}

export function studioLevelTilePosToSvg(row, col, rows) {
  return {
    x: (col + 0.5) * STUDIO_LEVEL_CELL,
    y: (row + 0.5) * STUDIO_LEVEL_CELL,
  };
}

export function studioPaintSingleCell(r, c) {
  const lv = state.studioLevel;
  if (!lv || !lv.tiles[r] || lv.tiles[r][c] === undefined) return;
  const key = state.studioActiveTile;
  if (lv.tiles[r][c] !== key) state.studioDirty.level = true;
  lv.tiles[r][c] = key;
  const cell = document.querySelector(`#studio-level-grid .studio-level-cell[data-row="${r}"][data-col="${c}"]`);
  if (cell) {
    const meta = STUDIO_TILE_META[key] || STUDIO_TILE_META.tile_road;
    cell.className = `studio-level-cell ${meta.cls}`;
    cell.title = `(${r}, ${c}) ${meta.label} [${key}]`;
    const g = cell.querySelector(".cell-glyph");
    if (g) g.textContent = meta.glyph;
  }
}

export function studioHandleLevelCellAction(r, c, isDrag) {
  const lv = state.studioLevel;
  if (!lv) return;
  if (state.studioLevelMode === "paint") {
    studioPaintSingleCell(r, c);
    return;
  }
  if (isDrag) return;
  if (!lv.routes.length) {
    lv.routes.push({ motion_mode: "WALK", start: null, end: null, checkpoints: [] });
    state.studioSelectedRouteIdx = 0;
  }
  const rt = studioCurrentRoute();
  if (!rt) return;
  if (!rt.start) {
    rt.start = { row: r, col: c };
  } else if (!rt.end) {
    rt.end = { row: r, col: c };
  } else {
    const last = rt.checkpoints.length ? rt.checkpoints[rt.checkpoints.length - 1] : rt.start;
    if (!last || last.row !== rt.end.row || last.col !== rt.end.col) {
      rt.checkpoints.push({ type: "MOVE", row: rt.end.row, col: rt.end.col, time: 0 });
    }
    rt.end = { row: r, col: c };
  }
  state.studioDirty.level = true;
  studioRenderRouteSidebar();
  studioRenderLevelRouteSvg();
  studioUpdateSimMaxT();
  studioRenderLevelStats();
}

export function studioRenderLevelGrid() {
  const lv = state.studioLevel;
  const wrap = $("studio-level-stage-wrap");
  const grid = $("studio-level-grid");
  if (!lv || !wrap || !grid) return;
  wrap.style.aspectRatio = `${lv.cols} / ${lv.rows}`;
  wrap.style.minWidth = lv.cols > 12 ? `${lv.cols * 40}px` : "320px";
  grid.style.gridTemplateColumns = `repeat(${lv.cols}, minmax(0, 1fr))`;
  grid.style.gridTemplateRows = `repeat(${lv.rows}, minmax(0, 1fr))`;

  const parts = [];
  for (let r = 0; r < lv.rows; r++) {
    for (let c = 0; c < lv.cols; c++) {
      const key = lv.tiles[r][c] || "tile_road";
      const meta = STUDIO_TILE_META[key] || STUDIO_TILE_META.tile_road;
      parts.push(
        `<div class="studio-level-cell ${meta.cls}" data-row="${r}" data-col="${c}" title="(${r}, ${c}) ${esc(meta.label)} [${esc(key)}]"><span class="cell-glyph">${esc(meta.glyph)}</span><span class="cell-coord">${r},${c}</span></div>`
      );
    }
  }
  grid.innerHTML = parts.join("");

  grid.querySelectorAll(".studio-level-cell").forEach((cell) => {
    const r = Number(cell.dataset.row);
    const c = Number(cell.dataset.col);
    cell.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      state.studioLevelPainting = state.studioLevelMode === "paint";
      studioHandleLevelCellAction(r, c, false);
    });
    cell.addEventListener("pointerenter", () => {
      if (state.studioLevelPainting && state.studioLevelMode === "paint") {
        studioHandleLevelCellAction(r, c, true);
      }
    });
  });
}

export function studioGetRoutePoints(rt) {
  const pts = [];
  if (!rt) return pts;
  if (rt.start) pts.push({ kind: "start", row: rt.start.row, col: rt.start.col, waitSec: 0, cpIdx: -1 });
  (rt.checkpoints || []).forEach((cp, idx) => {
    pts.push({
      kind: cp.type === "WAIT_FOR_SECONDS" ? "wait" : "cp",
      row: cp.row,
      col: cp.col,
      waitSec: cp.type === "WAIT_FOR_SECONDS" ? Math.max(0.1, safeNum(cp.time, 2)) : 0,
      cpIdx: idx,
    });
  });
  if (rt.end) pts.push({ kind: "end", row: rt.end.row, col: rt.end.col, waitSec: 0, cpIdx: -1 });
  return pts;
}

export function studioRenderLevelRouteSvg() {
  const lv = state.studioLevel;
  const svg = $("studio-level-route-svg");
  if (!lv || !svg) return;
  const w = lv.cols * STUDIO_LEVEL_CELL;
  const h = lv.rows * STUDIO_LEVEL_CELL;
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

  const CHAMFER_CASING = "-12.5,-8 -8,-12.5 8,-12.5 12.5,-8 12.5,8 8,12.5 -8,12.5 -12.5,8";
  const CHAMFER_PLATE = "-11,-7 -7,-11 7,-11 11,-7 11,7 7,11 -7,11 -11,7";

  // Pre-collect overlapping start/end badges per tile so co-located S#/E# stay 100% legible
  const endpointBuckets = new Map();
  lv.routes.forEach((rt, rIdx) => {
    const pts = studioGetRoutePoints(rt);
    pts.forEach((p, ptIdx) => {
      if (p.kind !== "start" && p.kind !== "end") return;
      const key = `${p.row},${p.col}`;
      if (!endpointBuckets.has(key)) endpointBuckets.set(key, []);
      endpointBuckets.get(key).push(`${rIdx}:${ptIdx}`);
    });
  });

  const endpointOffsetFor = (row, col, token) => {
    const bucket = endpointBuckets.get(`${row},${col}`);
    if (!bucket || bucket.length <= 1) return { dx: 0, dy: 0 };
    const slot = bucket.indexOf(token);
    if (slot < 0) return { dx: 0, dy: 0 };
    if (bucket.length === 2) {
      return { dx: 0, dy: slot === 0 ? -12 : 12 };
    }
    const gridOffsets = [
      { dx: -11, dy: -11 },
      { dx: 11, dy: -11 },
      { dx: -11, dy: 11 },
      { dx: 11, dy: 11 },
    ];
    return gridOffsets[slot % gridOffsets.length];
  };

  // Draw non-selected routes first, selected route last so active route always sits cleanly on top
  const renderOrder = lv.routes
    .map((rt, rIdx) => ({ rt, rIdx }))
    .sort((a, b) => {
      const aSel = a.rIdx === state.studioSelectedRouteIdx ? 1 : 0;
      const bSel = b.rIdx === state.studioSelectedRouteIdx ? 1 : 0;
      return aSel - bSel || a.rIdx - b.rIdx;
    });

  const parts = [];
  renderOrder.forEach(({ rt, rIdx }) => {
    const color = STUDIO_ROUTE_COLORS[rIdx % STUDIO_ROUTE_COLORS.length];
    const isSelected = rIdx === state.studioSelectedRouteIdx;
    const pts = studioGetRoutePoints(rt);
    if (!pts.length) return;
    const coords = pts.map((p) => studioLevelTilePosToSvg(p.row, p.col, lv.rows));
    const strokeW = isSelected ? 4 : 2.2;
    const opacity = isSelected ? 0.96 : 0.52;
    const haloOpacity = isSelected ? 0.84 : 0.5;
    const dash = rt.motion_mode === "FLY" ? ' stroke-dasharray="8 6"' : "";

    if (coords.length >= 2) {
      const polyStr = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
      // Pass 1: dark obsidian halo casing so lines pop crisply over every tile surface
      parts.push(
        `<polyline points="${polyStr}" fill="none" stroke="#0b0c0f" stroke-width="${(strokeW + 3.5).toFixed(1)}" stroke-linecap="square" stroke-linejoin="bevel" opacity="${haloOpacity}"${dash} />`
      );
      // Pass 2: luminous PRTS route line
      parts.push(
        `<polyline points="${polyStr}" fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-linecap="square" stroke-linejoin="bevel" opacity="${opacity}"${dash} />`
      );
      for (let i = 0; i < coords.length - 1; i++) {
        const a = coords[i];
        const b = coords[i + 1];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len < 10) continue;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
        parts.push(
          `<polygon points="-6,-4.5 7,0 -6,4.5 -3,0" fill="${color}" stroke="#0b0c0f" stroke-width="1.2" stroke-linejoin="miter" opacity="${opacity}" transform="translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${ang.toFixed(1)})" />`
        );
      }
    }

    pts.forEach((p, idx) => {
      const c = coords[idx];
      if (p.kind === "start") {
        const off = endpointOffsetFor(p.row, p.col, `${rIdx}:${idx}`);
        const bx = c.x + off.dx;
        const by = c.y + off.dy;
        parts.push(
          `<g transform="translate(${bx.toFixed(1)},${by.toFixed(1)})" opacity="${opacity}">` +
            `<polygon points="${CHAMFER_CASING}" fill="#0b0c0f" fill-opacity="0.88" />` +
            `<polygon points="${CHAMFER_PLATE}" fill="rgba(56,10,15,0.95)" stroke="${color}" stroke-width="2.2" />` +
            `<text x="0" y="3.5" text-anchor="middle" font-size="9" font-weight="700" fill="#f1f3f5" font-family="Consolas, monospace">S${rIdx}</text>` +
            "</g>"
        );
      } else if (p.kind === "end") {
        const off = endpointOffsetFor(p.row, p.col, `${rIdx}:${idx}`);
        const bx = c.x + off.dx;
        const by = c.y + off.dy;
        parts.push(
          `<g transform="translate(${bx.toFixed(1)},${by.toFixed(1)})" opacity="${opacity}">` +
            `<polygon points="${CHAMFER_CASING}" fill="#0b0c0f" fill-opacity="0.88" />` +
            `<polygon points="${CHAMFER_PLATE}" fill="rgba(7,28,38,0.95)" stroke="${color}" stroke-width="2.2" />` +
            `<text x="0" y="3.5" text-anchor="middle" font-size="9" font-weight="700" fill="#f1f3f5" font-family="Consolas, monospace">E${rIdx}</text>` +
            "</g>"
        );
      } else if (p.kind === "wait") {
        parts.push(
          `<g transform="translate(${c.x.toFixed(1)},${c.y.toFixed(1)})" opacity="${opacity}">` +
            `<polygon points="0,-13 13,0 0,13 -13,0" fill="#0b0c0f" fill-opacity="0.86" stroke="${color}" stroke-width="1.4" />` +
            `<polygon points="0,-10.5 10.5,0 0,10.5 -10.5,0" fill="#f5c518" stroke="#0b0c0f" stroke-width="1.2" />` +
            `<text x="0" y="3" text-anchor="middle" font-size="8" font-weight="700" fill="#0b0c0f" font-family="Consolas, monospace">W${p.cpIdx + 1}</text>` +
            "</g>"
        );
      } else {
        parts.push(
          `<g transform="translate(${c.x.toFixed(1)},${c.y.toFixed(1)})" opacity="${opacity}">` +
            `<polygon points="0,-11.5 11.5,0 0,11.5 -11.5,0" fill="#0b0c0f" fill-opacity="0.86" />` +
            `<polygon points="0,-9.5 9.5,0 0,9.5 -9.5,0" fill="#0b0c0f" stroke="${color}" stroke-width="2" />` +
            `<text x="0" y="3" text-anchor="middle" font-size="8.5" font-weight="700" fill="#f1f3f5" font-family="Consolas, monospace">${p.cpIdx + 1}</text>` +
            "</g>"
        );
      }
    });
  });

  parts.push('<g id="studio-level-sim-layer"></g>');
  svg.innerHTML = parts.join("");
  studioRenderLevelSimFrame();
}

export function studioRenderRouteSidebar() {
  const lv = state.studioLevel;
  const listEl = $("studio-route-list");
  const wpEl = $("studio-route-waypoints");
  if (!lv || !listEl || !wpEl) return;

  const rt = studioCurrentRoute();
  listEl.innerHTML = lv.routes
    .map((r, idx) => {
      const color = STUDIO_ROUTE_COLORS[idx % STUDIO_ROUTE_COLORS.length];
      const ptsCount = studioGetRoutePoints(r).length;
      const activeCls = idx === state.studioSelectedRouteIdx ? "active" : "";
      return `<button type="button" class="studio-route-item ${activeCls}" data-route-idx="${idx}">
        <span class="inline-group" style="gap:6px;">
          <span class="studio-route-swatch" style="background:${color};"></span>
          <strong class="mono">R${idx}</strong>
          <span class="muted">${esc(r.motion_mode)}</span>
        </span>
        <span class="mono muted">${ptsCount} 节点</span>
      </button>`;
    })
    .join("");

  listEl.querySelectorAll("[data-route-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.studioSelectedRouteIdx = Number(btn.dataset.routeIdx);
      studioRenderRouteSidebar();
      studioRenderLevelModeAndPalette();
      studioRenderLevelRouteSvg();
    });
  });

  const badge = $("studio-route-cur-badge");
  if (badge) badge.textContent = rt ? `R${state.studioSelectedRouteIdx}` : "--";
  const motionSel = $("studio-route-motion");
  if (motionSel && rt) motionSel.value = rt.motion_mode || "WALK";

  if (!rt) {
    wpEl.innerHTML = '<div class="empty-cell">请点击「+ 新增路线」</div>';
    return;
  }
  const pts = studioGetRoutePoints(rt);
  if (!pts.length) {
    wpEl.innerHTML = '<div class="empty-cell">请切换至「绘路模式」点击画布格子添加节点</div>';
    return;
  }

  wpEl.innerHTML = pts
    .map((p) => {
      if (p.kind === "start") {
        return `<div class="studio-wp-row wp-start">
          <div class="studio-wp-top">
            <span class="mono"><strong>起点</strong> (${p.row}, ${p.col})</span>
            <button type="button" class="btn btn-ghost btn-sm" data-wp-clear="start">清除</button>
          </div>
        </div>`;
      }
      if (p.kind === "end") {
        return `<div class="studio-wp-row wp-end">
          <div class="studio-wp-top">
            <span class="mono"><strong>终点</strong> (${p.row}, ${p.col})</span>
            <button type="button" class="btn btn-ghost btn-sm" data-wp-clear="end">清除</button>
          </div>
        </div>`;
      }
      const isWait = p.kind === "wait";
      return `<div class="studio-wp-row ${isWait ? "wp-wait" : ""}">
        <div class="studio-wp-top">
          <span class="mono"><strong>#${p.cpIdx + 1}</strong> (${p.row}, ${p.col})</span>
          <div class="inline-group" style="gap:4px;">
            <button type="button" class="btn btn-ghost btn-sm" data-wp-up="${p.cpIdx}" title="上移">↑</button>
            <button type="button" class="btn btn-ghost btn-sm" data-wp-down="${p.cpIdx}" title="下移">↓</button>
            <button type="button" class="btn btn-rose btn-sm" data-wp-del="${p.cpIdx}" title="删除">×</button>
          </div>
        </div>
        <div class="studio-wp-wait-ctrl">
          <label class="studio-inline-check">
            <input type="checkbox" data-wp-wait-toggle="${p.cpIdx}" ${isWait ? "checked" : ""} />
            WAIT_FOR_SECONDS
          </label>
          ${
            isWait
              ? `<input type="number" class="input mono" min="0.1" step="0.5" value="${esc(p.waitSec)}" data-wp-wait-time="${p.cpIdx}" /><span>s</span>`
              : '<span class="muted">MOVE</span>'
          }
        </div>
      </div>`;
    })
    .join("");

  wpEl.querySelectorAll("[data-wp-clear]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.wpClear === "start") rt.start = null;
      if (btn.dataset.wpClear === "end") rt.end = null;
      state.studioDirty.level = true;
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioUpdateSimMaxT();
    });
  });
  wpEl.querySelectorAll("[data-wp-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      rt.checkpoints.splice(Number(btn.dataset.wpDel), 1);
      state.studioDirty.level = true;
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioUpdateSimMaxT();
    });
  });
  wpEl.querySelectorAll("[data-wp-up]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = Number(btn.dataset.wpUp);
      if (i <= 0) return;
      const tmp = rt.checkpoints[i - 1];
      rt.checkpoints[i - 1] = rt.checkpoints[i];
      rt.checkpoints[i] = tmp;
      state.studioDirty.level = true;
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioUpdateSimMaxT();
    });
  });
  wpEl.querySelectorAll("[data-wp-down]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = Number(btn.dataset.wpDown);
      if (i >= rt.checkpoints.length - 1) return;
      const tmp = rt.checkpoints[i + 1];
      rt.checkpoints[i + 1] = rt.checkpoints[i];
      rt.checkpoints[i] = tmp;
      state.studioDirty.level = true;
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioUpdateSimMaxT();
    });
  });
  wpEl.querySelectorAll("[data-wp-wait-toggle]").forEach((cb) => {
    cb.addEventListener("change", () => {
      const cp = rt.checkpoints[Number(cb.dataset.wpWaitToggle)];
      if (!cp) return;
      if (cb.checked) {
        cp.type = "WAIT_FOR_SECONDS";
        cp.time = cp.time > 0 ? cp.time : 2.5;
      } else {
        cp.type = "MOVE";
        cp.time = 0;
      }
      state.studioDirty.level = true;
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioUpdateSimMaxT();
    });
  });
  wpEl.querySelectorAll("[data-wp-wait-time]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const cp = rt.checkpoints[Number(inp.dataset.wpWaitTime)];
      if (!cp) return;
      cp.time = Math.max(0.1, safeNum(inp.value, 2));
      state.studioDirty.level = true;
      studioUpdateSimMaxT();
    });
  });
}

// --- 2D Wave Timeline Preview Player ---
let _simScheduleCache = null;

export function studioInvalidateSimCache() {
  _simScheduleCache = null;
}

export function studioBuildSimSchedule(lv) {
  if (!lv) return { instances: [], maxT: 30, capped: false };
  if (_simScheduleCache && _simScheduleCache.level === lv) {
    return _simScheduleCache.schedule;
  }
  const instances = [];
  let maxEnd = 10;
  let capped = false;

  lv.spawns.forEach((sp) => {
    const rIdx = Math.max(0, Math.min(lv.routes.length - 1, Math.round(safeNum(sp.route_index, 0))));
    const rt = lv.routes[rIdx];
    const pts = studioGetRoutePoints(rt);
    if (!pts.length) return;
    const enemyMeta = state.studioEnemyCache[sp.enemy_id] || {};
    const m = sp.mods && typeof sp.mods === "object" ? sp.mods : sp;
    const baseSpeed = Math.max(0.25, safeNum(enemyMeta.move_speed ?? enemyMeta.ms, 1.0));
    const tileSpeed = Math.max(0.2, baseSpeed * Math.max(0.1, safeNum(m.ms_mult, 1)));
    const rawCount = Math.max(1, Math.round(safeNum(sp.count, 1)));
    if (rawCount > 40) capped = true;
    const count = Math.min(40, rawCount);
    const interval = Math.max(0, safeNum(sp.interval, 1.5));
    const at = Math.max(0, safeNum(sp.at, 0));

    const segs = [];
    let relT = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i > 0) {
        const prev = pts[i - 1];
        const dist = Math.hypot(p.col - prev.col, p.row - prev.row);
        const dur = dist / tileSpeed;
        if (dur > 0) {
          segs.push({ t0: relT, t1: relT + dur, r0: prev.row, c0: prev.col, r1: p.row, c1: p.col, wait: false });
          relT += dur;
        }
      }
      if (p.waitSec > 0) {
        segs.push({ t0: relT, t1: relT + p.waitSec, r0: p.row, c0: p.col, r1: p.row, c1: p.col, wait: true });
        relT += p.waitSec;
      }
    }

    for (let n = 0; n < count; n++) {
      const spawnTime = at + n * interval;
      const endTime = spawnTime + relT;
      if (endTime > maxEnd) maxEnd = endTime;
      instances.push({
        spawnTime,
        endTime,
        routeIdx: rIdx,
        enemyId: sp.enemy_id,
        shortLabel: String(sp.enemy_id || "E").split("_").pop().slice(0, 3).toUpperCase(),
        isHeavy: safeNum(m.hp_mult, 1) >= 2 || String(enemyMeta.level_type || "").toUpperCase() === "BOSS",
        segs,
        startPos: pts[0],
      });
    }
  });

  const schedule = { instances, maxT: Math.max(10, Math.ceil(maxEnd + 2)), capped };
  _simScheduleCache = { level: lv, schedule };
  return schedule;
}

export function studioUpdateSimMaxT() {
  studioInvalidateSimCache();
  const { maxT } = studioBuildSimSchedule(state.studioLevel);
  state.studioLevelSim.maxT = maxT;
  if (state.studioLevelSim.t > maxT) state.studioLevelSim.t = maxT;
  const scrub = $("studio-level-scrubber");
  if (scrub) scrub.max = String(maxT);
  studioRenderLevelSimFrame();
}

export function studioRenderLevelSimFrame() {
  const lv = state.studioLevel;
  const sim = state.studioLevelSim;
  const layer = $("studio-level-sim-layer");
  const scrub = $("studio-level-scrubber");
  const timeLbl = $("studio-level-time-label");
  const activeLbl = $("studio-level-active-enemies");
  if (scrub) scrub.value = sim.t.toFixed(1);
  if (timeLbl) timeLbl.textContent = `${sim.t.toFixed(1)}s / ${sim.maxT.toFixed(1)}s`;
  if (!lv || !layer) return;

  const { instances, capped } = studioBuildSimSchedule(lv);
  let active = 0;
  let finished = 0;
  const dots = [];

  instances.forEach((inst) => {
    if (sim.t < inst.spawnTime) return;
    if (sim.t >= inst.endTime) {
      finished++;
      return;
    }
    active++;
    const rel = sim.t - inst.spawnTime;
    let r = inst.startPos.row;
    let c = inst.startPos.col;
    let waiting = false;
    for (let i = 0; i < inst.segs.length; i++) {
      const s = inst.segs[i];
      if (rel >= s.t0 && rel <= s.t1) {
        const frac = s.t1 > s.t0 ? (rel - s.t0) / (s.t1 - s.t0) : 1;
        r = s.r0 + (s.r1 - s.r0) * frac;
        c = s.c0 + (s.c1 - s.c0) * frac;
        waiting = s.wait;
        break;
      }
    }
    const pos = studioLevelTilePosToSvg(r, c, lv.rows);
    const color = STUDIO_ROUTE_COLORS[inst.routeIdx % STUDIO_ROUTE_COLORS.length];
    const lblLen = String(inst.shortLabel || "").length;
    const radius = inst.isHeavy ? 11.5 : lblLen >= 3 ? 9.5 : 8.5;
    const fontSize = inst.isHeavy ? 7.5 : lblLen >= 3 ? 6.8 : 7.5;
    const stroke = waiting ? "#ffe14d" : color;
    const heavyRing = inst.isHeavy
      ? `<circle r="${(radius - 3).toFixed(1)}" fill="none" stroke="#f1f3f5" stroke-opacity="0.35" stroke-width="0.8" />`
      : "";
    dots.push(
      `<g transform="translate(${pos.x.toFixed(1)},${pos.y.toFixed(1)})">` +
        `<circle r="${(radius + 2.2).toFixed(1)}" fill="#0b0c0f" opacity="0.88" />` +
        `<circle r="${radius.toFixed(1)}" fill="#13161b" stroke="${stroke}" stroke-width="2.4" />` +
        heavyRing +
        `<text y="2.6" text-anchor="middle" font-size="${fontSize}" font-weight="700" fill="#f1f3f5" font-family="Consolas, monospace">${esc(inst.shortLabel)}</text>` +
        "</g>"
    );
  });

  layer.innerHTML = dots.join("");
  if (activeLbl) activeLbl.textContent = `场上: ${active} · 完成: ${finished}${capped ? " · 预览限40/波" : ""}`;
}

export function studioStopLevelSim() {
  const sim = state.studioLevelSim;
  sim.playing = false;
  if (sim.rafId) {
    cancelAnimationFrame(sim.rafId);
    sim.rafId = 0;
  }
  const btn = $("btn-studio-level-play");
  if (btn) btn.textContent = "播放预览";
}

export function studioStepLevelSim(ts) {
  const sim = state.studioLevelSim;
  if (!sim.playing) return;
  if (!sim.lastFrameTs) sim.lastFrameTs = ts;
  const dt = Math.min(0.15, (ts - sim.lastFrameTs) / 1000);
  sim.lastFrameTs = ts;
  sim.t += dt * sim.speed;
  if (sim.t >= sim.maxT) {
    sim.t = sim.maxT;
    studioRenderLevelSimFrame();
    studioStopLevelSim();
    return;
  }
  studioRenderLevelSimFrame();
  sim.rafId = requestAnimationFrame(studioStepLevelSim);
}

export function studioToggleLevelSimPlay() {
  const sim = state.studioLevelSim;
  if (sim.playing) {
    studioStopLevelSim();
    return;
  }
  studioUpdateSimMaxT();
  if (sim.t >= sim.maxT) sim.t = 0;
  sim.speed = Math.max(0.25, safeNum($("studio-level-sim-speed").value, 1));
  sim.playing = true;
  sim.lastFrameTs = 0;
  const btn = $("btn-studio-level-play");
  if (btn) btn.textContent = "暂停";
  sim.rafId = requestAnimationFrame(studioStepLevelSim);
}

export function studioResetLevelSim() {
  studioStopLevelSim();
  state.studioLevelSim.t = 0;
  studioUpdateSimMaxT();
}

// --- Enemy Picker & Spawns Table ---
export function studioRenderSpawnsTable() {
  const lv = state.studioLevel;
  const tbody = $("studio-level-spawns-tbody");
  if (!lv || !tbody) return;
  if (!lv.spawns.length) {
    tbody.innerHTML = '<tr><td colspan="11" class="empty-cell">暂无出怪记录，可从上方敌人图鉴点击「+ 加入波次」或手动添加</td></tr>';
    studioRenderLevelStats();
    studioUpdateSimMaxT();
    return;
  }
  const routeOpts = (selectedIdx) =>
    lv.routes
      .map(
        (r, idx) =>
          `<option value="${idx}" ${Number(selectedIdx) === idx ? "selected" : ""}>R${idx} (${esc(r.motion_mode)})</option>`
      )
      .join("");

  tbody.innerHTML = lv.spawns
    .map(
      (sp, i) => `<tr data-spawn-idx="${i}">
        <td><input type="number" class="input mono" min="0" step="1" data-sf="wave" value="${esc(sp.wave)}" /></td>
        <td><input type="number" class="input mono" min="0" step="0.5" data-sf="at" value="${esc(sp.at)}" /></td>
        <td><input type="text" class="input mono spawn-enemy-input" data-sf="enemy_id" value="${esc(sp.enemy_id)}" /></td>
        <td><input type="number" class="input mono" min="1" step="1" data-sf="count" value="${esc(sp.count)}" /></td>
        <td><input type="number" class="input mono" min="0" step="0.5" data-sf="interval" value="${esc(sp.interval)}" /></td>
        <td><select class="input mono" data-sf="route_index">${routeOpts(sp.route_index)}</select></td>
        <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="hp_mult" value="${esc((sp.mods && sp.mods.hp_mult) ?? 1)}" /></td>
        <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="atk_mult" value="${esc((sp.mods && sp.mods.atk_mult) ?? 1)}" /></td>
        <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="def_mult" value="${esc((sp.mods && sp.mods.def_mult) ?? 1)}" /></td>
        <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="ms_mult" value="${esc((sp.mods && sp.mods.ms_mult) ?? 1)}" /></td>
        <td><button type="button" class="btn btn-rose btn-sm" data-spawn-del="${i}">删</button></td>
      </tr>`
    )
    .join("");

  tbody.querySelectorAll("[data-sf]").forEach((el) => {
    el.addEventListener("change", () => {
      const tr = el.closest("tr");
      const idx = Number(tr.dataset.spawnIdx);
      const sp = lv.spawns[idx];
      if (!sp) return;
      const field = el.dataset.sf;
      if (field === "enemy_id") {
        sp.enemy_id = el.value.trim();
      } else if (field === "hp_mult" || field === "atk_mult" || field === "def_mult" || field === "ms_mult") {
        sp.mods = sp.mods && typeof sp.mods === "object" ? sp.mods : { hp_mult: 1, atk_mult: 1, def_mult: 1, ms_mult: 1 };
        sp.mods[field] = Math.max(0.1, safeNum(el.value, 1));
      } else if (field === "wave") {
        sp.wave = Math.max(0, Math.round(safeNum(el.value, 0)));
      } else if (field === "count") {
        sp.count = Math.max(1, Math.round(safeNum(el.value, 1)));
      } else if (field === "route_index") {
        sp.route_index = Math.max(0, Math.round(safeNum(el.value, 0)));
      } else if (field === "interval" || field === "at") {
        sp[field] = Math.max(0, safeNum(el.value, 0));
      } else {
        sp[field] = safeNum(el.value, 1);
      }
      state.studioDirty.level = true;
      studioRenderLevelStats();
      studioUpdateSimMaxT();
    });
  });
  tbody.querySelectorAll("[data-spawn-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      lv.spawns.splice(Number(btn.dataset.spawnDel), 1);
      state.studioDirty.level = true;
      studioRenderSpawnsTable();
    });
  });
  studioRenderLevelStats();
  studioUpdateSimMaxT();
}

export async function searchStudioEnemies() {
  const resBox = $("studio-enemy-results");
  if (!resBox) return;
  const q = $("studio-enemy-search").value.trim();
  const rawType = ($("studio-enemy-type").value || "ALL").trim().toUpperCase();
  const params = { q };
  if (rawType && rawType !== "ALL") {
    params.level_type = rawType;
  }
  try {
    const data = await api(`/api/admin/studio/enemies${qp(params)}`);
    const list = Array.isArray(data) ? data : data.enemies || data.items || [];
    if (!list.length) {
      resBox.innerHTML = '<div class="muted small-meta studio-stage-empty">未找到匹配敌人</div>';
      return;
    }
    list.forEach((en) => {
      const eid = String(en.enemy_id || en.id || en.key || "");
      if (eid) state.studioEnemyCache[eid] = en;
    });
    studioInvalidateSimCache();
    resBox.innerHTML = list
      .slice(0, 60)
      .map((en) => {
        const eid = String(en.enemy_id || en.id || en.key || "");
        const name = String(en.name || eid);
        const ltype = String(en.level_type || en.levelType || "NORMAL").toUpperCase();
        const badgeCls = ltype === "BOSS" ? "tag-rose" : ltype === "ELITE" ? "tag-amber" : "tag-cyan";
        const code = en.enemy_index || en.code || "";
        const hp = en.max_hp ?? en.hp ?? "";
        const atk = en.atk ?? "";
        const ms = en.move_speed ?? en.ms ?? "";
        const stats = [hp !== "" ? `HP:${hp}` : "", atk !== "" ? `ATK:${atk}` : "", ms !== "" ? `MS:${ms}` : ""]
          .filter(Boolean)
          .join(" · ");
        return `<div class="studio-enemy-card">
          <div class="studio-enemy-card-info">
            <div class="studio-enemy-card-title">
              <span>${esc(code ? `${code} ` : "")}${esc(name)}</span>
              <span class="tag ${badgeCls}">${esc(ltype)}</span>
            </div>
            <div class="studio-enemy-card-sub mono">${esc(eid)}${stats ? ` | ${esc(stats)}` : ""}</div>
          </div>
          <button type="button" class="btn btn-emerald btn-sm" data-add-enemy="${esc(eid)}">+ 加入波次</button>
        </div>`;
      })
      .join("");
    resBox.querySelectorAll("[data-add-enemy]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const eid = btn.dataset.addEnemy;
        const lv = state.studioLevel;
        if (!lv) return;
        const lastAt = lv.spawns.length ? Math.max(...lv.spawns.map((s) => safeNum(s.at, 0))) : 0;
        lv.spawns.push({
          id: `sp_${String(lv.spawns.length + 1).padStart(2, "0")}`,
          wave: lv.spawns.length ? lv.spawns[lv.spawns.length - 1].wave : 0,
          at: Number((lastAt + 3).toFixed(1)),
          enemy_id: eid,
          count: 3,
          interval: 2.0,
          route_index: Math.max(0, Math.min(lv.routes.length - 1, state.studioSelectedRouteIdx)),
          mods: {
            hp_mult: 1.0,
            atk_mult: 1.0,
            def_mult: 1.0,
            ms_mult: 1.0,
          },
        });
        state.studioDirty.level = true;
        studioRenderSpawnsTable();
        toast(`已加入波次: ${eid}`, "ok");
      });
    });
  } catch (e) {
    resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">检索敌人失败: ${esc(e.message)}</div>`;
  }
}

export function studioRenderLevelEditor() {
  if (!state.studioLevel) state.studioLevel = studioCreateStarterLevel();
  studioRenderLevelSelect();
  studioRenderLevelMeta();
  studioRenderLevelModeAndPalette();
  studioRenderLevelGrid();
  studioRenderRouteSidebar();
  studioRenderLevelRouteSvg();
  studioRenderSpawnsTable();
  studioRenderLevelStats();
}

// --- Level CRUD & Official / arksim-v2 Import/Export ---
export function studioRenderLevelBindings() {
  const tbody = $("studio-level-bindings-tbody");
  const tag = $("studio-level-bindings-tag");
  const list = Array.isArray(state.studioLevelBindings) ? state.studioLevelBindings : [];
  if (tag) tag.textContent = `${list.length} 个已挂载载体`;
  if (!tbody) return;
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">暂无已挂载载体</td></tr>';
    return;
  }
  tbody.innerHTML = list
    .map((b) => {
      const sid = String(b.stage_id || b.stageId || "");
      const lkey = String(b.level_key || b.levelKey || b.level_id || "");
      const cname = String(b.custom_level_name || b.name || lkey || "--");
      return `<tr>
        <td class="mono">${esc(sid)}</td>
        <td class="mono">${esc(lkey)}</td>
        <td>${esc(cname)}</td>
        <td><button type="button" class="btn btn-rose btn-sm" data-unbind-stage="${esc(sid)}">解绑</button></td>
      </tr>`;
    })
    .join("");
  tbody.querySelectorAll("[data-unbind-stage]").forEach((btn) => {
    btn.addEventListener("click", () => unbindStudioLevelCarrier(btn.dataset.unbindStage));
  });
}

export async function loadStudioLevels(silent = false, selectId = "", forceReload = false) {
  try {
    const data = await api("/api/admin/studio/levels");
    const list = Array.isArray(data) ? data : data.levels || data.items || [];
    state.studioLevels = list;
    if (Array.isArray(data.bindings) || Array.isArray(data.level_bindings)) {
      state.studioLevelBindings = data.bindings || data.level_bindings;
    } else {
      try {
        const bData = await api("/api/admin/studio/levels/bindings");
        state.studioLevelBindings = Array.isArray(bData) ? bData : bData.bindings || [];
      } catch (_e) {
        // ignore if bindings are embedded or not ready yet
      }
    }
    studioRenderLevelBindings();

    if (!selectId && state.studioDirty.level && state.studioLevel) {
      if (!forceReload) {
        studioRenderLevelSelect();
        studioRenderSummary(state.studioSummary || {});
        return;
      }
      if (!window.confirm("当前关卡草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
        studioRenderLevelSelect();
        studioRenderSummary(state.studioSummary || {});
        return;
      }
    }

    const targetId = selectId || state.studioLevelOriginalId || (state.studioLevel && state.studioLevel.id) || (list[0] && list[0].id) || "";
    if (targetId) {
      const match = list.find((item) => String(item.id) === String(targetId));
      if (match) {
        if (Array.isArray(match.tiles)) {
          state.studioLevel = studioCloneLevel(match);
          state.studioLevelOriginalId = String(state.studioLevel.id || "");
          state.studioDirty.level = false;
        } else {
          await selectStudioLevel(targetId, true, true);
          return;
        }
      } else if (!state.studioLevel) {
        state.studioLevel = studioCreateStarterLevel();
        state.studioLevelOriginalId = "";
        state.studioDirty.level = false;
      }
    } else if (!state.studioLevel) {
      state.studioLevel = studioCreateStarterLevel();
      state.studioLevelOriginalId = "";
      state.studioDirty.level = false;
    }
    studioRenderLevelEditor();
    studioRenderSummary(state.studioSummary || {});
  } catch (e) {
    if (!state.studioLevel) {
      state.studioLevel = studioCreateStarterLevel();
      state.studioLevelOriginalId = "";
      studioRenderLevelEditor();
    }
    studioRenderLevelBindings();
    if (!silent) toast(`加载关卡列表失败: ${e.message}`, "err");
  }
}

export async function selectStudioLevel(levelId, silent = false, skipConfirm = false) {
  if (!levelId) return;
  if (!skipConfirm && state.studioDirty.level && state.studioLevel && String(levelId) !== String(state.studioLevelOriginalId)) {
    if (!window.confirm("当前关卡草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
      studioRenderLevelSelect();
      return;
    }
  }
  let found = state.studioLevels.find((x) => String(x.id) === String(levelId));
  if (!found || !Array.isArray(found.tiles)) {
    try {
      const full = await api(`/api/admin/studio/levels/${encodeURIComponent(levelId)}`);
      found = full.level || full;
    } catch (e) {
      if (!silent) toast(`读取关卡失败: ${e.message}`, "err");
      return;
    }
  }
  studioStopLevelSim();
  state.studioLevelSim.t = 0;
  studioInvalidateSimCache();
  state.studioLevel = studioCloneLevel(found);
  state.studioLevelOriginalId = String(state.studioLevel.id || "");
  state.studioDirty.level = false;
  state.studioSelectedRouteIdx = 0;
  studioRenderLevelEditor();
}

export async function saveStudioLevel() {
  const payload = studioBuildLevelPayload();
  if (!payload.id) {
    toast("请填写关卡 ID (id)", "err");
    return;
  }
  if (
    payload.id !== state.studioLevelOriginalId &&
    state.studioLevels.some((x) => String(x.id) === String(payload.id) && !(x.builtin ?? x.is_builtin))
  ) {
    if (!window.confirm(`服务器上已存在同 ID 自定义关卡 "${payload.id}"，是否覆盖？`)) {
      return;
    }
  }
  try {
    const res = await api("/api/admin/studio/levels", { method: "POST", body: payload });
    const savedId = (res.level && res.level.id) || res.id || payload.id;
    state.studioLevelOriginalId = String(savedId);
    state.studioDirty.level = false;
    toast(`已保存自定义关卡: ${savedId}`, "ok");
    await loadStudioLevels(true, savedId, true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`保存关卡失败: ${e.message}`, "err");
  }
}

export async function deleteStudioLevel() {
  studioReadLevelMetaToState(false);
  const lv = state.studioLevel;
  const origId = state.studioLevelOriginalId || "";
  if (!lv || !origId) {
    toast("当前关卡草稿尚未保存，无法删除", "err");
    return;
  }
  if (lv.builtin) {
    toast("内置关卡不可删除，可修改 ID 后另存为自制关卡", "err");
    return;
  }
  if (String(lv.id || "").trim() !== origId) {
    toast(`ID 已被修改（原对象: ${origId}），请先恢复原 ID 或重新选择后再删除`, "err");
    return;
  }
  try {
    await api(`/api/admin/studio/levels/${encodeURIComponent(origId)}`, { method: "DELETE" });
    toast(`已删除自定义关卡: ${origId}`, "ok");
    studioStopLevelSim();
    state.studioLevelSim.t = 0;
    studioInvalidateSimCache();
    state.studioLevel = null;
    state.studioLevelOriginalId = "";
    state.studioDirty.level = false;
    await loadStudioLevels(true, "", true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`删除关卡失败: ${e.message}`, "err");
  }
}

export function exportStudioLevel() {
  const payload = studioBuildLevelPayload();
  studioDownloadJson(payload, `${payload.id || "custom_level"}.aklevel.json`);
}

export function importStudioLevelFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const cloned = studioCloneLevel(parsed);
      cloned.builtin = false;
      if (!cloned.id) cloned.id = studioSlugFromFilename(file.name, "level");
      studioStopLevelSim();
      state.studioLevelSim.t = 0;
      studioInvalidateSimCache();
      state.studioLevel = cloned;
      state.studioLevelOriginalId = "";
      state.studioDirty.level = true;
      state.studioSelectedRouteIdx = 0;
      studioRenderLevelEditor();
      toast(`已导入 ${cloned.name}，记得点击「保存关卡」`, "ok");
    } catch (e) {
      toast(`导入 .aklevel.json 失败: ${e.message}`, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}

export function importOfficialLevelFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    let parsed;
    try {
      parsed = JSON.parse(String(reader.result || "{}"));
    } catch (e) {
      toast(`官服 JSON 解析失败: ${e.message}`, "err");
      return;
    }
    const slug = studioSlugFromFilename(file.name, "official_remix");
    try {
      const res = await api("/api/admin/studio/levels/import/official", {
        method: "POST",
        body: { level_id: slug, name: file.name.replace(/\.json$/i, ""), level_json: parsed, save: false },
      });
      const lvObj = res.level || res;
      studioStopLevelSim();
      state.studioLevelSim.t = 0;
      studioInvalidateSimCache();
      state.studioLevel = studioCloneLevel(lvObj);
      state.studioLevel.builtin = false;
      state.studioLevelOriginalId = "";
      state.studioDirty.level = true;
      state.studioSelectedRouteIdx = 0;
      studioRenderLevelEditor();
      toast(`已解析官服关卡到编辑器草稿 (${state.studioLevel.id})，请检查 ID 后点击「保存关卡」`, "ok");
    } catch (e) {
      toast(`导入官服关卡失败: ${e.message}`, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}

export async function exportOfficialLevelData() {
  const lv = state.studioLevel;
  if (!lv || !lv.id) {
    toast("请先保存并选择一个关卡", "err");
    return;
  }
  try {
    const res = await api(`/api/admin/studio/levels/${encodeURIComponent(lv.id)}/compile`);
    const out = res.level_json || res.level_data || res.compiled || res;
    studioDownloadJson(out, `${lv.id}.level.json`);
  } catch (e) {
    toast(`导出官方 LevelData 失败: ${e.message}`, "err");
  }
}

// --- Official Engine Carrier Bindings ---
export async function bindStudioLevelToCarrier() {
  const lv = state.studioLevel;
  if (!lv || !lv.id) {
    toast("请先保存或选择一个关卡", "err");
    return;
  }
  const stage_id = $("studio-level-bind-stage").value.trim();
  if (!stage_id) {
    toast("请输入载体关 stage_id（如 main_00-01）", "err");
    return;
  }
  try {
    await api(`/api/admin/studio/levels/${encodeURIComponent(lv.id)}/bind`, {
      method: "POST",
      body: { stage_id },
    });
    toast(`已挂载 ${lv.id} 到实机载体关 ${stage_id}`, "ok");
    await loadStudioLevels(true, lv.id);
    loadStudioSummary(true);
  } catch (e) {
    toast(`挂载载体失败: ${e.message}`, "err");
  }
}

export async function unbindStudioLevelCarrier(stageId) {
  if (!stageId) return;
  try {
    await api(`/api/admin/studio/levels/bindings/${encodeURIComponent(stageId)}`, {
      method: "DELETE",
    });
    toast(`已解绑载体关: ${stageId}`, "ok");
    await loadStudioLevels(true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`解绑失败: ${e.message}`, "err");
  }
}

export async function searchStudioLevelStages() {
  const resBox = $("studio-level-stage-results");
  if (!resBox) return;
  const q = $("studio-level-stage-query").value.trim();
  try {
    const data = await api(`/api/admin/studio/stages${qp({ q })}`);
    const list = Array.isArray(data) ? data : data.stages || data.items || [];
    if (!list.length) {
      resBox.innerHTML = '<div class="muted small-meta studio-stage-empty">未找到匹配关卡</div>';
      return;
    }
    resBox.innerHTML = list
      .slice(0, 40)
      .map((st) => {
        const sid = st.stage_id || st.id || st.level_id || "";
        const code = st.code || "";
        const name = st.name || sid;
        return `<button type="button" class="studio-stage-item" data-carrier-pick="${esc(sid)}">
          <span><strong>${esc(code ? `${code} ` : "")}${esc(name)}</strong></span>
          <span class="mono muted">${esc(sid)}</span>
        </button>`;
      })
      .join("");
    resBox.querySelectorAll("[data-carrier-pick]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("studio-level-bind-stage").value = btn.dataset.carrierPick;
        toast(`已选择载体关: ${btn.dataset.carrierPick}`, "ok");
      });
    });
  } catch (e) {
    resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">检索关卡失败: ${esc(e.message)}</div>`;
  }
}

// --- External Browser Simulator Bridge (arksim-v2) ---
export function studioShowSimResult(text, isErr = false) {
  const box = $("studio-sim-result-box");
  if (!box) return;
  box.classList.remove("hidden");
  box.textContent = text;
  box.style.borderLeftColor = isErr ? "var(--rose)" : "var(--cyan)";
}

export function studioSetSimStatusPill(online, latencyMs, label) {
  const pill = $("studio-sim-status-pill");
  if (!pill) return;
  if (online === true) {
    const ms = latencyMs != null ? ` · ${Math.round(latencyMs)}ms` : "";
    pill.textContent = label || `在线${ms}`;
    pill.className = "tag tag-emerald mono";
  } else if (online === false) {
    pill.textContent = label || "离线";
    pill.className = "tag tag-rose mono";
  } else {
    pill.textContent = label || "未探测";
    pill.className = "tag mono";
  }
}

export async function loadSimulatorBridgeConfig(silent = false) {
  try {
    const data = await api("/api/admin/studio/simulator/config");
    const cfg = data.config || data || {};
    state.studioSimConfig = cfg;
    $("studio-sim-host").value = String(cfg.simulator_host || cfg.host || "");
    $("studio-sim-https").checked = Boolean(cfg.use_https);
    $("studio-sim-export-dir").value = String(cfg.export_dir || "");
    $("studio-sim-notes").value = String(cfg.notes || "");
  } catch (e) {
    if (!silent) toast(`加载模拟器联动配置失败: ${e.message}`, "err");
  }
}

export async function saveSimulatorBridgeConfig() {
  const body = {
    simulator_host: $("studio-sim-host").value.trim(),
    use_https: $("studio-sim-https").checked,
    export_dir: $("studio-sim-export-dir").value.trim(),
    notes: $("studio-sim-notes").value.trim(),
  };
  try {
    const res = await api("/api/admin/studio/simulator/config", { method: "POST", body });
    state.studioSimConfig = res.config || body;
    toast("已保存外部模拟器联动配置", "ok");
    studioShowSimResult(`已保存配置: ${body.simulator_host || "(未填主机)"} | 目录: ${body.export_dir || "(默认)"}`);
  } catch (e) {
    toast(`保存联动配置失败: ${e.message}`, "err");
    studioShowSimResult(`保存失败: ${e.message}`, true);
  }
}

export async function probeSimulatorBridge() {
  try {
    const body = {
      simulator_host: $("studio-sim-host").value.trim(),
      use_https: $("studio-sim-https").checked,
    };
    const res = await api("/api/admin/studio/simulator/probe", { method: "POST", body });
    const online = Boolean(res.online ?? res.reachable ?? res.ok);
    const latency = res.latency_ms ?? res.latencyMs ?? res.ms ?? null;
    studioSetSimStatusPill(online, latency);
    const detail = res.message || res.detail || res.error || (online ? "连接正常" : "目标不可达");
    studioShowSimResult(`探测结果: ${online ? "在线" : "离线"}${latency != null ? ` (${Math.round(latency)}ms)` : ""} — ${detail}`, !online);
    toast(online ? `模拟器在线${latency != null ? ` (${Math.round(latency)}ms)` : ""}` : `模拟器离线: ${detail}`, online ? "ok" : "err");
  } catch (e) {
    studioSetSimStatusPill(false, null, "离线");
    studioShowSimResult(`探测失败: ${e.message}`, true);
    toast(`探测连接失败: ${e.message}`, "err");
  }
}

export function openExternalSimulator() {
  let raw = ($("studio-sim-host").value || "").trim();
  const sep = ":" + "/" + "/";
  const sepIdx = raw.indexOf(sep);
  if (sepIdx >= 0) raw = raw.slice(sepIdx + sep.length);
  const cleanHost = raw.replace(/^\/+|\/+$/g, "");
  if (!cleanHost) {
    toast("请先填写 simulator_host（例如 127.0.0.1:3000）", "err");
    return;
  }
  if (cleanHost.includes("@") || /\s/.test(cleanHost)) {
    toast("simulator_host 格式非法（禁止包含 @ 或空白字符）", "err");
    return;
  }
  const useHttps = $("studio-sim-https").checked;
  const scheme = useHttps ? "https:" : "http:";
  let parsedUrl;
  try {
    parsedUrl = new URL(scheme + "//" + cleanHost);
    if (!parsedUrl.hostname || parsedUrl.username || parsedUrl.password) {
      throw new Error("Invalid host");
    }
  } catch (e) {
    toast(`无效的模拟器地址: ${cleanHost}`, "err");
    return;
  }
  window.open(parsedUrl.href, "_blank", "noopener,noreferrer");
}

export async function studioFetchArksimV2(lv) {
  const isPersistedClean = Boolean(
    lv &&
    lv.id &&
    !state.studioDirty.level &&
    state.studioLevelOriginalId &&
    String(lv.id).trim() === state.studioLevelOriginalId
  );
  if (isPersistedClean) {
    try {
      return await api(`/api/admin/studio/levels/${encodeURIComponent(lv.id)}/export/arksim-v2`);
    } catch (e) {
      // Unsaved draft fallback: build clean-room v2 JSON locally
    }
  }
  return studioBuildArksimV2(lv);
}

export async function exportArksimV2Json() {
  const out = await studioFetchArksimV2(state.studioLevel);
  studioDownloadJson(out, `${out.id || "custom_level"}.arksim-v2.json`);
}

export async function copyArksimV2Json() {
  const out = await studioFetchArksimV2(state.studioLevel);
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
    studioShowSimResult(`已复制 ${out.id} 的 arksim-v2 JSON（${text.length} 字符）`);
  } catch (e) {
    toast(`复制失败: ${e.message}`, "err");
  }
}

export async function writeLevelToSimulatorDir() {
  const lv = state.studioLevel;
  if (!lv || !lv.id) {
    toast("请先保存并选择一个关卡", "err");
    return;
  }
  try {
    const res = await api(`/api/admin/studio/levels/${encodeURIComponent(lv.id)}/export-to-simulator`, {
      method: "POST",
      body: { export_dir: $("studio-sim-export-dir").value.trim() || undefined },
    });
    const outPath = res.written_path || res.path || res.output_path || res.file || "";
    studioShowSimResult(`已写入本地导出目录${outPath ? `: ${outPath}` : ""}`);
    toast("已写入模拟器本地导出目录", "ok");
  } catch (e) {
    studioShowSimResult(`写入本地导出目录失败: ${e.message}`, true);
    toast(`写入失败: ${e.message}`, "err");
  }
}

export function importArksimV2File(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    let parsed;
    try {
      parsed = JSON.parse(String(reader.result || "{}"));
    } catch (e) {
      toast(`arksim-v2 JSON 解析失败: ${e.message}`, "err");
      return;
    }
    const slug = studioSlugFromFilename(file.name, "arksim_imp");
    try {
      const res = await api("/api/admin/studio/levels/import/arksim-v2", {
        method: "POST",
        body: { level_id: slug, name: file.name.replace(/\.json$/i, ""), data: parsed, save: false },
      });
      const lvObj = res.level || res;
      studioStopLevelSim();
      state.studioLevelSim.t = 0;
      studioInvalidateSimCache();
      state.studioLevel = studioCloneLevel(lvObj);
      state.studioLevel.builtin = false;
      state.studioLevelOriginalId = "";
      state.studioDirty.level = true;
      state.studioSelectedRouteIdx = 0;
      studioRenderLevelEditor();
      studioShowSimResult(`已解析 arksim-v2 关卡到编辑器草稿 (${state.studioLevel.id})，尚未写入磁盘`);
      toast(`已解析 arksim-v2 关卡到编辑器草稿 (${state.studioLevel.id})，请检查 ID 后点击「保存关卡」`, "ok");
    } catch (e) {
      studioShowSimResult(`导入 arksim-v2 失败: ${e.message}`, true);
      toast(`导入 arksim-v2 失败: ${e.message}`, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}
