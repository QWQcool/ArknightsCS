/* ArknightsCS Web GM — Studio Core: Map Packs, Rules, Tech Tree, Reports & Summary (Layer 2) */
import {
  state,
  $,
  esc,
  toast,
  api,
  qp,
  fmtTime,
  safeNum,
  fmtNum,
} from "./core.js";
import { loadRlv2State } from "./rlv2.js";

// -------------------------------------------------------------------------
// Tab 10: Roguelike Studio, Rules, Tech Tree & Battle DPS Reports
// -------------------------------------------------------------------------
export function currentPlayer() {
  return state.playerId || "";
}

export const STUDIO_GRID_COLS = 8;
export const STUDIO_GRID_ROWS = 5;
export const STUDIO_PAD_X = 72;
export const STUDIO_STEP_X = 105;
export const STUDIO_PAD_Y = 56;
export const STUDIO_STEP_Y = 74;
export const STUDIO_NODE_R = 21;

export const STUDIO_NODE_TYPES = {
  BATTLE: { short: "战斗", label: "BATTLE 战斗", color: "#f5c518", fill: "#241d0a", stroke: "#f5c518" },
  ELITE: { short: "紧急", label: "ELITE 紧急", color: "#e53945", fill: "#2c0d11", stroke: "#e53945", isElite: true },
  BOSS: { short: "首领", label: "BOSS 首领", color: "#ffd24c", fill: "#380a0f", stroke: "#e53945", isBoss: true },
  SHOP: { short: "商店", label: "SHOP 商店", color: "#18b8e8", fill: "#0a212b", stroke: "#22d3ee" },
  REST: { short: "休整", label: "REST 休整", color: "#18c984", fill: "#0a241b", stroke: "#18c984" },
  ENCOUNTER: { short: "事件", label: "ENCOUNTER 事件", color: "#a78bfa", fill: "#1c1630", stroke: "#a78bfa" },
  TREASURE: { short: "宝藏", label: "TREASURE 宝藏", color: "#ffd24c", fill: "#2b220a", stroke: "#ffd24c" },
  WISH: { short: "祈愿", label: "WISH 祈愿", color: "#f472b6", fill: "#2b1121", stroke: "#f472b6" },
  SACRIFICE: { short: "献祭", label: "SACRIFICE 献祭", color: "#fb7185", fill: "#2e1017", stroke: "#fb7185" },
  BATTLE_SHOP: { short: "战商", label: "BATTLE_SHOP 战商", color: "#2dd4bf", fill: "#0b2523", stroke: "#2dd4bf" },
  PORTAL: { short: "传送", label: "PORTAL 传送", color: "#60a5fa", fill: "#121e33", stroke: "#60a5fa" },
};

export const STUDIO_TECH_BRANCHES = [
  { key: "economy", label: "经济", tagClass: "tag-amber", aliases: ["economy", "econ", "gold", "经济"] },
  { key: "recruit", label: "招募", tagClass: "tag", aliases: ["recruit", "recruitment", "squad", "招募"] },
  { key: "combat", label: "战力", tagClass: "tag-rose", aliases: ["combat", "power", "battle", "战力"] },
  { key: "explore", label: "探索", tagClass: "tag-emerald", aliases: ["explore", "exploration", "map", "探索"] },
];

export function studioNodeIdFor(x, y) {
  return x === 0 ? String(y) : `${x}0${y}`;
}

export function studioGridToPx(x, y) {
  return {
    cx: STUDIO_PAD_X + x * STUDIO_STEP_X,
    cy: STUDIO_PAD_Y + y * STUDIO_STEP_Y,
  };
}

export function studioPxToGrid(px, py) {
  const x = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round((px - STUDIO_PAD_X) / STUDIO_STEP_X)));
  const y = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round((py - STUDIO_PAD_Y) / STUDIO_STEP_Y)));
  return { x, y };
}

export function studioStageTail(stageId) {
  if (!stageId) return "";
  const parts = String(stageId).split("_");
  if (parts.length >= 2) {
    const tail = parts.slice(-2).join("_");
    return tail.length <= 10 ? tail : tail.slice(-10);
  }
  const s = String(stageId);
  return s.length <= 10 ? s : s.slice(-10);
}

export const STUDIO_NODE_TYPE_INT_TO_NAME = {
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

export function studioNormalizeNodeType(rawType) {
  if (typeof rawType === "number" && Number.isFinite(rawType)) {
    return STUDIO_NODE_TYPE_INT_TO_NAME[rawType] || "BATTLE";
  }
  const str = String(rawType ?? "BATTLE").trim().toUpperCase();
  if (STUDIO_NODE_TYPES[str]) return str;
  if (/^\d+$/.test(str)) {
    const num = Number(str);
    if (STUDIO_NODE_TYPE_INT_TO_NAME[num]) return STUDIO_NODE_TYPE_INT_TO_NAME[num];
  }
  return "BATTLE";
}

export function studioNodeMeta(type) {
  const key = studioNormalizeNodeType(type);
  return STUDIO_NODE_TYPES[key] || STUDIO_NODE_TYPES.BATTLE;
}

export function studioClonePack(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const bonus = src.start_bonus && typeof src.start_bonus === "object" ? src.start_bonus : {};
  const bonusRelics = Array.isArray(bonus.relics)
    ? bonus.relics.map((r) => String(r).trim()).filter(Boolean)
    : [];
  const rawZones = Array.isArray(src.zones) ? src.zones : [];
  const zones = rawZones.length
    ? rawZones.map((z, idx) => {
        const zNodes = Array.isArray(z.nodes) ? z.nodes : [];
        const coordToId = new Map();
        const stagedNodes = zNodes.map((n) => {
          const nx = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round(safeNum(n.x ?? n.pos?.x, 0))));
          const ny = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round(safeNum(n.y ?? n.pos?.y, 2))));
          const nid = n.id != null && String(n.id) !== "" ? String(n.id) : studioNodeIdFor(nx, ny);
          coordToId.set(`${nx},${ny}`, nid);
          return { raw: n, nx, ny, nid };
        });
        return {
          zone_index: Math.max(1, Math.round(safeNum(z.zone_index ?? z.zone ?? z.index, idx + 1))),
          name: z.name || "",
          nodes: stagedNodes.map(({ raw: n, nx, ny, nid }) => {
            const nextRaw = Array.isArray(n.next) ? n.next : Array.isArray(n.edges) ? n.edges : [];
            const nextIds = nextRaw
              .map((e) => {
                if (e && typeof e === "object") {
                  if (e.id != null && String(e.id) !== "") return String(e.id);
                  if (e.x != null && e.y != null) {
                    const ex = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round(safeNum(e.x, 0))));
                    const ey = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round(safeNum(e.y, 0))));
                    return coordToId.get(`${ex},${ey}`) || studioNodeIdFor(ex, ey);
                  }
                  return "";
                }
                return String(e ?? "").trim();
              })
              .filter(Boolean);
            return {
              id: nid,
              x: nx,
              y: ny,
              type: studioNormalizeNodeType(n.type),
              zone_end: Boolean(n.zone_end ?? n.zoneEnd),
              stage: n.stage ?? n.stage_id ?? n.stageId ?? "",
              next: [...new Set(nextIds)],
            };
          }),
        };
      })
    : [{ zone_index: 1, name: "", nodes: [] }];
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

export function studioCreateStarterPack() {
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
        name: "",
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

export function studioCurrentZone() {
  if (!state.studioPack || !Array.isArray(state.studioPack.zones) || !state.studioPack.zones.length) {
    return null;
  }
  const idx = Math.max(0, Math.min(state.studioPack.zones.length - 1, state.studioZoneIdx));
  state.studioZoneIdx = idx;
  return state.studioPack.zones[idx];
}

export function studioUpdatePackDeleteBtn() {
  const delBtn = $("btn-studio-delete-pack");
  const p = state.studioPack;
  if (!delBtn || !p) return;
  const origId = state.studioPackOriginalId || "";
  const curId = String(p.id || "").trim();
  const canDelete = Boolean(origId && !p.builtin && curId === origId);
  delBtn.disabled = !canDelete;
  if (p.builtin) {
    delBtn.title = "内置包不可删除，可修改 ID 后另存为自制包";
  } else if (!origId) {
    delBtn.title = "未保存的草稿不可删除";
  } else if (curId !== origId) {
    delBtn.title = `ID 已修改（原持久化对象为 ${origId}），恢复原 ID 后方可删除`;
  } else {
    delBtn.title = `删除当前自制包 (${origId})`;
  }
}

export function studioSyncPackInputsFromState() {
  const p = state.studioPack;
  if (!p) return;
  $("studio-pack-id").value = p.id || "";
  $("studio-pack-name").value = p.name || "";
  $("studio-pack-theme").value = p.theme || "rogue_5";
  $("studio-pack-desc").value = p.description || "";
  $("studio-bonus-gold").value = p.start_bonus.gold;
  $("studio-bonus-hope").value = p.start_bonus.hope;
  $("studio-bonus-hp").value = p.start_bonus.hp;
  $("studio-bonus-shield").value = p.start_bonus.shield;

  const modeTag = $("studio-pack-mode-tag");
  modeTag.textContent = p.builtin ? "内置包 (只读模板)" : "自制包 (可编辑)";
  modeTag.className = p.builtin ? "tag tag-amber" : "tag tag-emerald";

  studioUpdatePackDeleteBtn();

  const totalNodes = p.zones.reduce((acc, z) => acc + (z.nodes ? z.nodes.length : 0), 0);
  $("studio-pack-stats-tag").textContent = `${p.zones.length} 层 · ${totalNodes} 节点`;
}

export function studioReadPackInputsToState(markDirty = true) {
  if (!state.studioPack) return;
  state.studioPack.id = $("studio-pack-id").value.trim();
  state.studioPack.name = $("studio-pack-name").value.trim() || "未命名地图包";
  state.studioPack.theme = $("studio-pack-theme").value || "rogue_5";
  state.studioPack.description = $("studio-pack-desc").value.trim();
  const prevBonus = state.studioPack.start_bonus && typeof state.studioPack.start_bonus === "object"
    ? state.studioPack.start_bonus
    : {};
  state.studioPack.start_bonus = {
    ...prevBonus,
    gold: Math.max(0, Math.round(safeNum($("studio-bonus-gold").value, 0))),
    hope: Math.max(0, Math.round(safeNum($("studio-bonus-hope").value, 0))),
    hp: Math.max(0, Math.round(safeNum($("studio-bonus-hp").value, 0))),
    shield: Math.max(0, Math.round(safeNum($("studio-bonus-shield").value, 0))),
    relics: Array.isArray(prevBonus.relics) ? prevBonus.relics.slice() : [],
  };
  if (markDirty) state.studioDirty.pack = true;
  studioUpdatePackDeleteBtn();
}

export function studioRenderLegend() {
  const el = $("studio-node-legend");
  if (!el) return;
  el.innerHTML = Object.entries(STUDIO_NODE_TYPES)
    .map(
      ([k, m]) =>
        `<span class="studio-legend-item"><span class="studio-legend-dot" style="background:${m.color};${m.isBoss ? `box-shadow:0 0 0 1.5px ${m.stroke};` : ""}"></span>${esc(m.short)}(${esc(k)})</span>`
    )
    .join("");
}

export function studioRenderPackSelects() {
  const sel = $("studio-pack-select");
  const ruleSel = $("studio-rule-active-pack");
  const curPackId = state.studioPackOriginalId || (state.studioPack ? state.studioPack.id : "");
  const curRulePack = state.studioRules ? String(state.studioRules.active_pack_id || "") : (ruleSel ? ruleSel.value : "");

  if (sel) {
    if (!state.studioPacks.length) {
      sel.innerHTML = '<option value="">(暂无地图包)</option>';
    } else {
      sel.innerHTML = state.studioPacks
        .map((p) => {
          const isBuiltin = Boolean(p.builtin ?? p.is_builtin);
          const tag = isBuiltin ? "[内置]" : "[自制]";
          const id = String(p.id || "");
          const label = `${tag} ${p.name || id} (${p.theme || "--"})`;
          return `<option value="${esc(id)}" ${id === curPackId ? "selected" : ""}>${esc(label)}</option>`;
        })
        .join("");
    }
  }

  if (ruleSel) {
    const opts = ['<option value="">(无 - 使用原版地图)</option>'];
    let foundRulePack = !curRulePack;
    state.studioPacks.forEach((p) => {
      const isBuiltin = Boolean(p.builtin ?? p.is_builtin);
      const id = String(p.id || "");
      if (id === curRulePack) foundRulePack = true;
      opts.push(
        `<option value="${esc(id)}" ${id === curRulePack ? "selected" : ""}>${esc(
          `${isBuiltin ? "[内置]" : "[自制]"} ${p.name || id} (${id})`
        )}</option>`
      );
    });
    if (!foundRulePack && curRulePack) {
      opts.push(`<option value="${esc(curRulePack)}" selected>${esc(curRulePack)}</option>`);
    }
    ruleSel.innerHTML = opts.join("");
  }
}

export function studioRenderZoneTabs() {
  const bar = $("studio-zone-tabs");
  if (!bar || !state.studioPack) return;
  bar.innerHTML = state.studioPack.zones
    .map((z, idx) => {
      const active = idx === state.studioZoneIdx ? "active" : "";
      const cnt = z.nodes ? z.nodes.length : 0;
      const zNum = z.zone_index ?? idx + 1;
      return `<button type="button" class="studio-zone-tab ${active}" data-zone-idx="${idx}">Zone ${esc(zNum)} (${cnt})</button>`;
    })
    .join("");
  bar.querySelectorAll("[data-zone-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.studioZoneIdx = Number(btn.dataset.zoneIdx) || 0;
      state.studioSelectedNodeId = "";
      state.studioLinkSourceId = "";
      studioRenderEditor();
    });
  });
}

export function studioNodeEdgeRadii(nodeType) {
  const m = studioNodeMeta(nodeType);
  if (m.isBoss) return { srcR: 29, dstR: 33 };
  if (m.isElite) return { srcR: 25, dstR: 29 };
  return { srcR: 23, dstR: 27 };
}

export function studioEdgeCoords(srcNode, dstNode) {
  const a = studioGridToPx(srcNode.x, srcNode.y);
  const b = studioGridToPx(dstNode.x, dstNode.y);
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const dist = Math.hypot(dx, dy) || 1;
  const { srcR } = studioNodeEdgeRadii(srcNode.type);
  const { dstR } = studioNodeEdgeRadii(dstNode.type);
  return {
    x1: a.cx + (dx / dist) * srcR,
    y1: a.cy + (dy / dist) * srcR,
    x2: b.cx - (dx / dist) * dstR,
    y2: b.cy - (dy / dist) * dstR,
  };
}

export function studioRenderSvg() {
  const svg = $("studio-map-svg");
  if (!svg) return;
  svg.classList.toggle("link-mode", Boolean(state.studioLinkMode));
  const zone = studioCurrentZone();
  const nodes = zone && Array.isArray(zone.nodes) ? zone.nodes : [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  const STD_OCT = "-10,-21 10,-21 21,-10 21,10 10,21 -10,21 -21,10 -21,-10";
  const STD_OCT_INNER = "-8.2,-17.2 8.2,-17.2 17.2,-8.2 17.2,8.2 8.2,17.2 -8.2,17.2 -17.2,8.2 -17.2,-8.2";
  const ELITE_DIAMOND = "0,-24 24,0 0,24 -24,0";
  const ELITE_DIAMOND_INNER = "0,-18 18,0 0,18 -18,0";
  const BOSS_OUTER_OCT = "-12,-27 12,-27 27,-12 27,12 12,27 -12,27 -27,12 -27,-12";
  const BOSS_BODY_OCT = "-10.5,-22 10.5,-22 22,-10.5 22,10.5 10.5,22 -10.5,22 -22,10.5 -22,-10.5";
  const BOSS_INNER_OCT = "-8.4,-17.5 8.4,-17.5 17.5,-8.4 17.5,8.4 8.4,17.5 -8.4,17.5 -17.5,8.4 -17.5,-8.4";
  const LINK_OCT_STD = "-13,-28 13,-28 28,-13 28,13 13,28 -13,28 -28,13 -28,-13";
  const LINK_OCT_BOSS = "-15,-32 15,-32 32,-15 32,15 15,32 -15,32 -32,15 -32,-15";

  const parts = [];
  parts.push(
    "<defs>" +
      '<marker id="studio-arrow" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse">' +
      '<path d="M 0 1 L 10 5 L 0 9 L 2.5 5 z" fill="#22d3ee" />' +
      "</marker>" +
      '<marker id="studio-arrow-sel" viewBox="0 0 10 10" refX="7.5" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto-start-reverse">' +
      '<path d="M 0 1 L 10 5 L 0 9 L 2.5 5 z" fill="#ffe14d" />' +
      "</marker>" +
      "</defs>"
  );

  // IS Tactical Grid Backdrop & Corner Registration Frame
  parts.push('<g class="studio-grid-layer">');
  parts.push('<rect x="8" y="8" width="864" height="404" fill="#08090c" stroke="#222730" stroke-width="1" />');
  parts.push(
    '<path d="M 8 20 V 8 H 20 M 860 8 H 872 V 20 M 8 400 V 412 H 20 M 860 412 H 872 V 400" ' +
      'fill="none" stroke="#4a5464" stroke-width="1.5" stroke-linecap="square" />'
  );
  for (let x = 0; x < STUDIO_GRID_COLS; x++) {
    const px = STUDIO_PAD_X + x * STUDIO_STEP_X;
    parts.push(`<line x1="${px}" y1="28" x2="${px}" y2="392" stroke="#1a1e25" stroke-width="1" stroke-dasharray="2,6" />`);
    parts.push(
      `<text x="${px}" y="21" text-anchor="middle" fill="#6f7887" font-size="10" font-family="Consolas, monospace">X${x}</text>`
    );
    parts.push(
      `<text x="${px}" y="407" text-anchor="middle" fill="#5f6876" font-size="10" font-family="Consolas, monospace">X${x}</text>`
    );
  }
  for (let y = 0; y < STUDIO_GRID_ROWS; y++) {
    const py = STUDIO_PAD_Y + y * STUDIO_STEP_Y;
    parts.push(`<line x1="36" y1="${py}" x2="848" y2="${py}" stroke="#1a1e25" stroke-width="1" stroke-dasharray="2,6" />`);
    parts.push(
      `<text x="22" y="${py + 3.5}" text-anchor="middle" fill="#6f7887" font-size="10" font-family="Consolas, monospace">Y${y}</text>`
    );
    parts.push(`<line x1="854" y1="${py}" x2="862" y2="${py}" stroke="#2e3542" stroke-width="1" />`);
  }
  for (let x = 0; x < STUDIO_GRID_COLS; x++) {
    for (let y = 0; y < STUDIO_GRID_ROWS; y++) {
      const { cx, cy } = studioGridToPx(x, y);
      parts.push(`<path d="M ${cx - 3} ${cy} H ${cx + 3} M ${cx} ${cy - 3} V ${cy + 3}" stroke="#2e3542" stroke-width="1" />`);
    }
  }
  parts.push("</g>");

  // Directed edges (render unselected first, highlighted on top)
  parts.push('<g id="studio-edges-layer">');
  const edgesDim = [];
  const edgesHi = [];
  nodes.forEach((src) => {
    (src.next || []).forEach((tid) => {
      const dst = nodeMap.get(String(tid));
      if (!dst) return;
      const c = studioEdgeCoords(src, dst);
      const hi = src.id === state.studioSelectedNodeId || dst.id === state.studioSelectedNodeId;
      const stroke = hi ? "#ffe14d" : "#22d3ee";
      const opacity = hi ? "0.98" : "0.68";
      const marker = hi ? "url(#studio-arrow-sel)" : "url(#studio-arrow)";
      const lineSvg = `<line class="studio-edge-line" data-src="${esc(src.id)}" data-dst="${esc(dst.id)}" x1="${c.x1.toFixed(1)}" y1="${c.y1.toFixed(1)}" x2="${c.x2.toFixed(1)}" y2="${c.y2.toFixed(1)}" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${hi ? 2.5 : 1.8}" marker-end="${marker}" />`;
      if (hi) edgesHi.push(lineSvg);
      else edgesDim.push(lineSvg);
    });
  });
  parts.push(...edgesDim, ...edgesHi);
  parts.push("</g>");

  // Nodes
  parts.push('<g id="studio-nodes-layer">');
  nodes.forEach((n) => {
    const m = studioNodeMeta(n.type);
    const { cx, cy } = studioGridToPx(n.x, n.y);
    const isSelected = n.id === state.studioSelectedNodeId;
    const isLinkSrc = state.studioLinkMode && n.id === state.studioLinkSourceId;
    const tail = studioStageTail(n.stage);
    const label = tail || n.id;

    let inner = "";
    if (isLinkSrc) {
      inner += `<polygon points="${m.isBoss ? LINK_OCT_BOSS : LINK_OCT_STD}" fill="none" stroke="#ffe14d" stroke-width="2" stroke-dasharray="5,3" />`;
    } else if (isSelected) {
      const s = m.isBoss ? 30 : 26;
      const arm = 8;
      inner +=
        `<path d="M ${-s} ${-s + arm} V ${-s} H ${-s + arm} ` +
        `M ${s - arm} ${-s} H ${s} V ${-s + arm} ` +
        `M ${s} ${s - arm} V ${s} H ${s - arm} ` +
        `M ${-s + arm} ${s} H ${-s} V ${s - arm}" ` +
        'fill="none" stroke="#22d3ee" stroke-width="2" stroke-linecap="square" />';
    }

    if (m.isBoss) {
      inner += `<polygon points="${BOSS_OUTER_OCT}" fill="none" stroke="#ffd24c" stroke-width="2" stroke-dasharray="8,4" />`;
      inner += `<polygon class="studio-node-body" points="${BOSS_BODY_OCT}" fill="${m.fill}" stroke="${m.stroke}" stroke-width="2.4" />`;
      inner += `<polygon points="${BOSS_INNER_OCT}" fill="none" stroke="#ffd24c" stroke-opacity="0.35" stroke-width="0.9" pointer-events="none" />`;
    } else if (m.isElite) {
      inner += `<polygon class="studio-node-body" points="${ELITE_DIAMOND}" fill="${m.fill}" stroke="${m.stroke}" stroke-width="2.2" />`;
      inner += `<polygon points="${ELITE_DIAMOND_INNER}" fill="none" stroke="${m.stroke}" stroke-opacity="0.38" stroke-width="0.9" pointer-events="none" />`;
    } else {
      inner += `<polygon class="studio-node-body" points="${STD_OCT}" fill="${m.fill}" stroke="${m.stroke}" stroke-width="2" />`;
      inner += `<polygon points="${STD_OCT_INNER}" fill="none" stroke="${m.stroke}" stroke-opacity="0.32" stroke-width="0.9" pointer-events="none" />`;
    }

    inner += `<text x="0" y="4" text-anchor="middle" fill="#f1f3f5" font-size="11" font-weight="700" pointer-events="none">${esc(m.short)}</text>`;

    // Crisp stage/ID label plate positioned cleanly below selection reticle
    const plateY = m.isBoss ? 33 : 29;
    const plateW = Math.max(36, Math.min(68, label.length * 6 + 12));
    const plateStroke = isSelected ? "#22d3ee" : m.isBoss ? "#f5c518" : "#2a303b";
    const plateStrokeOp = isSelected ? "0.78" : m.isBoss ? "0.48" : "0.95";
    inner += `<rect x="${(-plateW / 2).toFixed(1)}" y="${plateY}" width="${plateW}" height="13" rx="1" fill="#08090c" fill-opacity="0.92" stroke="${plateStroke}" stroke-opacity="${plateStrokeOp}" stroke-width="0.85" />`;
    inner += `<text x="0" y="${plateY + 9.5}" text-anchor="middle" fill="${isSelected ? "#f1f3f5" : "#d5dce5"}" font-size="9" font-family="Consolas, monospace">${esc(label)}</text>`;

    if (n.zone_end) {
      const bx = m.isBoss ? 19 : 17;
      const by = m.isBoss ? -19 : -17;
      const br = m.isBoss ? 9 : 8.5;
      inner += `<g transform="translate(${bx},${by})" pointer-events="none">`;
      inner += `<polygon points="0,${-br} ${br},0 0,${br} ${-br},0" fill="#2b1e06" stroke="#ffd24c" stroke-width="1.4" />`;
      inner += `<text x="0" y="3.2" text-anchor="middle" fill="#ffe14d" font-size="9.5" font-weight="700">★</text>`;
      inner += "</g>";
    }
    parts.push(
      `<g class="studio-node-group" data-node-id="${esc(n.id)}" transform="translate(${cx},${cy})">${inner}</g>`
    );
  });
  parts.push("</g>");

  if (!nodes.length) {
    parts.push(
      '<text x="440" y="210" text-anchor="middle" fill="#6f7887" font-size="14">当前层暂无节点，点击上方「+ 添加节点」开始设计路线</text>'
    );
  }

  svg.innerHTML = parts.join("");

  // Wire node interactions
  svg.querySelectorAll(".studio-node-group").forEach((g) => {
    g.addEventListener("pointerdown", (ev) => studioOnNodePointerDown(ev, g.dataset.nodeId));
  });
}

export function studioClientToSvgPoint(ev) {
  const svg = $("studio-map-svg");
  const rect = svg.getBoundingClientRect();
  const scaleX = 880 / (rect.width || 880);
  const scaleY = 420 / (rect.height || 420);
  return {
    x: (ev.clientX - rect.left) * scaleX,
    y: (ev.clientY - rect.top) * scaleY,
  };
}

export function studioOnNodePointerDown(ev, nodeId) {
  if (ev.button !== 0) return;
  ev.stopPropagation();
  const zone = studioCurrentZone();
  if (!zone) return;
  const node = zone.nodes.find((n) => n.id === nodeId);
  if (!node) return;

  if (state.studioLinkMode) {
    studioHandleLinkClick(nodeId);
    return;
  }

  state.studioSelectedNodeId = nodeId;
  const pt = studioClientToSvgPoint(ev);
  const origPx = studioGridToPx(node.x, node.y);
  state.studioDrag = {
    nodeId,
    startPt: pt,
    offsetX: origPx.cx - pt.x,
    offsetY: origPx.cy - pt.y,
    moved: false,
    pointerId: ev.pointerId,
  };
  const svg = $("studio-map-svg");
  try {
    svg.setPointerCapture(ev.pointerId);
  } catch (_) {
    // ignore if capture unavailable
  }
  const g = ev.currentTarget;
  if (g) g.classList.add("dragging");
}

export function studioOnSvgPointerMove(ev) {
  const drag = state.studioDrag;
  if (!drag) return;
  const pt = studioClientToSvgPoint(ev);
  const movedDist = Math.hypot(pt.x - drag.startPt.x, pt.y - drag.startPt.y);
  if (movedDist > 4) drag.moved = true;
  if (!drag.moved) return;

  const svg = $("studio-map-svg");
  const g = svg.querySelector(`.studio-node-group[data-node-id="${CSS.escape(drag.nodeId)}"]`);
  const nx = Math.max(36, Math.min(844, pt.x + drag.offsetX));
  const ny = Math.max(36, Math.min(384, pt.y + drag.offsetY));
  if (g) g.setAttribute("transform", `translate(${nx.toFixed(1)},${ny.toFixed(1)})`);

  const zone = studioCurrentZone();
  if (!zone) return;
  const nodeMap = new Map(zone.nodes.map((n) => [n.id, n]));
  svg.querySelectorAll(".studio-edge-line").forEach((line) => {
    const sId = line.dataset.src;
    const dId = line.dataset.dst;
    if (sId !== drag.nodeId && dId !== drag.nodeId) return;
    const sn = nodeMap.get(sId);
    const dn = nodeMap.get(dId);
    if (!sn || !dn) return;
    const a = sId === drag.nodeId ? { cx: nx, cy: ny } : studioGridToPx(sn.x, sn.y);
    const b = dId === drag.nodeId ? { cx: nx, cy: ny } : studioGridToPx(dn.x, dn.y);
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const { srcR } = studioNodeEdgeRadii(sn.type);
    const { dstR } = studioNodeEdgeRadii(dn.type);
    line.setAttribute("x1", (a.cx + (dx / dist) * srcR).toFixed(1));
    line.setAttribute("y1", (a.cy + (dy / dist) * srcR).toFixed(1));
    line.setAttribute("x2", (b.cx - (dx / dist) * dstR).toFixed(1));
    line.setAttribute("y2", (b.cy - (dy / dist) * dstR).toFixed(1));
  });
}

export function studioOnSvgPointerUp(ev) {
  const drag = state.studioDrag;
  if (!drag) return;
  state.studioDrag = null;
  const svg = $("studio-map-svg");
  try {
    svg.releasePointerCapture(drag.pointerId);
  } catch (_) {
    // ignore
  }

  const zone = studioCurrentZone();
  if (!zone) {
    studioRenderEditor();
    return;
  }
  const node = zone.nodes.find((n) => n.id === drag.nodeId);
  if (!node) {
    studioRenderEditor();
    return;
  }

  if (drag.moved) {
    const pt = studioClientToSvgPoint(ev);
    const target = studioPxToGrid(pt.x + drag.offsetX, pt.y + drag.offsetY);
    if (target.x !== node.x || target.y !== node.y) {
      const occupied = zone.nodes.some((o) => o !== node && o.x === target.x && o.y === target.y);
      if (occupied) {
        toast(`网格 (${target.x}, ${target.y}) 已被其他节点占用`, "err");
      } else {
        const oldId = node.id;
        const newId = studioNodeIdFor(target.x, target.y);
        node.x = target.x;
        node.y = target.y;
        node.id = newId;
        // Keep incoming & outgoing edges consistent
        zone.nodes.forEach((other) => {
          if (Array.isArray(other.next) && other.next.includes(oldId)) {
            other.next = [...new Set(other.next.map((eid) => (eid === oldId ? newId : eid)))];
          }
        });
        if (Array.isArray(node.next)) {
          node.next = node.next.filter((eid) => eid !== newId);
        }
        state.studioSelectedNodeId = newId;
        if (state.studioLinkSourceId === oldId) state.studioLinkSourceId = newId;
        state.studioDirty.pack = true;
        toast(`节点已移动至 (${target.x}, ${target.y}) [ID: ${newId}]`, "ok");
      }
    }
  }
  studioRenderEditor();
}

export function studioHandleLinkClick(nodeId) {
  const zone = studioCurrentZone();
  if (!zone) return;
  if (!state.studioLinkSourceId) {
    state.studioLinkSourceId = nodeId;
    state.studioSelectedNodeId = nodeId;
    $("studio-canvas-hint").textContent = `已选起点 ${nodeId}，点击目标节点切换有向边`;
    studioRenderEditor();
    return;
  }
  if (state.studioLinkSourceId === nodeId) {
    state.studioLinkSourceId = "";
    $("studio-canvas-hint").textContent = "连线模式：点击源节点再点击目标节点";
    studioRenderEditor();
    return;
  }
  const src = zone.nodes.find((n) => n.id === state.studioLinkSourceId);
  if (!src) {
    state.studioLinkSourceId = "";
    studioRenderEditor();
    return;
  }
  src.next = Array.isArray(src.next) ? src.next : [];
  const idx = src.next.indexOf(nodeId);
  if (idx >= 0) {
    src.next.splice(idx, 1);
    toast(`已移除连线 ${src.id} → ${nodeId}`, "ok");
  } else {
    src.next.push(nodeId);
    toast(`已添加连线 ${src.id} → ${nodeId}`, "ok");
  }
  state.studioDirty.pack = true;
  state.studioSelectedNodeId = src.id;
  state.studioLinkSourceId = "";
  $("studio-canvas-hint").textContent = "连线模式：点击源节点再点击目标节点";
  studioRenderEditor();
}

export function studioRenderInspector() {
  const empty = $("studio-inspector-empty");
  const body = $("studio-inspector-body");
  const badge = $("studio-node-id-badge");
  const zone = studioCurrentZone();
  const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;

  if (!node) {
    empty.classList.remove("hidden");
    body.classList.add("hidden");
    badge.textContent = "未选中";
    return;
  }
  empty.classList.add("hidden");
  body.classList.remove("hidden");
  badge.textContent = node.id;
  $("studio-ins-id").textContent = node.id;
  $("studio-ins-coord").textContent = `(${node.x}, ${node.y})`;
  $("studio-ins-type").value = node.type || "BATTLE";
  $("studio-ins-zone-end").checked = Boolean(node.zone_end);
  $("studio-ins-stage").value = node.stage || "";

  const edgesEl = $("studio-ins-edges");
  const edges = Array.isArray(node.next) ? node.next : [];
  if (!edges.length) {
    edgesEl.innerHTML = '<span class="muted small-meta" style="margin:0;">暂无出边（可开启「连线模式」添加）</span>';
  } else {
    edgesEl.innerHTML = edges
      .map(
        (tid) =>
          `<span class="studio-edge-chip">${esc(node.id)} → ${esc(tid)} <button type="button" class="studio-edge-rm" data-rm-edge="${esc(tid)}" title="删除此边">×</button></span>`
      )
      .join("");
    edgesEl.querySelectorAll("[data-rm-edge]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rmId = btn.dataset.rmEdge;
        node.next = (node.next || []).filter((e) => e !== rmId);
        state.studioDirty.pack = true;
        studioRenderEditor();
      });
    });
  }
}

export function studioRenderEditor() {
  studioSyncPackInputsFromState();
  studioRenderZoneTabs();
  studioRenderSvg();
  studioRenderInspector();
  $("btn-studio-link-mode").classList.toggle("active", Boolean(state.studioLinkMode));
}

export function studioAddNode() {
  const zone = studioCurrentZone();
  if (!zone) return;
  const occupied = new Set(zone.nodes.map((n) => `${n.x},${n.y}`));
  let placed = null;
  for (let x = 0; x < STUDIO_GRID_COLS && !placed; x++) {
    for (const y of [2, 1, 3, 0, 4]) {
      if (!occupied.has(`${x},${y}`)) {
        placed = { x, y };
        break;
      }
    }
  }
  if (!placed) {
    toast("当前层网格已满 (8×5 = 40 节点)", "err");
    return;
  }
  const id = studioNodeIdFor(placed.x, placed.y);
  zone.nodes.push({ id, x: placed.x, y: placed.y, type: "BATTLE", zone_end: false, stage: "", next: [] });
  state.studioSelectedNodeId = id;
  state.studioDirty.pack = true;
  studioRenderEditor();
  toast(`已添加节点 ${id} (${placed.x}, ${placed.y})`, "ok");
}

export function studioDeleteSelectedNode() {
  const zone = studioCurrentZone();
  if (!zone || !state.studioSelectedNodeId) {
    toast("请先在画布中选中要删除的节点", "err");
    return;
  }
  const targetId = state.studioSelectedNodeId;
  zone.nodes = zone.nodes.filter((n) => n.id !== targetId);
  zone.nodes.forEach((n) => {
    n.next = (n.next || []).filter((eid) => eid !== targetId);
  });
  state.studioSelectedNodeId = "";
  if (state.studioLinkSourceId === targetId) state.studioLinkSourceId = "";
  state.studioDirty.pack = true;
  studioRenderEditor();
  toast(`已删除节点 ${targetId}`, "ok");
}

export function studioAutoLayout() {
  const zone = studioCurrentZone();
  if (!zone || !zone.nodes.length) return;
  const nodes = zone.nodes;
  const maxSlots = STUDIO_GRID_COLS * STUDIO_GRID_ROWS;
  if (nodes.length > maxSlots) {
    toast(`当前层节点数 (${nodes.length}) 超过网格容量 (${maxSlots})，无法自动排版`, "err");
    return;
  }
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const inDeg = new Map(nodes.map((n) => [n.id, 0]));
  nodes.forEach((n) => {
    (n.next || []).forEach((tid) => {
      if (nodeMap.has(tid)) inDeg.set(tid, (inDeg.get(tid) || 0) + 1);
    });
  });
  const depth = new Map(nodes.map((n) => [n.id, 0]));
  const queue = nodes.filter((n) => (inDeg.get(n.id) || 0) === 0).map((n) => n.id);
  if (!queue.length) queue.push(nodes[0].id);
  const relaxLimit = nodes.length * 4;
  let steps = 0;
  while (queue.length && steps < relaxLimit) {
    steps++;
    const curId = queue.shift();
    const cur = nodeMap.get(curId);
    if (!cur) continue;
    const curD = depth.get(curId) || 0;
    (cur.next || []).forEach((tid) => {
      if (!nodeMap.has(tid)) return;
      const nextD = Math.min(STUDIO_GRID_COLS - 1, curD + 1);
      if (nextD > (depth.get(tid) || 0)) {
        depth.set(tid, nextD);
        queue.push(tid);
      }
    });
  }

  const cols = Array.from({ length: STUDIO_GRID_COLS }, () => []);
  nodes.forEach((n) => {
    const col = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, depth.get(n.id) || 0));
    cols[col].push(n);
  });

  const placements = new Map();
  const idMap = new Map();
  const occupied = new Set();
  const rowOrders = {
    1: [2],
    2: [1, 3],
    3: [0, 2, 4],
    4: [0, 1, 3, 4],
    5: [0, 1, 2, 3, 4],
  };

  const findFreeSlot = (prefX, prefRowOrder) => {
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
      if (!slot) {
        toast("网格无足够空位完成自动排版", "err");
        return;
      }
      occupied.add(`${slot.x},${slot.y}`);
      placements.set(n, slot);
      idMap.set(n.id, studioNodeIdFor(slot.x, slot.y));
    }
  }

  nodes.forEach((n) => {
    const slot = placements.get(n);
    n.x = slot.x;
    n.y = slot.y;
    const mappedId = idMap.get(n.id) || n.id;
    n.next = [...new Set((n.next || []).map((eid) => idMap.get(eid) || eid).filter((eid) => eid !== mappedId))];
    n.id = mappedId;
  });
  if (state.studioSelectedNodeId) {
    state.studioSelectedNodeId = idMap.get(state.studioSelectedNodeId) || "";
  }
  if (state.studioLinkSourceId) {
    state.studioLinkSourceId = idMap.get(state.studioLinkSourceId) || "";
  }
  state.studioDirty.pack = true;
  studioRenderEditor();
  toast("已完成拓扑自动排版", "ok");
}

export async function loadStudioPacks(silent = false, selectId = "", forceReload = false) {
  try {
    const data = await api("/api/admin/studio/packs");
    const list = Array.isArray(data) ? data : data.packs || data.items || [];
    state.studioPacks = list;

    if (!selectId && state.studioDirty.pack && state.studioPack) {
      if (!forceReload) {
        studioRenderPackSelects();
        return;
      }
      if (!window.confirm("当前地图包草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
        studioRenderPackSelects();
        return;
      }
    }

    const wantedId = selectId || state.studioPackOriginalId || (state.studioPack && state.studioPack.id) || "";
    let chosen = list.find((p) => String(p.id) === String(wantedId)) || list[0] || null;

    if (chosen) {
      if (!Array.isArray(chosen.zones)) {
        try {
          const full = await api(`/api/admin/studio/packs/${encodeURIComponent(chosen.id)}`);
          chosen = full.pack || full;
        } catch (_) {
          // fallback to summary object
        }
      }
      state.studioPack = studioClonePack(chosen);
      state.studioPackOriginalId = String(state.studioPack.id || "");
      state.studioDirty.pack = false;
    } else if (!state.studioPack) {
      state.studioPack = studioCreateStarterPack();
      state.studioPackOriginalId = "";
      state.studioDirty.pack = false;
    }
    state.studioZoneIdx = Math.min(state.studioZoneIdx, Math.max(0, state.studioPack.zones.length - 1));
    studioRenderPackSelects();
    studioRenderEditor();
  } catch (e) {
    if (!state.studioPack) {
      state.studioPack = studioCreateStarterPack();
      state.studioPackOriginalId = "";
      studioRenderEditor();
    }
    if (!silent) toast(`加载肉鸽地图包失败: ${e.message}`, "err");
  }
}

export async function selectStudioPack(packId) {
  if (!packId) return;
  if (state.studioDirty.pack && state.studioPack && String(packId) !== String(state.studioPackOriginalId)) {
    if (!window.confirm("当前地图包草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
      studioRenderPackSelects();
      return;
    }
  }
  let found = state.studioPacks.find((p) => String(p.id) === String(packId));
  if (!found || !Array.isArray(found.zones)) {
    try {
      const full = await api(`/api/admin/studio/packs/${encodeURIComponent(packId)}`);
      found = full.pack || full;
    } catch (e) {
      toast(`读取地图包失败: ${e.message}`, "err");
      return;
    }
  }
  state.studioPack = studioClonePack(found);
  state.studioPackOriginalId = String(state.studioPack.id || "");
  state.studioDirty.pack = false;
  state.studioZoneIdx = 0;
  state.studioSelectedNodeId = "";
  state.studioLinkSourceId = "";
  studioRenderEditor();
}

export async function saveStudioPack() {
  studioReadPackInputsToState(false);
  const p = state.studioPack;
  if (!p || !p.id) {
    toast("请填写包 ID (pack.id)", "err");
    return;
  }
  const payload = {
    id: p.id,
    name: p.name,
    theme: p.theme,
    description: p.description,
    start_bonus: {
      ...p.start_bonus,
      relics: Array.isArray(p.start_bonus && p.start_bonus.relics) ? p.start_bonus.relics.slice() : [],
    },
    zones: p.zones.map((z, idx) => ({
      zone_index: Math.max(1, Math.round(safeNum(z.zone_index, idx + 1))),
      name: z.name || "",
      nodes: (z.nodes || []).map((n) => ({
        id: n.id,
        x: n.x,
        y: n.y,
        type: studioNormalizeNodeType(n.type),
        zone_end: Boolean(n.zone_end),
        stage: n.stage || "",
        next: Array.isArray(n.next) ? n.next : [],
      })),
    })),
  };
  try {
    const res = await api("/api/admin/studio/packs", { method: "POST", body: payload });
    const savedId = (res.pack && res.pack.id) || res.id || p.id;
    state.studioPackOriginalId = String(savedId);
    state.studioDirty.pack = false;
    toast(`已保存自制包: ${savedId}`, "ok");
    await loadStudioPacks(true, savedId, true);
  } catch (e) {
    toast(`保存地图包失败: ${e.message}`, "err");
  }
}

export async function deleteStudioPack() {
  studioReadPackInputsToState(false);
  const p = state.studioPack;
  const origId = state.studioPackOriginalId || "";
  if (!p || !origId) {
    toast("当前地图包草稿尚未保存，无法删除", "err");
    return;
  }
  if (p.builtin) {
    toast("内置包不可删除，可修改 ID 后另存为自制包", "err");
    return;
  }
  if (String(p.id || "").trim() !== origId) {
    toast(`ID 已被修改（原对象: ${origId}），请先恢复原 ID 或重新选择后再删除`, "err");
    return;
  }
  try {
    await api(`/api/admin/studio/packs/${encodeURIComponent(origId)}`, { method: "DELETE" });
    toast(`已删除地图包: ${origId}`, "ok");
    state.studioPack = null;
    state.studioPackOriginalId = "";
    state.studioDirty.pack = false;
    state.studioSelectedNodeId = "";
    await loadStudioPacks(true, "", true);
  } catch (e) {
    toast(`删除地图包失败: ${e.message}`, "err");
  }
}

export function exportStudioPack() {
  studioReadPackInputsToState(false);
  const p = state.studioPack;
  if (!p) return;
  const data = {
    id: p.id,
    name: p.name,
    theme: p.theme,
    description: p.description,
    start_bonus: p.start_bonus,
    zones: p.zones,
  };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${p.id || "custom_pack"}.akrogue.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已导出 ${a.download}`, "ok");
}

export function importStudioPackFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const cloned = studioClonePack(parsed);
      cloned.builtin = false;
      if (!cloned.id) cloned.id = `imported_${Date.now().toString(36).slice(-4)}`;
      state.studioPack = cloned;
      state.studioPackOriginalId = "";
      state.studioDirty.pack = true;
      state.studioZoneIdx = 0;
      state.studioSelectedNodeId = "";
      state.studioLinkSourceId = "";
      studioRenderEditor();
      toast(`已导入地图包 ${cloned.name}，记得点击「保存自制包」`, "ok");
    } catch (e) {
      toast(`导入失败（无效 JSON）: ${e.message}`, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}

export async function applyStudioPackToRun() {
  studioReadPackInputsToState(false);
  const p = state.studioPack;
  const origId = state.studioPackOriginalId || "";
  if (!p || !origId) {
    toast("当前草稿尚未保存，请先点击「保存自制包」后再注入对局", "err");
    return;
  }
  if (state.studioDirty.pack || String(p.id || "").trim() !== origId) {
    if (!window.confirm(`当前地图包存在未保存修改，注入对局将使用服务器已保存版本 (${origId})。是否继续？`)) {
      return;
    }
  }
  try {
    await api(`/api/admin/studio/packs/${encodeURIComponent(origId)}/apply`, {
      method: "POST",
      body: { player_id: currentPlayer() },
    });
    toast(`已将地图包 ${p.name} 注入当前肉鸽对局`, "ok");
    loadRlv2State().catch(() => {});
  } catch (e) {
    toast(`注入对局失败: ${e.message}`, "err");
  }
}

export async function searchStudioStages() {
  const resBox = $("studio-stage-results");
  if (!resBox) return;
  const theme = $("studio-pack-theme").value || "rogue_5";
  const q = $("studio-stage-query").value.trim();
  try {
    const data = await api(`/api/admin/studio/stages${qp({ theme, q })}`);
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
        const badge = st.kind === "boss" || st.is_boss ? '<span class="tag tag-rose">BOSS</span>' : st.kind === "elite" ? '<span class="tag tag-amber">紧急</span>' : "";
        return `<button type="button" class="studio-stage-item" data-stage-id="${esc(sid)}">
          <span><strong>${esc(code ? `${code} ` : "")}${esc(name)}</strong> ${badge}</span>
          <span class="mono muted">${esc(sid)}</span>
        </button>`;
      })
      .join("");
    resBox.querySelectorAll("[data-stage-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sid = btn.dataset.stageId;
        const zone = studioCurrentZone();
        const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;
        if (!node) {
          toast("请先选中一个节点", "err");
          return;
        }
        node.stage = sid;
        $("studio-ins-stage").value = sid;
        state.studioDirty.pack = true;
        studioRenderSvg();
        toast(`已填入关卡: ${sid}`, "ok");
      });
    });
  } catch (e) {
    resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">查询失败: ${esc(e.message)}</div>`;
  }
}

// --- Sub-section B: Rules & 20-Node Tech Tree ---
export async function loadStudioRules(silent = false) {
  try {
    const data = await api("/api/admin/studio/rules");
    const r = data.rules || data || {};
    state.studioRules = r;
    $("studio-rule-endless").checked = Boolean(r.endless_mode);
    $("studio-rule-blind-shop").checked = Boolean(r.chaos_blind_shop);
    $("studio-rule-locked-squad").checked = Boolean(r.chaos_locked_squad);
    $("studio-rule-gacha-recruit").checked = Boolean(r.chaos_gacha_recruit);
    $("studio-rule-seed").value = r.custom_seed || "";
    studioRenderPackSelects();
    $("studio-rule-active-pack").value = r.active_pack_id || "";
  } catch (e) {
    if (!silent) toast(`加载工坊规则失败: ${e.message}`, "err");
  }
}

export async function saveStudioRules() {
  const body = {
    endless_mode: $("studio-rule-endless").checked,
    chaos_blind_shop: $("studio-rule-blind-shop").checked,
    chaos_locked_squad: $("studio-rule-locked-squad").checked,
    chaos_gacha_recruit: $("studio-rule-gacha-recruit").checked,
    custom_seed: $("studio-rule-seed").value.trim(),
    active_pack_id: $("studio-rule-active-pack").value || "",
  };
  try {
    const res = await api("/api/admin/studio/rules", { method: "POST", body });
    state.studioRules = res.rules || body;
    toast("已保存无尽/种子/混沌规则", "ok");
  } catch (e) {
    toast(`保存规则失败: ${e.message}`, "err");
  }
}

export function normalizeTechNodes(data) {
  let nodes = [];
  if (Array.isArray(data)) {
    nodes = data;
  } else if (Array.isArray(data.nodes)) {
    nodes = data.nodes;
  } else if (Array.isArray(data.tech_tree)) {
    nodes = data.tech_tree;
  } else if (Array.isArray(data.items)) {
    nodes = data.items;
  } else if (data.branches && typeof data.branches === "object") {
    Object.entries(data.branches).forEach(([branch, list]) => {
      (Array.isArray(list) ? list : []).forEach((item) => nodes.push({ ...item, branch: item.branch || branch }));
    });
  }
  return nodes.map((n, idx) => ({
    id: String(n.id ?? n.node_id ?? `tech_${idx}`),
    branch: String(n.branch ?? n.category ?? "explore"),
    name: String(n.name ?? n.title ?? n.id ?? `节点 ${idx + 1}`),
    desc: String(n.desc ?? n.description ?? ""),
    enabled: Boolean(n.enabled ?? n.active ?? n.unlocked),
  }));
}

export function resolveTechBranchKey(rawBranch) {
  const low = String(rawBranch || "").toLowerCase();
  for (const def of STUDIO_TECH_BRANCHES) {
    if (def.aliases.some((a) => low.includes(a))) return def.key;
  }
  return "explore";
}

export function renderStudioTechTree() {
  const grid = $("studio-tech-grid");
  const badge = $("studio-tech-badge");
  if (!grid) return;
  const nodes = state.studioTechNodes || [];
  const total = state.studioTechTotal || nodes.length || 20;
  const activeCnt = nodes.filter((n) => n.enabled).length;
  if (badge) {
    badge.textContent = `已激活 ${activeCnt} / ${total}`;
    badge.className = activeCnt > 0 ? "tag tag-emerald mono" : "tag mono";
  }
  if (!nodes.length) {
    grid.innerHTML = '<div class="empty-cell" style="grid-column:1 / -1;">暂无科技树节点数据</div>';
    return;
  }
  const buckets = new Map(STUDIO_TECH_BRANCHES.map((b) => [b.key, []]));
  nodes.forEach((n) => {
    const k = resolveTechBranchKey(n.branch);
    buckets.get(k).push(n);
  });
  grid.innerHTML = STUDIO_TECH_BRANCHES.map((b) => {
    const list = buckets.get(b.key) || [];
    const bActive = list.filter((n) => n.enabled).length;
    const cards = list
      .map(
        (n) => `<button type="button" class="studio-tech-node ${n.enabled ? "active" : ""}" data-tech-id="${esc(n.id)}" data-tech-enabled="${n.enabled ? "1" : "0"}">
          <div class="studio-tech-node-head">
            <span class="studio-tech-node-name">${esc(n.name)}</span>
            <span class="tag ${n.enabled ? "tag-emerald" : ""}">${n.enabled ? "已激活" : "未启用"}</span>
          </div>
          <div class="studio-tech-node-desc">${esc(n.desc || n.id)}</div>
        </button>`
      )
      .join("");
    return `<div class="studio-tech-branch">
      <div class="studio-tech-branch-head">
        <span>${esc(b.label)}分支</span>
        <span class="tag ${b.tagClass} mono">${bActive} / ${list.length}</span>
      </div>
      ${cards || '<div class="muted small-meta" style="text-align:center;">无节点</div>'}
    </div>`;
  }).join("");

  grid.querySelectorAll("[data-tech-id]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nid = btn.dataset.techId;
      const curEnabled = btn.dataset.techEnabled === "1";
      updateStudioTechTree({ node_id: nid, enabled: !curEnabled });
    });
  });
}

export async function loadStudioTechTree(silent = false) {
  try {
    const data = await api("/api/admin/studio/tech-tree");
    state.studioTechNodes = normalizeTechNodes(data);
    state.studioTechTotal = Number(data.total || state.studioTechNodes.length || 20);
    renderStudioTechTree();
  } catch (e) {
    const grid = $("studio-tech-grid");
    if (grid) {
      grid.innerHTML = `<div class="empty-cell" style="grid-column:1 / -1;">科技树加载失败：${esc(e.message)}</div>`;
    }
    if (!silent) toast(`加载科技树失败: ${e.message}`, "err");
  }
}

export async function updateStudioTechTree(body) {
  try {
    const data = await api("/api/admin/studio/tech-tree", { method: "POST", body });
    const normalized = normalizeTechNodes(data);
    if (normalized.length) {
      state.studioTechNodes = normalized;
      state.studioTechTotal = Number(data.total || normalized.length || 20);
    } else if (body.set_all !== undefined) {
      state.studioTechNodes.forEach((n) => {
        n.enabled = Boolean(body.set_all);
      });
    } else if (body.node_id) {
      const node = state.studioTechNodes.find((n) => n.id === body.node_id);
      if (node) node.enabled = Boolean(body.enabled);
    }
    renderStudioTechTree();
  } catch (e) {
    toast(`更新科技树失败: ${e.message}`, "err");
  }
}

// --- Sub-section C: Battle DPS Reports Wall ---
export function reportIsVictory(r) {
  if (!r) return false;
  if (typeof r.victory === "boolean") return r.victory;
  if (typeof r.is_victory === "boolean") return r.is_victory;
  const res = String(r.result || r.outcome || "").toUpperCase();
  return res === "WIN" || res === "VICTORY" || res === "PASS" || res === "CLEAR";
}

export function renderReportsList() {
  const box = $("studio-reports-list");
  const cntTag = $("studio-reports-cnt-tag");
  if (!box) return;
  const list = state.reports || [];
  if (cntTag) cntTag.textContent = `${list.length} 份战报`;
  if (!list.length) {
    box.innerHTML = '<div class="empty-cell">暂无战斗战报</div>';
    return;
  }
  box.innerHTML = list
    .map((r) => {
      const id = String(r.id || r.report_id || "");
      const win = reportIsVictory(r);
      const sel = id === state.selectedReportId ? "selected" : "";
      const code = r.stage_code || r.stage_id || "--";
      const name = r.stage_name || "";
      const dur = safeNum(r.duration_sec ?? r.duration, 0);
      const dmg = safeNum(r.total_damage ?? r.damage, 0);
      const dps = safeNum(r.total_dps ?? r.dps, dur > 0 ? dmg / dur : 0);
      const ts = r.timestamp ?? r.created_at ?? r.ts ?? 0;
      return `<button type="button" class="report-item ${win ? "victory" : "defeat"} ${sel}" data-report-id="${esc(id)}">
        <div class="report-item-head">
          <span class="report-item-title">${esc(code)}${name ? ` · ${esc(name)}` : ""}</span>
          <span class="tag ${win ? "tag-emerald" : "tag-rose"}">${win ? "胜利" : "失败"}</span>
        </div>
        <div class="report-item-metrics">
          <span>⏱ ${esc(fmtNum(dur, 1))}s</span>
          <span>伤 ${esc(fmtNum(dmg))}</span>
          <span>DPS ${esc(fmtNum(dps, 1))}</span>
        </div>
        <div class="muted small-meta" style="margin:0;">${esc(fmtTime(ts))}</div>
      </button>`;
    })
    .join("");
  box.querySelectorAll("[data-report-id]").forEach((btn) => {
    btn.addEventListener("click", () => loadReportDetail(btn.dataset.reportId));
  });
}

export function extractReportOps(rep) {
  const raw = (rep && (rep.operators || rep.units || rep.chars || rep.entries)) || [];
  const list = Array.isArray(raw) ? raw : Object.values(raw);
  const dur = Math.max(0.01, safeNum(rep && (rep.duration_sec ?? rep.duration), 1));
  return list
    .map((op) => {
      const bd = op.damage_breakdown || op.breakdown || {};
      const phys = safeNum(op.physical ?? op.phys_damage ?? op.phys_dmg ?? bd.physical ?? bd.phys, 0);
      const magic = safeNum(op.arts_dmg ?? op.magic ?? op.arts_damage ?? op.magic_damage ?? op.magic_dmg ?? bd.magic ?? bd.arts, 0);
      const trueDmg = safeNum(op.true_damage ?? op.pure_damage ?? op.true_dmg ?? bd.true ?? bd.pure, 0);
      const elem = safeNum(op.elem_dmg ?? op.element ?? op.elemental_damage ?? op.elem_damage ?? bd.element ?? bd.elemental, 0);
      const totalSum = phys + magic + trueDmg + elem;
      const dmg = safeNum(op.total_dmg ?? op.total_damage ?? op.damage, totalSum);
      const heal = safeNum(op.heal ?? op.total_heal ?? op.healing, 0);
      const taken = safeNum(op.dmg_taken ?? op.taken ?? op.damage_taken ?? op.total_taken, 0);
      const dps = safeNum(op.dps, dmg / dur);
      return {
        char_id: op.char_id || op.charId || op.id || "",
        name: op.name || op.char_name || op.char_id || op.id || "未知干员",
        phys,
        magic,
        trueDmg,
        elem,
        dmg,
        heal,
        taken,
        dps,
        barSum: Math.max(dmg, totalSum) + heal,
      };
    })
    .sort((a, b) => b.dmg - a.dmg || b.heal - a.heal);
}

export function renderReportDetail() {
  const box = $("studio-report-detail");
  if (!box) return;
  const r = state.selectedReport;
  if (!r) {
    box.innerHTML = '<div class="empty-cell">请从左侧选择一份战报查看干员 DPS 构成与治疗/承伤明细。</div>';
    return;
  }
  const id = String(r.id || r.report_id || state.selectedReportId || "");
  const win = reportIsVictory(r);
  const code = r.stage_code || r.stage_id || "--";
  const name = r.stage_name || "";
  const dur = safeNum(r.duration_sec ?? r.duration, 0);
  const ops = extractReportOps(r);
  const totalDmg = safeNum(r.total_damage, ops.reduce((s, o) => s + o.dmg, 0));
  const totalDps = safeNum(r.total_dps, dur > 0 ? totalDmg / dur : 0);
  const totalHeal = safeNum(r.total_heal, ops.reduce((s, o) => s + o.heal, 0));
  const totalTaken = safeNum(r.total_taken, ops.reduce((s, o) => s + o.taken, 0));
  const maxBar = Math.max(1, ...ops.map((o) => o.barSum));

  const barsHtml = ops.length
    ? ops
        .map((o) => {
          const pW = ((o.phys / maxBar) * 100).toFixed(2);
          const mW = ((o.magic / maxBar) * 100).toFixed(2);
          const tW = ((o.trueDmg / maxBar) * 100).toFixed(2);
          const eW = ((o.elem / maxBar) * 100).toFixed(2);
          const hW = ((o.heal / maxBar) * 100).toFixed(2);
          const fallbackDmg = o.phys + o.magic + o.trueDmg + o.elem === 0 && o.dmg > 0;
          const fbW = fallbackDmg ? ((o.dmg / maxBar) * 100).toFixed(2) : "0";
          return `<div class="report-bar-row">
            <div class="report-bar-name" title="${esc(o.char_id || o.name)}">${esc(o.name)}</div>
            <div class="report-bar-track" title="物 ${esc(fmtNum(o.phys))} / 法 ${esc(fmtNum(o.magic))} / 真 ${esc(fmtNum(o.trueDmg))} / 元素 ${esc(fmtNum(o.elem))} / 疗 ${esc(fmtNum(o.heal))}">
              ${fallbackDmg ? `<div class="report-bar-seg seg-phys" style="width:${fbW}%"></div>` : ""}
              <div class="report-bar-seg seg-phys" style="width:${pW}%"></div>
              <div class="report-bar-seg seg-magic" style="width:${mW}%"></div>
              <div class="report-bar-seg seg-true" style="width:${tW}%"></div>
              <div class="report-bar-seg seg-elem" style="width:${eW}%"></div>
              <div class="report-bar-seg seg-heal" style="width:${hW}%"></div>
            </div>
            <div class="report-bar-val">${esc(fmtNum(o.dmg))}</div>
          </div>`;
        })
        .join("")
    : '<div class="empty-cell">此战报暂无干员数据</div>';

  const rowsHtml = ops.length
    ? ops
        .map(
          (o) => `<tr>
            <td><strong>${esc(o.name)}</strong></td>
            <td class="mono">${esc(fmtNum(o.dmg))}</td>
            <td class="mono accent-cyan">${esc(fmtNum(o.dps, 1))}</td>
            <td class="mono muted">${esc(`${fmtNum(o.phys)}/${fmtNum(o.magic)}/${fmtNum(o.trueDmg)}/${fmtNum(o.elem)}`)}</td>
            <td class="mono" style="color:#18c984;">${esc(fmtNum(o.heal))}</td>
            <td class="mono accent-amber">${esc(fmtNum(o.taken))}</td>
          </tr>`
        )
        .join("")
    : '<tr><td colspan="6" class="empty-cell">无干员明细</td></tr>';

  box.innerHTML = `
    <div class="report-detail-head">
      <div class="inline-group">
        <h3 class="sub-title" style="margin:0;">${esc(code)}${name ? ` · ${esc(name)}` : ""}</h3>
        <span class="tag ${win ? "tag-emerald" : "tag-rose"}">${win ? "胜利" : "失败"}</span>
      </div>
      <button type="button" class="btn btn-rose btn-sm" id="btn-report-delete-cur">删除此战报</button>
    </div>
    <div class="report-kpi-grid">
      <div class="stat-pill"><span class="stat-label">总伤害</span><span class="stat-val mono accent-amber">${esc(fmtNum(totalDmg))}</span></div>
      <div class="stat-pill"><span class="stat-label">团队 DPS</span><span class="stat-val mono accent-cyan">${esc(fmtNum(totalDps, 1))}</span></div>
      <div class="stat-pill"><span class="stat-label">总治疗</span><span class="stat-val mono" style="color:#18c984;">${esc(fmtNum(totalHeal))}</span></div>
      <div class="stat-pill"><span class="stat-label">总承伤</span><span class="stat-val mono" style="color:#e53945;">${esc(fmtNum(totalTaken))}</span></div>
      <div class="stat-pill"><span class="stat-label">战斗时长</span><span class="stat-val mono">${esc(fmtNum(dur, 1))}s</span></div>
    </div>
    <div class="report-legend">
      <span class="report-legend-item"><span class="report-swatch seg-phys"></span>物理</span>
      <span class="report-legend-item"><span class="report-swatch seg-magic"></span>法术</span>
      <span class="report-legend-item"><span class="report-swatch seg-true"></span>真实</span>
      <span class="report-legend-item"><span class="report-swatch seg-elem"></span>元素</span>
      <span class="report-legend-item"><span class="report-swatch seg-heal"></span>治疗</span>
    </div>
    <div class="report-bars">${barsHtml}</div>
    <div class="table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th>干员名</th>
            <th>总伤</th>
            <th>DPS</th>
            <th>物/法/真/元素</th>
            <th>治疗</th>
            <th>承伤</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>`;

  const delBtn = $("btn-report-delete-cur");
  if (delBtn) {
    delBtn.addEventListener("click", () => deleteReport(id));
  }
}

export async function loadReports(silent = false) {
  try {
    const data = await api("/api/admin/reports");
    state.reports = Array.isArray(data) ? data : data.reports || data.items || [];
    if (!state.reports.some((r) => String(r.id || r.report_id) === state.selectedReportId)) {
      state.selectedReportId = state.reports.length ? String(state.reports[0].id || state.reports[0].report_id) : "";
      state.selectedReport = null;
    }
    renderReportsList();
    if (state.selectedReportId) {
      await loadReportDetail(state.selectedReportId, true);
    } else {
      renderReportDetail();
    }
  } catch (e) {
    const box = $("studio-reports-list");
    if (box) box.innerHTML = `<div class="empty-cell">战报加载失败：${esc(e.message)}</div>`;
    if (!silent) toast(`加载战报失败: ${e.message}`, "err");
  }
}

let _reportDetailSeq = 0;

export async function loadReportDetail(reportId, silent = false) {
  if (!reportId) return;
  const targetId = String(reportId);
  const reqSeq = ++_reportDetailSeq;
  state.selectedReportId = targetId;
  renderReportsList();
  try {
    const data = await api(`/api/admin/reports/${encodeURIComponent(targetId)}`);
    if (reqSeq !== _reportDetailSeq || state.selectedReportId !== targetId) return;
    state.selectedReport = data.report || data;
    renderReportDetail();
  } catch (e) {
    if (reqSeq !== _reportDetailSeq || state.selectedReportId !== targetId) return;
    if (!silent) toast(`读取战报详情失败: ${e.message}`, "err");
  }
}

export async function deleteReport(reportId) {
  if (!reportId) return;
  try {
    await api(`/api/admin/reports/${encodeURIComponent(reportId)}`, { method: "DELETE" });
    toast("已删除战报", "ok");
    if (state.selectedReportId === reportId) {
      state.selectedReportId = "";
      state.selectedReport = null;
    }
    await loadReports(true);
  } catch (e) {
    toast(`删除战报失败: ${e.message}`, "err");
  }
}

export async function clearReports() {
  try {
    await api("/api/admin/reports/clear", { method: "POST", body: {} });
    state.reports = [];
    state.selectedReportId = "";
    state.selectedReport = null;
    renderReportsList();
    renderReportDetail();
    toast("已清空全部战报", "ok");
  } catch (e) {
    toast(`清空战报失败: ${e.message}`, "err");
  }
}

export function studioDownloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已导出 ${filename}`, "ok");
}

export function studioRenderSummary(data) {
  const s = (data && (data.summary || data)) || {};
  const packs = s.pack_count ?? s.packs_count ?? (typeof s.packs === "number" ? s.packs : Array.isArray(s.packs) ? s.packs.length : state.studioPacks.length);
  const stories = s.story_count ?? s.stories_count ?? (typeof s.stories === "number" ? s.stories : Array.isArray(s.stories) ? s.stories.length : state.studioStories.length);
  const activeStory = String(s.active_story_id ?? s.active_story ?? state.studioActiveStoryId ?? "").trim();
  const chars = s.custom_char_count ?? s.char_count ?? s.chars_count ?? (typeof s.chars === "number" ? s.chars : Array.isArray(s.chars) ? s.chars.length : state.studioChars.length);
  const reports = s.report_count ?? s.reports_count ?? (typeof s.reports === "number" ? s.reports : Array.isArray(s.reports) ? s.reports.length : state.reports.length);
  const techEnabled = s.tech_enabled_count ?? s.tech_enabled ?? s.tech_active ?? (state.studioTechNodes || []).filter((n) => n.enabled).length;
  const techTotal = s.tech_total ?? state.studioTechTotal ?? 20;
  const mods = s.mod_count ?? s.mods_count ?? s.active_mods_count ?? Object.keys(state.activeMods || {}).length;
  const levels = s.levels_count ?? s.level_count ?? (typeof s.levels === "number" ? s.levels : Array.isArray(s.levels) ? s.levels.length : state.studioLevels.length);
  const bindings = s.level_bindings_count ?? s.bindings_count ?? (typeof s.level_bindings === "number" ? s.level_bindings : Array.isArray(s.level_bindings) ? s.level_bindings.length : state.studioLevelBindings.length);

  if (activeStory !== undefined) state.studioActiveStoryId = activeStory === "__none__" ? "" : activeStory;
  const elPacks = $("studio-sum-packs");
  if (elPacks) elPacks.textContent = String(packs ?? 0);
  const elStories = $("studio-sum-stories");
  if (elStories) elStories.textContent = String(stories ?? 0);
  const elActive = $("studio-sum-active-story");
  if (elActive) {
    elActive.textContent = state.studioActiveStoryId || "无";
    elActive.title = state.studioActiveStoryId || "未激活自定义剧情";
  }
  const elChars = $("studio-sum-chars");
  if (elChars) elChars.textContent = String(chars ?? 0);
  const elReports = $("studio-sum-reports");
  if (elReports) elReports.textContent = String(reports ?? 0);
  const elTech = $("studio-sum-tech");
  if (elTech) elTech.textContent = `${techEnabled ?? 0}/${techTotal || 20}`;
  const elMods = $("studio-sum-mods");
  if (elMods) elMods.textContent = String(mods ?? 0);
  const elLevels = $("studio-sum-levels");
  if (elLevels) elLevels.textContent = String(levels ?? 0);
  const elBindings = $("studio-sum-bindings");
  if (elBindings) elBindings.textContent = String(bindings ?? 0);
  studioUpdateStoryActiveBadge();
}

export async function loadStudioSummary(silent = false) {
  try {
    const data = await api("/api/admin/studio/summary");
    state.studioSummary = data;
    studioRenderSummary(data);
  } catch (e) {
    studioRenderSummary(state.studioSummary || {});
    if (!silent) toast(`加载工坊概览失败: ${e.message}`, "err");
  }
}

export function studioUpdateStoryActiveBadge() {
  const badge = $("studio-story-active-badge");
  if (!badge) return;
  const aid = state.studioActiveStoryId || "";
  badge.textContent = aid ? `激活: ${aid}` : "激活: 无";
  badge.className = aid ? "tag tag-emerald mono" : "tag tag-amber mono";
}
