// ArknightsCS PRTS Tactical Combat Console, SideRail & Transparent HUD
// Works identically on Official Standalone & Private Server via ak_mod.dll local bridge.

function isLoopbackHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return (
    h === "127.0.0.1" ||
    h === "localhost" ||
    h === "[::1]" ||
    h === "::1" ||
    h === "aklauncher.localhost"
  );
}

function buildLoopbackOrigin(port) {
  const proto = "http:";
  const sep = "//";
  return `${proto}${sep}127.0.0.1:${port}`;
}

function sanitizeLoopbackOrigin(raw) {
  const s = String(raw || "").trim();
  if (!s || s.startsWith("//")) return "";
  try {
    const u = new URL(s, window.location.origin);
    if (u.protocol === "http:" && isLoopbackHost(u.hostname)) {
      return u.origin;
    }
  } catch (_) {}
  return "";
}

const params = new URLSearchParams(window.location.search);
const VIEW_MODE = ["console", "rail", "hud"].includes(params.get("view"))
  ? params.get("view")
  : "console";
const rawBridgeParam = params.get("bridge");
const BRIDGE_BASE = rawBridgeParam ? sanitizeLoopbackOrigin(rawBridgeParam) : "";
const IS_COMPANION = Boolean(
  (window.ipc && typeof window.ipc.postMessage === "function") ||
  (window.chrome && window.chrome.webview)
);

document.body.dataset.view = VIEW_MODE;

const state = {
  connected: false,
  stale: false,
  lastSnapshotAt: 0,
  demoMode: false,
  snapshot: null,
  tab: "live",         // console tabs: live | trainer | history | settings
  railTab: "dps",      // rail tabs: dps | enemies | trainer
  category: "damage",  // damage | healing | taken
  rateMode: "full",    // full | active | recent5s
  mergeSummons: true,
  selectedRowId: null,
  theme: localStorage.getItem("ak_ui_theme") || "rhodes",
  adminOnline: false,
  adminUrl: buildLoopbackOrigin(8444),
  // History & Replay
  historyList: [],
  historySearch: "",
  selectedHistId: null,
  loadedHistId: null,
  selectedHistDoc: null,
  selectedHistLoading: false,
  histCategory: "damage",
  stageBoardSort: "dps", // dps | speed
  // Companion native window controls
  hudOpacity: Number(localStorage.getItem("ak_hud_opacity") || "88"),
  hudLocked: false,
  railSide: localStorage.getItem("ak_rail_side") || "right",
  hoverChartByKind: { live: null, hist: null, rail: null },
  chartSeries: { dps5: true, dps: true, hps5: true, enemies: true },
  lastToast: "",
};

document.documentElement.dataset.theme = state.theme;

// ==================== UTILITIES ====================
function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeInt(val, fallback = 0) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function fmtCompact(val) {
  const v = Number(val) || 0;
  const av = Math.abs(v);
  if (av >= 1e6) return (v / 1e6).toFixed(2) + "M";
  if (av >= 1e4) return (v / 1e3).toFixed(1) + "k";
  if (av >= 1e3) return (v / 1e3).toFixed(2) + "k";
  return Math.round(v).toString();
}

function fmtTime(sec) {
  const s = Math.max(0, Number(sec) || 0);
  if (s >= 60) {
    const m = Math.floor(s / 60);
    const r = (s - m * 60).toFixed(1).padStart(4, "0");
    return `${m}:${r}`;
  }
  return `${s.toFixed(1)}s`;
}

function fmtTPlus(sec) {
  const s = Math.max(0, Number(sec) || 0);
  const whole = Math.floor(s + 1e-6);
  const mm = String(Math.floor(whole / 60)).padStart(2, "0");
  const ss = String(whole % 60).padStart(2, "0");
  return `T+${mm}:${ss}`;
}

function fmtDate(ts) {
  if (!ts) return "-";
  const d = new Date(ts * 1000);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function hashColors(seed) {
  const palette = [
    ["#0284c7", "#38bdf8"],
    ["#ea580c", "#fb923c"],
    ["#7c3aed", "#c084fc"],
    ["#059669", "#34d399"],
    ["#be123c", "#fb7185"],
    ["#b45309", "#fbbf24"],
    ["#4338ca", "#818cf8"],
  ];
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(h) % palette.length];
}

function postNative(msg) {
  if (!IS_COMPANION) return;
  const payload = typeof msg === "string" ? msg : JSON.stringify(msg);
  try {
    if (window.ipc && typeof window.ipc.postMessage === "function") {
      window.ipc.postMessage(payload);
    } else if (window.chrome && window.chrome.webview) {
      window.chrome.webview.postMessage(payload);
    }
  } catch (_) {}
}

function getBridgeToken() {
  const meta = document.querySelector('meta[name="ak-bridge-token"]');
  return (meta && meta.getAttribute("content")) || "";
}

async function apiFetch(path, opts = {}) {
  const method = String(opts.method || "GET").toUpperCase();
  const headers = Object.assign({}, opts.headers || {});
  if (method === "POST" || method === "DELETE") {
    const token = getBridgeToken();
    if (token) {
      headers["X-Ak-Bridge-Token"] = token;
    }
  }
  const resp = await fetch(`${BRIDGE_BASE}${path}`, Object.assign({}, opts, { headers }));
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

let toastTimer = 0;
function toast(msg) {
  state.lastToast = msg;
  render({ source: "toast" });
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastTimer = 0;
    if (state.lastToast === msg) {
      state.lastToast = "";
      render({ source: "toast" });
    }
  }, 2400);
}

// ==================== DEMO DATA (for instant preview before entering battle) ====================
function buildDemoSnapshot(variant = "live") {
  const dur = variant === "fast" ? 39 : variant === "tank" ? 54 : 45;
  const mult = variant === "fast" ? 1.14 : variant === "tank" ? 0.88 : 1.0;
  const skillWindows = [
    {
      char_id: "char_102_texas", source_id: "char_102_texas", name: "德克萨斯",
      is_token: false, start_sec: 8.0, end_sec: 11.0, dmg: Math.round(5400 * mult), active: false,
    },
    {
      char_id: "char_1046_sbell2", source_id: "char_1046_sbell2", name: "圣聆初雪",
      is_token: false, start_sec: 16.0, end_sec: 35.5, dmg: Math.round(118500 * mult), active: false,
    },
    {
      char_id: "char_1045_svash2", source_id: "char_1045_svash2", name: "凛御银灰",
      is_token: false, start_sec: 18.0, end_sec: 34.0, dmg: Math.round(54200 * mult), active: false,
    },
    {
      char_id: "char_1045_svash2", source_id: "token_10057_svash2_eagle1", name: "风雪之眼",
      is_token: true, start_sec: 19.5, end_sec: 29.5, dmg: Math.round(9600 * mult), active: false,
    },
    {
      char_id: "char_179_cgbird", source_id: "char_179_cgbird", name: "夜莺",
      is_token: false, start_sec: 21.0, end_sec: 36.0, dmg: 0, active: false,
    },
  ];
  if (variant === "live") {
    skillWindows.push({
      char_id: "char_102_texas", source_id: "char_102_texas", name: "德克萨斯",
      is_token: false, start_sec: 42.0, end_sec: 45.0, dmg: 2600, active: true,
    });
  }

  const timeline = [];
  for (let i = 0; i <= dur; i++) {
    const burst = i >= 16 && i <= 35 ? 5200 * mult * Math.sin(((i - 16) / 19) * Math.PI) : 0;
    const base = (1350 + Math.sin(i * 0.45) * 340) * mult + burst;
    const enemies = i < 5 ? 2 : i < 16 ? 5 + (i % 3) : i < 33 ? Math.max(2, 9 - Math.floor((i - 16) * 0.4)) : Math.max(variant === "live" ? 3 : 0, 5 - Math.floor((i - 33) * 0.5));
    let activeSkills = 0;
    for (const w of skillWindows) {
      if (!w.is_token && i >= w.start_sec && i <= w.end_sec) activeSkills++;
    }
    timeline.push({
      t: i,
      dps5: Math.round(Math.max(120, base)),
      dps: Math.round((2200 + (i / dur) * 4150) * mult),
      hps5: Math.round(280 + (i >= 21 && i <= 36 ? 420 : 0) + Math.cos(i * 0.3) * 75),
      dtps5: Math.round(140 + (i % 6 === 0 ? 210 : 0)),
      enemies,
      active_skills: activeSkills,
    });
  }

  const totDmg = Math.round(286400 * mult);
  const effDmg = Math.round(264100 * mult);
  const ovkDmg = totDmg - effDmg;
  return {
    schema: 1,
    mode: "standalone",
    admin_url: buildLoopbackOrigin(8444),
    in_battle: variant === "live",
    is_paused: false,
    last_victory: true,
    victory: true,
    stage_id: "DEMO // 演习预览",
    duration_sec: dur,
    raw_game_time: dur,
    recent_div: 5.0,
    hud_visible: true,
    team: {
      total_dmg: totDmg,
      total_eff_dmg: effDmg,
      total_overkill: ovkDmg,
      total_heal: 18420,
      total_taken: 6420,
      dps_full: Number((totDmg / dur).toFixed(1)),
      dps_5s: 3420.0,
      hps_full: Number((18420 / dur).toFixed(1)),
      hps_5s: 340.0,
      dtps_full: Number((6420 / dur).toFixed(1)),
      dtps_5s: 165.0,
    },
    timeline,
    skill_windows: skillWindows,
    sources: [
      {
        source_key: "char_1046_sbell2\x1fchar_1046_sbell2",
        owner_id: "char_1046_sbell2", source_id: "char_1046_sbell2",
        owner_name: "圣聆初雪", source_name: "圣聆初雪", is_token: false,
        phys: 0, arts: Math.round(148200 * mult), true_dmg: 0, elem: Math.round(19400 * mult), total_dmg: Math.round(167600 * mult),
        eff_dmg: Math.round(155400 * mult), overkill: Math.round(12200 * mult), skill_dmg: Math.round(118500 * mult), skill_sec: 19.5,
        heal: 0, taken: 420, hits: 86, skill_hits: 52, active_sec: 39.0, owner_active_sec: 39.0,
        recent_dmg_5s: 9800, recent_heal_5s: 0, recent_taken_5s: 0,
      },
      {
        source_key: "char_1045_svash2\x1fchar_1045_svash2",
        owner_id: "char_1045_svash2", source_id: "char_1045_svash2",
        owner_name: "凛御银灰", source_name: "凛御银灰", is_token: false,
        phys: Math.round(84600 * mult), arts: 0, true_dmg: Math.round(4200 * mult), elem: 0, total_dmg: Math.round(88800 * mult),
        eff_dmg: Math.round(81200 * mult), overkill: Math.round(7600 * mult), skill_dmg: Math.round(54200 * mult), skill_sec: 16.0,
        heal: 0, taken: 3820, hits: 64, skill_hits: 31, active_sec: Math.min(dur, 44.0), owner_active_sec: Math.min(dur, 44.0),
        recent_dmg_5s: 5200, recent_heal_5s: 0, recent_taken_5s: 450,
      },
      {
        source_key: "char_1045_svash2\x1ftoken_10057_svash2_eagle1",
        owner_id: "char_1045_svash2", source_id: "token_10057_svash2_eagle1",
        owner_name: "凛御银灰", source_name: "风雪之眼", is_token: true,
        phys: Math.round(18200 * mult), arts: 0, true_dmg: 0, elem: 0, total_dmg: Math.round(18200 * mult),
        eff_dmg: Math.round(16800 * mult), overkill: Math.round(1400 * mult), skill_dmg: Math.round(9600 * mult), skill_sec: 10.0,
        heal: 0, taken: 0, hits: 22, skill_hits: 11, active_sec: 28.0, owner_active_sec: Math.min(dur, 44.0),
        recent_dmg_5s: 1450, recent_heal_5s: 0, recent_taken_5s: 0,
      },
      {
        source_key: "char_102_texas\x1fchar_102_texas",
        owner_id: "char_102_texas", source_id: "char_102_texas",
        owner_name: "德克萨斯", source_name: "德克萨斯", is_token: false,
        phys: Math.round(6400 * mult), arts: Math.round(5400 * mult), true_dmg: 0, elem: 0, total_dmg: Math.round(11800 * mult),
        eff_dmg: Math.round(10700 * mult), overkill: Math.round(1100 * mult), skill_dmg: Math.round(5400 * mult), skill_sec: 3.0,
        heal: 0, taken: 2180, hits: 19, skill_hits: 8, active_sec: 32.0, owner_active_sec: 32.0,
        recent_dmg_5s: 650, recent_heal_5s: 0, recent_taken_5s: 375,
      },
      {
        source_key: "char_179_cgbird\x1fchar_179_cgbird",
        owner_id: "char_179_cgbird", source_id: "char_179_cgbird",
        owner_name: "夜莺", source_name: "夜莺", is_token: false,
        phys: 0, arts: 0, true_dmg: 0, elem: 0, total_dmg: 0,
        eff_dmg: 0, overkill: 0, skill_dmg: 0, skill_sec: 15.0,
        heal: 18420, taken: 0, hits: 28, skill_hits: 14, active_sec: 36.0, owner_active_sec: 36.0,
        recent_dmg_5s: 0, recent_heal_5s: 1700, recent_taken_5s: 0,
      },
    ],
    enemies: [
      { id: "enemy_1524_bshield", name: "雪境重装首领", hp: 38200, max_hp: 95000, is_boss: true },
      { id: "enemy_1072_dlancer", name: "冰原突袭者", hp: 4600, max_hp: 12000, is_boss: false },
      { id: "enemy_1073_dcaster", name: "冻裂术师", hp: 7850, max_hp: 8500, is_boss: false },
    ],
    trainer: {
      enabled: true, enable_hotkeys: true, hooks_installed: true, active_hooks: 49, total_hooks: 49,
      in_battle: true, damage_mult: 1.0, speed_mult: 1.0, pause_deploy: true, vision: true,
      zero_cost: false, zero_deploy_cnt: false, deploy_everywhere: false, zero_cooldown: false,
      unlimited_token: false, no_sp: false, withdraw_everything: false, heal_everyone: false,
      unlimited_ammo: false, instant_kill: false, god_mode: false, global_range: false,
      anti_air: false, true_aoe: false, no_ban_card: false, allow_dup_char: false, auto_skill: false,
    },
  };
}

function getDemoHistoryBundle() {
  const nowSec = Math.floor(Date.now() / 1000);
  const d1 = Object.assign(buildDemoSnapshot("hist"), { id: "demo_hist_1", saved_at: nowSec - 180 });
  const d2 = Object.assign(buildDemoSnapshot("fast"), { id: "demo_hist_2", saved_at: nowSec - 1400 });
  const d3 = Object.assign(buildDemoSnapshot("tank"), { id: "demo_hist_3", saved_at: nowSec - 4200 });
  const docs = { demo_hist_1: d1, demo_hist_2: d2, demo_hist_3: d3 };
  const records = [
    {
      id: "demo_hist_1", saved_at: d1.saved_at, stage_id: d1.stage_id, duration_sec: d1.duration_sec,
      victory: true, mode: "standalone", total_dmg: d1.team.total_dmg, total_heal: d1.team.total_heal,
      dps_full: d1.team.dps_full, op_count: 4, top_op: "圣聆初雪", mvp_name: "圣聆初雪",
      op_names: ["圣聆初雪", "凛御银灰", "德克萨斯", "夜莺"],
    },
    {
      id: "demo_hist_2", saved_at: d2.saved_at, stage_id: d2.stage_id, duration_sec: d2.duration_sec,
      victory: true, mode: "standalone", total_dmg: d2.team.total_dmg, total_heal: d2.team.total_heal,
      dps_full: d2.team.dps_full, op_count: 4, top_op: "圣聆初雪", mvp_name: "圣聆初雪",
      op_names: ["圣聆初雪", "凛御银灰", "伊内丝", "夜莺"],
    },
    {
      id: "demo_hist_3", saved_at: d3.saved_at, stage_id: d3.stage_id, duration_sec: d3.duration_sec,
      victory: true, mode: "standalone", total_dmg: d3.team.total_dmg, total_heal: d3.team.total_heal,
      dps_full: d3.team.dps_full, op_count: 4, top_op: "凛御银灰", mvp_name: "凛御银灰",
      op_names: ["凛御银灰", "圣聆初雪", "塞雷娅", "夜莺"],
    },
  ];
  return { records, docs };
}

// ==================== DUAL-LAYER AGGREGATION ====================
function computeRows(snap, category, rateMode, mergeSummons) {
  if (!snap || !Array.isArray(snap.sources)) return { rows: [], teamPrimary: 0, teamRecentRate: 0 };
  const elapsed = Math.max(0, Number(snap.duration_sec) || 0);
  const fullDiv = Math.max(1.0, elapsed);
  const recentDiv = Math.min(5.0, Math.max(1.0, Number(snap.recent_div) || elapsed || 1.0));

  const map = new Map();
  for (const s of snap.sources) {
    const key = mergeSummons ? s.owner_id : s.source_key;
    let r = map.get(key);
    if (!r) {
      r = {
        row_id: key,
        owner_id: s.owner_id,
        source_id: mergeSummons ? s.owner_id : s.source_id,
        display_name: mergeSummons ? (s.owner_name || s.owner_id) : (s.source_name || s.source_id),
        owner_name: s.owner_name || s.owner_id,
        is_token: mergeSummons ? false : Boolean(s.is_token),
        phys: 0, arts: 0, true_dmg: 0, elem: 0, total_dmg: 0,
        eff_dmg: 0, overkill: 0, skill_dmg: 0, skill_sec: 0,
        heal: 0, taken: 0, hits: 0, skill_hits: 0,
        active_sec: mergeSummons ? (Number(s.owner_active_sec) || 0) : (Number(s.active_sec) || 0),
        recent_dmg_5s: 0, recent_heal_5s: 0, recent_taken_5s: 0,
        summons: [],
      };
      map.set(key, r);
    }
    r.phys += Number(s.phys) || 0;
    r.arts += Number(s.arts) || 0;
    r.true_dmg += Number(s.true_dmg) || 0;
    r.elem += Number(s.elem) || 0;
    r.total_dmg += Number(s.total_dmg) || 0;
    r.eff_dmg += Number(s.eff_dmg) || 0;
    r.overkill += Number(s.overkill) || 0;
    r.skill_dmg += Number(s.skill_dmg) || 0;
    r.skill_sec = Math.max(r.skill_sec, Number(s.skill_sec) || 0);
    r.heal += Number(s.heal) || 0;
    r.taken += Number(s.taken) || 0;
    r.hits += Number(s.hits) || 0;
    r.skill_hits += Number(s.skill_hits) || 0;
    r.active_sec = Math.max(r.active_sec, mergeSummons ? (Number(s.owner_active_sec) || 0) : (Number(s.active_sec) || 0));
    r.recent_dmg_5s += Number(s.recent_dmg_5s) || 0;
    r.recent_heal_5s += Number(s.recent_heal_5s) || 0;
    r.recent_taken_5s += Number(s.recent_taken_5s) || 0;
    if (mergeSummons && s.is_token && ((Number(s.total_dmg) || 0) > 0 || (Number(s.heal) || 0) > 0)) {
      r.summons.push({
        name: s.source_name || s.source_id,
        id: s.source_id,
        dmg: Number(s.total_dmg) || 0,
        heal: Number(s.heal) || 0,
      });
    }
  }

  let teamPrimary = 0;
  let teamRecent = 0;
  const rows = [];
  for (const r of map.values()) {
    const primaryTotal = category === "damage" ? r.total_dmg : category === "healing" ? r.heal : r.taken;
    const recentVal = category === "damage" ? r.recent_dmg_5s : category === "healing" ? r.recent_heal_5s : r.recent_taken_5s;
    if (primaryTotal <= 0.01 && recentVal <= 0.01) continue;

    r.primary_total = primaryTotal;
    r.recent_val = recentVal;
    if (rateMode === "full") {
      r.primary_rate = primaryTotal / fullDiv;
    } else if (rateMode === "active") {
      const aDiv = r.active_sec >= 0.5 ? r.active_sec : fullDiv;
      r.primary_rate = primaryTotal / aDiv;
    } else {
      r.primary_rate = recentVal / recentDiv;
    }
    teamPrimary += primaryTotal;
    teamRecent += recentVal;
    rows.push(r);
  }

  rows.sort((a, b) => {
    if (rateMode === "recent5s" && Math.abs(b.primary_rate - a.primary_rate) > 0.05) {
      return b.primary_rate - a.primary_rate;
    }
    return b.primary_total - a.primary_total;
  });

  return { rows, teamPrimary, teamRecentRate: teamRecent / recentDiv };
}

// ==================== HTML5 CANVAS TIMELINE REPLAY & SKILL AXIS GANTT ====================
const GANTT_PAD_L = 112;
const GANTT_PAD_R = 52;

function getTimelineBounds(snap) {
  const pts = Array.isArray(snap && snap.timeline) ? snap.timeline : [];
  const wins = Array.isArray(snap && snap.skill_windows) ? snap.skill_windows : [];
  let t0 = pts.length ? Math.max(0, Number(pts[0].t) || 0) : 0;
  if (t0 < 1.5) t0 = 0;
  let t1 = Number(snap && snap.duration_sec) || 0;
  for (const p of pts) {
    const pt = Number(p.t) || 0;
    if (pt > t1) t1 = pt;
  }
  for (const w of wins) {
    const we = Number(w.end_sec) || 0;
    if (we > t1) t1 = we;
  }
  if (t1 <= t0 + 0.5) t1 = t0 + 1;
  return { pts, wins, t0, t1 };
}

function getActiveSkillsAtTime(snap, tSec, mergeSummons) {
  const wins = Array.isArray(snap && snap.skill_windows) ? snap.skill_windows : [];
  const srcNameMap = new Map();
  if (snap && Array.isArray(snap.sources)) {
    for (const s of snap.sources) {
      if (s.owner_id && s.owner_name) srcNameMap.set(s.owner_id, s.owner_name);
      if (s.source_id && s.source_name) srcNameMap.set(s.source_id, s.source_name);
    }
  }
  const names = [];
  const seen = new Set();
  for (const w of wins) {
    const ws = Number(w.start_sec) || 0;
    const we = Math.max(ws, Number(w.end_sec) || 0);
    if (tSec >= ws - 0.3 && tSec <= we + 0.3) {
      if (mergeSummons) {
        const key = w.char_id || w.source_id || w.name || "";
        if (!key || seen.has(key)) continue;
        seen.add(key);
        names.push(srcNameMap.get(w.char_id) || (!w.is_token && w.name) || srcNameMap.get(key) || w.name || key);
      } else {
        const key = `${w.char_id || ""}\x1f${w.source_id || w.name || ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const nm = w.name || srcNameMap.get(w.source_id) || w.source_id || w.char_id || "?";
        names.push(w.is_token ? `[召]${nm}` : nm);
      }
    }
  }
  return names;
}

function buildSkillGanttLanes(snap, mergeSummons) {
  const wins = Array.isArray(snap && snap.skill_windows) ? snap.skill_windows : [];
  if (!wins.length) return [];
  const ownerNames = new Map();
  const sourceNames = new Map();
  if (snap && Array.isArray(snap.sources)) {
    for (const s of snap.sources) {
      if (s.owner_id && s.owner_name) ownerNames.set(s.owner_id, s.owner_name);
      if (s.source_id && s.source_name) sourceNames.set(s.source_id, s.source_name);
    }
  }

  const laneMap = new Map();
  for (const raw of wins) {
    const ws = Math.max(0, Number(raw.start_sec) || 0);
    const we = Math.max(ws, Number(raw.end_sec) || 0);
    if (we - ws < 0.1 && !raw.active) continue;
    const isTok = Boolean(raw.is_token);
    const laneKey = mergeSummons
      ? (raw.char_id || raw.source_id || raw.name || "op")
      : `${raw.char_id || ""}\x1f${raw.source_id || raw.char_id || raw.name || "op"}`;
    let lane = laneMap.get(laneKey);
    if (!lane) {
      const dispName = mergeSummons
        ? (ownerNames.get(raw.char_id) || (!isTok && raw.name) || sourceNames.get(laneKey) || raw.name || laneKey)
        : (raw.name || sourceNames.get(raw.source_id) || raw.source_id || raw.char_id || "干员");
      lane = {
        key: laneKey,
        colorSeed: raw.char_id || raw.source_id || dispName,
        name: dispName,
        is_token: mergeSummons ? false : isTok,
        rawWindows: [],
        windows: [],
        totalDmg: 0,
        firstStart: ws,
      };
      laneMap.set(laneKey, lane);
    }
    if (ws < lane.firstStart) lane.firstStart = ws;
    lane.rawWindows.push({
      start_sec: ws,
      end_sec: we,
      dmg: Math.max(0, Number(raw.dmg) || 0),
      active: Boolean(raw.active),
      is_token: isTok,
    });
  }

  const lanes = [];
  for (const lane of laneMap.values()) {
    lane.rawWindows.sort((a, b) => a.start_sec - b.start_sec);
    for (const w of lane.rawWindows) {
      const last = lane.windows[lane.windows.length - 1];
      if (mergeSummons && last && w.start_sec <= last.end_sec + 0.35) {
        last.end_sec = Math.max(last.end_sec, w.end_sec);
        last.dmg += w.dmg;
        last.active = last.active || w.active;
      } else {
        lane.windows.push(Object.assign({}, w));
      }
    }
    lane.totalDmg = lane.windows.reduce((acc, w) => acc + w.dmg, 0);
    lanes.push(lane);
  }

  lanes.sort((a, b) => {
    if (Math.abs(b.totalDmg - a.totalDmg) > 1) return b.totalDmg - a.totalDmg;
    return a.firstStart - b.firstStart;
  });
  return lanes;
}

function renderSkillGanttTrack(snap, kind) {
  const { t0, t1 } = getTimelineBounds(snap);
  const span = Math.max(1, t1 - t0);
  const lanes = buildSkillGanttLanes(snap, state.mergeSummons);
  if (lanes.length === 0) {
    return `
      <div class="skill-gantt" data-skill-gantt="${kind}">
        <div class="gantt-empty mono">技能开启轴 // 暂无技能开启区间记录</div>
      </div>`;
  }

  return `
    <div class="skill-gantt" data-skill-gantt="${kind}">
      <div class="gantt-head">
        <div class="gantt-head-lbl">技能开启轴 (${lanes.length})</div>
        <div class="gantt-ticks mono">
          <span>${fmtTime(t0)}</span>
          <span>${fmtTime(t0 + span * 0.25)}</span>
          <span>${fmtTime(t0 + span * 0.5)}</span>
          <span>${fmtTime(t0 + span * 0.75)}</span>
          <span>${fmtTime(t1)}</span>
        </div>
        <div class="gantt-sum mono">技伤</div>
      </div>
      ${lanes.map((lane) => {
        const [c1, c2] = hashColors(lane.colorSeed);
        const bars = lane.windows.map((w) => {
          const dur = Math.max(0.1, w.end_sec - w.start_sec);
          const leftPct = Math.max(0, Math.min(99, ((w.start_sec - t0) / span) * 100));
          const widthPct = Math.max(1.4, Math.min(100 - leftPct, ((w.end_sec - w.start_sec) / span) * 100));
          const lbl = `${dur.toFixed(1)}s${w.dmg > 0 ? ` · ${fmtCompact(w.dmg)}` : ""}`;
          const tip = `${lane.name} | ${fmtTPlus(w.start_sec)} ~ ${fmtTPlus(w.end_sec)} (${dur.toFixed(1)}s) | 技能伤害 ${fmtCompact(w.dmg)}${w.active ? " [生效中]" : ""}`;
          return `<div class="gantt-bar mono ${w.active ? "is-active" : ""}" style="--gb-c1:${c1};--gb-c2:${c2};left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%" title="${esc(tip)}">${esc(lbl)}</div>`;
        }).join("");
        return `
          <div class="gantt-lane">
            <div class="gantt-op" title="${esc(lane.name)}">
              <span class="gantt-op-dot" style="background:${c2}"></span>
              ${lane.is_token ? `<span class="tok-tag">召</span>` : ""}
              <span>${esc(lane.name)}</span>
            </div>
            <div class="gantt-track">
              <span class="gantt-grid-line" style="left:25%"></span>
              <span class="gantt-grid-line" style="left:50%"></span>
              <span class="gantt-grid-line" style="left:75%"></span>
              <div class="gantt-cursor" data-gantt-cursor="${kind}" style="display:none"></div>
              ${bars}
            </div>
            <div class="gantt-sum mono">${lane.totalDmg > 0 ? fmtCompact(lane.totalDmg) : `${lane.windows.length}次`}</div>
          </div>`;
      }).join("")}
    </div>`;
}

function renderTimelineStaticReadout(snap) {
  const pts = Array.isArray(snap && snap.timeline) ? snap.timeline : [];
  if (!pts.length) return "";
  const last = pts[pts.length - 1];
  return `${fmtTPlus(last.t)} · 5s <b>${fmtCompact(last.dps5 || 0)}/s</b> · 均 <b>${fmtCompact(last.dps || 0)}/s</b> · HPS <b>${fmtCompact(last.hps5 || 0)}/s</b> · 敌 <b>${safeInt(last.enemies, 0)}</b>`;
}

function renderTimelineReplayBlock(snap, kind = "live", compact = false) {
  const pts = Array.isArray(snap && snap.timeline) ? snap.timeline : [];
  if (pts.length < 2) {
    return `<div class="empty-state" style="padding:${compact ? 14 : 36}px 8px">等待 1Hz 战斗时间轴采样...</div>`;
  }
  const H = compact ? 84 : kind === "hist" ? 176 : 156;
  const s = state.chartSeries;

  return `
    <div class="timeline-replay-wrap" data-timeline-wrap="${kind}">
      ${!compact ? `
        <div class="timeline-toolbar">
          <div class="series-toggles">
            <button type="button" class="series-pill ${s.dps5 ? "on" : ""}" data-toggle-series="dps5">
              <span class="s-dot" style="background:var(--accent);color:var(--accent)"></span>5s 瞬时 DPS
            </button>
            <button type="button" class="series-pill ${s.dps ? "on" : ""}" data-toggle-series="dps">
              <span class="s-dot" style="background:var(--accent-2);color:var(--accent-2)"></span>全场均伤 DPS
            </button>
            <button type="button" class="series-pill ${s.hps5 ? "on" : ""}" data-toggle-series="hps5">
              <span class="s-dot" style="background:var(--heal);color:var(--heal)"></span>5s HPS
            </button>
            <button type="button" class="series-pill ${s.enemies ? "on" : ""}" data-toggle-series="enemies">
              <span class="s-dot" style="background:var(--warn);color:var(--warn)"></span>在场敌数
            </button>
          </div>
          <div class="timeline-static-readout mono" data-timeline-static="${kind}">${renderTimelineStaticReadout(snap)}</div>
        </div>
      ` : ""}
      <div class="timeline-stage" style="height:${H}px">
        <canvas class="timeline-canvas" data-timeline-canvas="${kind}" data-compact="${compact ? "1" : "0"}"></canvas>
        <div class="timeline-hud-float mono" data-timeline-hud="${kind}" style="display:none"></div>
      </div>
      ${!compact ? renderSkillGanttTrack(snap, kind) : ""}
    </div>`;
}

function getSnapForChartKind(kind) {
  if (kind === "hist") return state.selectedHistDoc;
  return getActiveSnap();
}

function drawTimelineCanvas(canvas, snap, kind) {
  if (!canvas || !snap) return;
  const pts = Array.isArray(snap.timeline) ? snap.timeline : [];
  if (pts.length < 2) return;

  const compact = canvas.dataset.compact === "1";
  const rect = canvas.getBoundingClientRect();
  const W = Math.max(120, Math.round(rect.width || (compact ? 290 : 640)));
  const H = Math.max(60, Math.round(rect.height || (compact ? 84 : 164)));
  const dpr = Math.min(2.5, window.devicePixelRatio || 1);
  const bw = Math.round(W * dpr);
  const bh = Math.round(H * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, W, H);

  const cs = getComputedStyle(document.documentElement);
  const colAccent = cs.getPropertyValue("--accent").trim() || "#38bdf8";
  const colAccent2 = cs.getPropertyValue("--accent-2").trim() || "#818cf8";
  const colHeal = cs.getPropertyValue("--heal").trim() || "#34d399";
  const colWarn = cs.getPropertyValue("--warn").trim() || "#fbbf24";
  const colTaken = cs.getPropertyValue("--taken").trim() || "#ef4444";
  const colSub = cs.getPropertyValue("--text-sub").trim() || "#94a3b8";
  const colDim = cs.getPropertyValue("--text-dim").trim() || "#64748b";

  const padL = compact ? 8 : GANTT_PAD_L;
  const padR = compact ? 8 : GANTT_PAD_R;
  const padT = compact ? 10 : 14;
  const padB = compact ? 10 : 20;
  const plotW = Math.max(20, W - padL - padR);
  const plotH = Math.max(20, H - padT - padB);

  const { t0, t1, wins } = getTimelineBounds(snap);
  const span = Math.max(1, t1 - t0);
  const s = state.chartSeries;
  const showTaken = kind !== "hist" && state.category === "taken";

  let maxRate = 10;
  let maxEnemies = 1;
  for (const p of pts) {
    if (compact) {
      const k = state.category === "healing" ? "hps5" : state.category === "taken" ? "dtps5" : "dps5";
      maxRate = Math.max(maxRate, Number(p[k]) || 0, state.category === "damage" ? (Number(p.dps) || 0) : 0);
    } else {
      if (s.dps5) maxRate = Math.max(maxRate, Number(p.dps5) || 0);
      if (s.dps) maxRate = Math.max(maxRate, Number(p.dps) || 0);
      if (s.hps5) maxRate = Math.max(maxRate, Number(p.hps5) || 0);
      if (showTaken) maxRate = Math.max(maxRate, Number(p.dtps5) || 0);
    }
    maxEnemies = Math.max(maxEnemies, safeInt(p.enemies, 0));
  }
  maxRate *= 1.14;
  maxEnemies = Math.max(2, Math.ceil(maxEnemies * 1.15));

  const px = (t) => padL + Math.max(0, Math.min(1, ((Number(t) || 0) - t0) / span)) * plotW;
  const pyRate = (v) => padT + plotH - (Math.max(0, Math.min(maxRate, Number(v) || 0)) / maxRate) * plotH;
  const pyEnemy = (v) => padT + plotH - (Math.max(0, Math.min(maxEnemies, Number(v) || 0)) / maxEnemies) * plotH;

  // 1. Subtle background skill-window glow bands
  if (!compact) {
    if (wins.length > 0) {
      ctx.fillStyle = "rgba(56, 189, 248, 0.045)";
      for (const w of wins) {
        if (w.is_token && state.mergeSummons) continue;
        const x1 = px(w.start_sec);
        const x2 = Math.max(x1 + 1.5, px(w.end_sec));
        ctx.fillRect(x1, padT, x2 - x1, plotH);
      }
    } else {
      ctx.fillStyle = "rgba(56, 189, 248, 0.05)";
      for (let i = 0; i < pts.length; i++) {
        if (safeInt(pts[i].active_skills, 0) > 0) {
          const x1 = px(pts[i].t);
          const x2 = i + 1 < pts.length ? px(pts[i + 1].t) : x1 + plotW / pts.length;
          ctx.fillRect(x1, padT, Math.max(1.5, x2 - x1), plotH);
        }
      }
    }
  }

  // 2. Grid lines & Left/Right Y-axis labels
  ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
  ctx.lineWidth = 1;
  const ySteps = compact ? [0.5, 1.0] : [0, 0.5, 1.0];
  for (const r of ySteps) {
    const gy = padT + plotH * r;
    ctx.beginPath();
    if (r > 0 && r < 1) ctx.setLineDash([3, 4]);
    else ctx.setLineDash([]);
    ctx.moveTo(padL, gy);
    ctx.lineTo(padL + plotW, gy);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  if (!compact) {
    // Plot left/right boundary lines aligned with Skill Gantt
    ctx.strokeStyle = "rgba(148, 163, 184, 0.22)";
    ctx.beginPath();
    ctx.moveTo(padL, padT);
    ctx.lineTo(padL, padT + plotH);
    ctx.moveTo(padL + plotW, padT);
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.stroke();

    ctx.font = "10px Consolas, monospace";
    ctx.fillStyle = colSub;
    ctx.textAlign = "right";
    ctx.fillText(`${fmtCompact(maxRate / 1.14)}/s`, padL - 6, padT + 8);
    ctx.fillStyle = colDim;
    ctx.fillText(`${fmtCompact((maxRate / 1.14) * 0.5)}/s`, padL - 6, padT + plotH * 0.5 + 3);
    ctx.fillText("0/s", padL - 6, padT + plotH);

    if (s.enemies) {
      ctx.textAlign = "left";
      ctx.fillStyle = colWarn;
      ctx.fillText(`${maxEnemies}敌`, padL + plotW + 6, padT + 8);
      ctx.fillStyle = colDim;
      ctx.fillText(`${Math.round(maxEnemies * 0.5)}`, padL + plotW + 6, padT + plotH * 0.5 + 3);
      ctx.fillText("0", padL + plotW + 6, padT + plotH);
    }

    // Time X-axis labels
    ctx.fillStyle = colDim;
    ctx.textAlign = "left";
    ctx.fillText(fmtTPlus(t0), padL, H - 5);
    ctx.textAlign = "center";
    ctx.fillText(fmtTPlus(t0 + span * 0.5), padL + plotW * 0.5, H - 5);
    ctx.textAlign = "right";
    ctx.fillText(fmtTPlus(t1), padL + plotW, H - 5);
  }

  // Helper to stroke smooth polyline + optional gradient fill
  const drawSeries = (key, stroke, width, dash, fillAlpha, yFn) => {
    if (pts.length < 2) return;
    if (fillAlpha > 0) {
      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, stroke);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      ctx.save();
      ctx.globalAlpha = fillAlpha;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(px(pts[0].t), padT + plotH);
      for (let i = 0; i < pts.length; i++) {
        ctx.lineTo(px(pts[i].t), yFn(pts[i][key]));
      }
      ctx.lineTo(px(pts[pts.length - 1].t), padT + plotH);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.save();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = width;
    ctx.lineJoin = "round";
    ctx.setLineDash(dash || []);
    ctx.beginPath();
    for (let i = 0; i < pts.length; i++) {
      const x = px(pts[i].t);
      const y = yFn(pts[i][key]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  };

  if (compact) {
    const k = state.category === "healing" ? "hps5" : state.category === "taken" ? "dtps5" : "dps5";
    const col = state.category === "healing" ? colHeal : state.category === "taken" ? colTaken : colAccent;
    if (state.category === "damage") drawSeries("dps", colAccent2, 1.2, [4, 3], 0, pyRate);
    drawSeries(k, col, 1.9, [], 0.24, pyRate);
  } else {
    // Live Enemy Count step-curve (Right Y-axis)
    if (s.enemies) {
      ctx.save();
      ctx.strokeStyle = colWarn;
      ctx.globalAlpha = 0.72;
      ctx.lineWidth = 1.35;
      ctx.beginPath();
      for (let i = 0; i < pts.length; i++) {
        const x = px(pts[i].t);
        const y = pyEnemy(pts[i].enemies);
        if (i === 0) ctx.moveTo(x, y);
        else {
          ctx.lineTo(x, pyEnemy(pts[i - 1].enemies));
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
    if (s.hps5) drawSeries("hps5", colHeal, 1.5, [], 0.08, pyRate);
    if (showTaken) drawSeries("dtps5", colTaken, 1.5, [2, 2], 0, pyRate);
    if (s.dps) drawSeries("dps", colAccent2, 1.6, [5, 3], 0, pyRate);
    if (s.dps5) drawSeries("dps5", colAccent, 2.1, [], 0.25, pyRate);
  }

  // 4. Hover crosshair + active point markers
  const hoverIdx = state.hoverChartByKind[kind];
  if (hoverIdx != null && pts[hoverIdx]) {
    const hp = pts[hoverIdx];
    const hx = px(hp.t);
    ctx.save();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
    ctx.lineWidth = 1.1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(hx, padT);
    ctx.lineTo(hx, padT + plotH);
    ctx.stroke();
    ctx.setLineDash([]);

    const dot = (y, col) => {
      ctx.fillStyle = col;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.arc(hx, y, 3.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    };
    if (compact) {
      const k = state.category === "healing" ? "hps5" : state.category === "taken" ? "dtps5" : "dps5";
      const col = state.category === "healing" ? colHeal : state.category === "taken" ? colTaken : colAccent;
      dot(pyRate(hp[k]), col);
    } else {
      if (s.enemies) dot(pyEnemy(hp.enemies), colWarn);
      if (s.hps5) dot(pyRate(hp.hps5), colHeal);
      if (s.dps) dot(pyRate(hp.dps), colAccent2);
      if (s.dps5) dot(pyRate(hp.dps5), colAccent);
    }
    ctx.restore();
  }

  ctx.restore();
}

function updateTimelineHoverDom(kind) {
  const wrap = document.querySelector(`[data-timeline-wrap="${kind}"]`);
  if (!wrap) return;
  const snap = getSnapForChartKind(kind);
  const canvas = wrap.querySelector(`[data-timeline-canvas="${kind}"]`);
  if (canvas && snap) drawTimelineCanvas(canvas, snap, kind);

  const staticEl = wrap.querySelector(`[data-timeline-static="${kind}"]`);
  if (staticEl && snap) staticEl.innerHTML = renderTimelineStaticReadout(snap);

  const hudEl = wrap.querySelector(`[data-timeline-hud="${kind}"]`);
  const cursors = wrap.querySelectorAll(`[data-gantt-cursor="${kind}"]`);
  const pts = Array.isArray(snap && snap.timeline) ? snap.timeline : [];
  const idx = state.hoverChartByKind[kind];

  if (idx == null || !pts[idx]) {
    if (hudEl) hudEl.style.display = "none";
    cursors.forEach((c) => { c.style.display = "none"; });
    return;
  }

  const pt = pts[idx];
  const { t0, t1 } = getTimelineBounds(snap);
  const span = Math.max(1, t1 - t0);
  const ratio = Math.max(0, Math.min(1, ((Number(pt.t) || 0) - t0) / span));

  cursors.forEach((c) => {
    c.style.display = "block";
    c.style.left = `${(ratio * 100).toFixed(2)}%`;
  });

  if (hudEl) {
    const compact = canvas && canvas.dataset.compact === "1";
    const activeOps = getActiveSkillsAtTime(snap, Number(pt.t) || 0, state.mergeSummons);
    const skillCountFallback = safeInt(pt.active_skills, 0);
    const skillLine = activeOps.length > 0
      ? `技能开启: ${esc(activeOps.join(" · "))}`
      : skillCountFallback > 0
        ? `技能开启: ${skillCountFallback} 名干员生效中`
        : "技能开启: 无";

    if (compact) {
      hudEl.innerHTML = `${fmtTPlus(pt.t)} · 5s <b>${fmtCompact(pt.dps5 || 0)}/s</b> · 敌 <b>${safeInt(pt.enemies, 0)}</b>`;
      hudEl.style.left = "8px";
      hudEl.style.minWidth = "auto";
    } else {
      hudEl.innerHTML = `
        <div class="timeline-hud-head">
          <span class="timeline-hud-t">${fmtTPlus(pt.t)}</span>
          <span style="color:var(--text-sub)">在场敌数 <b style="color:var(--warn)">${safeInt(pt.enemies, 0)}</b></span>
        </div>
        <div class="timeline-hud-grid">
          <span>5s DPS <b style="color:var(--accent)">${fmtCompact(pt.dps5 || 0)}/s</b></span>
          <span>全场均伤 <b style="color:var(--accent-2)">${fmtCompact(pt.dps || 0)}/s</b></span>
          <span>HPS <b style="color:var(--heal)">${fmtCompact(pt.hps5 || 0)}/s</b></span>
          <span>承伤 <b style="color:var(--taken)">${fmtCompact(pt.dtps5 || 0)}/s</b></span>
        </div>
        <div class="timeline-hud-skills">${skillLine}</div>`;
      const stageW = wrap.clientWidth || 640;
      const plotW = Math.max(60, stageW - GANTT_PAD_L - GANTT_PAD_R);
      const hx = GANTT_PAD_L + ratio * plotW;
      const boxW = 248;
      const leftPx = hx + 14 + boxW > stageW - 10 ? Math.max(8, hx - boxW - 14) : hx + 14;
      hudEl.style.left = `${Math.round(leftPx)}px`;
    }
    hudEl.style.display = "block";
  }
}

function syncAllTimelineCanvases() {
  for (const kind of ["live", "hist", "rail"]) {
    if (document.querySelector(`[data-timeline-wrap="${kind}"]`)) {
      updateTimelineHoverDom(kind);
    }
  }
}

// ==================== 4-TYPE DAMAGE COMPOSITION & EFFECTIVE/OVERKILL ====================
function computeDamageComposition(snap) {
  const srcs = Array.isArray(snap && snap.sources) ? snap.sources : [];
  let phys = 0, arts = 0, trueDmg = 0, elem = 0, eff = 0, ovk = 0, skillDmg = 0;
  for (const s of srcs) {
    phys += Number(s.phys) || 0;
    arts += Number(s.arts) || 0;
    trueDmg += Number(s.true_dmg) || 0;
    elem += Number(s.elem) || 0;
    eff += Number(s.eff_dmg) || 0;
    ovk += Number(s.overkill) || 0;
    skillDmg += Number(s.skill_dmg) || 0;
  }
  const team = (snap && snap.team) || {};
  const total = Math.max(0, phys + arts + trueDmg + elem) || Number(team.total_dmg) || 0;
  if (eff <= 0 && Number(team.total_eff_dmg) > 0) eff = Number(team.total_eff_dmg);
  if (ovk <= 0 && Number(team.total_overkill) > 0) ovk = Number(team.total_overkill);
  if (eff <= 0 && total > 0 && ovk === 0) eff = total;
  return { phys, arts, trueDmg, elem, total, eff, ovk, skillDmg };
}

function renderDamageCompositionPanel(snap) {
  const c = computeDamageComposition(snap);
  const denom = Math.max(0.001, c.total);
  const pPhys = (c.phys / denom) * 100;
  const pArts = (c.arts / denom) * 100;
  const pTrue = (c.trueDmg / denom) * 100;
  const pElem = (c.elem / denom) * 100;

  const eoDenom = Math.max(0.001, c.eff + c.ovk || c.total);
  const pEff = Math.min(100, Math.max(0, (c.eff / eoDenom) * 100));
  const pOvk = Math.min(100 - pEff, Math.max(0, (c.ovk / eoDenom) * 100));
  const pSkill = c.total > 0 ? Math.min(100, (c.skillDmg / c.total) * 100) : 0;

  return `
    <div class="comp-panel">
      <div>
        <div class="comp-block-title">
          <span>团队四类伤害构成</span>
          <span class="mono">总伤害 ${fmtCompact(c.total)}</span>
        </div>
        <div class="comp-bar-lg">
          ${pPhys > 0.1 ? `<div class="bar-seg phys" style="width:${pPhys.toFixed(2)}%" title="物理 ${fmtCompact(c.phys)} (${pPhys.toFixed(1)}%)"></div>` : ""}
          ${pArts > 0.1 ? `<div class="bar-seg arts" style="width:${pArts.toFixed(2)}%" title="法术 ${fmtCompact(c.arts)} (${pArts.toFixed(1)}%)"></div>` : ""}
          ${pTrue > 0.1 ? `<div class="bar-seg true" style="width:${pTrue.toFixed(2)}%" title="真伤 ${fmtCompact(c.trueDmg)} (${pTrue.toFixed(1)}%)"></div>` : ""}
          ${pElem > 0.1 ? `<div class="bar-seg elem" style="width:${pElem.toFixed(2)}%" title="元素 ${fmtCompact(c.elem)} (${pElem.toFixed(1)}%)"></div>` : ""}
        </div>
        <div class="comp-chips mono">
          <div class="comp-chip">
            <div class="comp-chip-head"><i class="swatch" style="background:var(--phys)"></i>物理</div>
            <div class="comp-chip-val">${fmtCompact(c.phys)} <span style="color:var(--text-dim)">${pPhys.toFixed(0)}%</span></div>
          </div>
          <div class="comp-chip">
            <div class="comp-chip-head"><i class="swatch" style="background:var(--arts)"></i>法术</div>
            <div class="comp-chip-val">${fmtCompact(c.arts)} <span style="color:var(--text-dim)">${pArts.toFixed(0)}%</span></div>
          </div>
          <div class="comp-chip">
            <div class="comp-chip-head"><i class="swatch" style="background:var(--true)"></i>真伤</div>
            <div class="comp-chip-val">${fmtCompact(c.trueDmg)} <span style="color:var(--text-dim)">${pTrue.toFixed(0)}%</span></div>
          </div>
          <div class="comp-chip">
            <div class="comp-chip-head"><i class="swatch" style="background:var(--elem)"></i>元素</div>
            <div class="comp-chip-val">${fmtCompact(c.elem)} <span style="color:var(--text-dim)">${pElem.toFixed(0)}%</span></div>
          </div>
        </div>
      </div>

      <div>
        <div class="comp-block-title">
          <span>有效伤害 vs 斩杀溢出比</span>
          <span class="mono" style="color:var(--accent)">技能期占比 ${pSkill.toFixed(1)}%</span>
        </div>
        <div class="comp-bar-lg">
          <div class="eff-bar-seg" style="width:${pEff.toFixed(2)}%" title="有效伤害 ${fmtCompact(c.eff)} (${pEff.toFixed(1)}%)"></div>
          <div class="ovk-bar-seg" style="width:${pOvk.toFixed(2)}%" title="溢出伤害 ${fmtCompact(c.ovk)} (${pOvk.toFixed(1)}%)"></div>
        </div>
        <div class="eff-metrics-row mono">
          <span><i class="swatch" style="background:var(--ok);margin-right:4px"></i>有效 <b>${fmtCompact(c.eff)}</b> (${pEff.toFixed(1)}%)</span>
          <span><i class="swatch" style="background:var(--bad);margin-right:4px"></i>溢出 <b>${fmtCompact(c.ovk)}</b> (${pOvk.toFixed(1)}%)</span>
        </div>
        <div class="mono" style="font-size:10px;color:var(--text-dim);margin-top:6px">
          技能期总伤 ${fmtCompact(c.skillDmg)} · 平A/被动 ${fmtCompact(Math.max(0, c.total - c.skillDmg))}
        </div>
      </div>
    </div>`;
}

function renderOpCompositionLine(op) {
  if (op.total_dmg <= 0.01) {
    return `<div class="op-comp-line mono"><span>治疗 ${fmtCompact(op.heal)} · 承伤 ${fmtCompact(op.taken)}</span><span>命中 ${safeInt(op.hits, 0)}</span></div>`;
  }
  const td = op.total_dmg;
  const parts = [
    ["物", op.phys, "var(--phys)"],
    ["法", op.arts, "var(--arts)"],
    ["真", op.true_dmg, "var(--true)"],
    ["元", op.elem, "var(--elem)"],
  ].filter((p) => p[1] / td >= 0.005);
  const eoSum = Math.max(0.01, op.eff_dmg + op.overkill || td);
  const effPct = Math.min(100, (op.eff_dmg / eoSum) * 100);
  const ovkPct = Math.max(0, (op.overkill / eoSum) * 100);
  const skPct = Math.min(100, (op.skill_dmg / td) * 100);

  return `
    <div class="op-comp-line mono">
      <span class="op-type-pills">
        ${parts.map(([lbl, val, col]) => `<span style="color:${col}">${lbl} ${Math.round((val / td) * 100)}%</span>`).join("")}
        ${skPct > 0.5 ? `<span style="color:var(--text-sub)">· 技 ${Math.round(skPct)}%</span>` : ""}
      </span>
      <span class="op-eff-pill">有效 ${effPct.toFixed(0)}%${ovkPct >= 0.5 ? ` · 溢 ${ovkPct.toFixed(0)}%` : ""}</span>
    </div>`;
}

function renderDonut(op) {
  const total = Math.max(0.001, op.total_dmg);
  const segs = [
    { v: op.phys, c: "var(--phys)" },
    { v: op.arts, c: "var(--arts)" },
    { v: op.true_dmg, c: "var(--true)" },
    { v: op.elem, c: "var(--elem)" },
  ].filter((s) => s.v > 0.01);
  const R = 30, C = 2 * Math.PI * R;
  let offset = 0;
  const arcs = segs.map((s) => {
    const len = (s.v / total) * C;
    const html = `<circle cx="39" cy="39" r="${R}" fill="none" stroke="${s.c}" stroke-width="8" stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 39 39)"/>`;
    offset += len;
    return html;
  }).join("");
  return `
    <svg class="donut-wrap" viewBox="0 0 78 78">
      <circle cx="39" cy="39" r="${R}" fill="none" stroke="rgba(148,163,184,0.14)" stroke-width="8"/>
      ${arcs}
      <text x="39" y="38" text-anchor="middle" fill="var(--text)" font-size="11" font-weight="700" class="mono">${fmtCompact(op.total_dmg)}</text>
      <text x="39" y="50" text-anchor="middle" fill="var(--text-dim)" font-size="9">总伤</text>
    </svg>`;
}

function renderStackedBar(op, barRatio, category) {
  const pctW = Math.max(0, Math.min(100, barRatio * 100));
  if (category === "damage" && op.total_dmg > 0.001) {
    const td = op.total_dmg;
    const wPhys = (op.phys / td) * pctW;
    const wArts = (op.arts / td) * pctW;
    const wTrue = (op.true_dmg / td) * pctW;
    const wElem = (op.elem / td) * pctW;
    return `<div class="bar-track">
      ${wPhys > 0.2 ? `<div class="bar-seg phys" style="width:${wPhys.toFixed(2)}%"></div>` : ""}
      ${wArts > 0.2 ? `<div class="bar-seg arts" style="width:${wArts.toFixed(2)}%"></div>` : ""}
      ${wTrue > 0.2 ? `<div class="bar-seg true" style="width:${wTrue.toFixed(2)}%"></div>` : ""}
      ${wElem > 0.2 ? `<div class="bar-seg elem" style="width:${wElem.toFixed(2)}%"></div>` : ""}
    </div>`;
  }
  const cls = category === "healing" ? "heal" : "taken";
  return `<div class="bar-track"><div class="bar-seg ${cls}" style="width:${pctW.toFixed(2)}%"></div></div>`;
}

// ==================== PNG BATTLE REPORT CARD EXPORT ====================
function exportReportPng(snap) {
  if (!snap) return;
  const { rows, teamPrimary } = computeRows(snap, "damage", "full", state.mergeSummons);
  const top = rows.slice(0, 12);
  const W = 820;
  const H = 185 + Math.max(1, top.length) * 40 + 48;
  const canvas = document.createElement("canvas");
  canvas.width = W * 2;
  canvas.height = H * 2;
  const ctx = canvas.getContext("2d");
  ctx.scale(2, 2);

  const cs = getComputedStyle(document.documentElement);
  const bg = cs.getPropertyValue("--bg").trim() || "#0a0e16";
  const card = cs.getPropertyValue("--bg-card-solid").trim() || "#121a2a";
  const accent = cs.getPropertyValue("--accent").trim() || "#38bdf8";
  const text = cs.getPropertyValue("--text").trim() || "#e6edf7";
  const sub = cs.getPropertyValue("--text-sub").trim() || "#94a3b8";

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = card;
  ctx.strokeStyle = "rgba(148,163,184,0.22)";
  ctx.lineWidth = 1;
  ctx.fillRect(18, 18, W - 36, H - 36);
  ctx.strokeRect(18, 18, W - 36, H - 36);

  // Header accent stripe
  ctx.fillStyle = accent;
  ctx.fillRect(18, 18, 5, 74);

  ctx.fillStyle = text;
  ctx.font = "bold 20px 'Microsoft YaHei UI', sans-serif";
  ctx.fillText(`ArknightsCS 战斗战报  //  ${snap.stage_id || "unknown_stage"}`, 36, 50);

  ctx.fillStyle = sub;
  ctx.font = "13px 'Microsoft YaHei UI', sans-serif";
  const t = snap.team || {};
  ctx.fillText(
    `耗时 ${fmtTime(snap.duration_sec)}  ·  团队总伤 ${fmtCompact(t.total_dmg)}  ·  全场 DPS ${fmtCompact(t.dps_full)}/s  ·  总治疗 ${fmtCompact(t.total_heal)}  ·  模式: ${snap.mode === "standalone" ? "官服 Standalone" : "私服 Full"}`,
    36, 76
  );

  ctx.strokeStyle = "rgba(148,163,184,0.16)";
  ctx.beginPath();
  ctx.moveTo(32, 104);
  ctx.lineTo(W - 32, 104);
  ctx.stroke();

  const maxTot = Math.max(1, ...top.map((r) => r.primary_total));
  const barX = 210, barW = 355;

  top.forEach((op, idx) => {
    const y = 122 + idx * 40;
    ctx.fillStyle = idx < 3 ? accent : sub;
    ctx.font = "bold 13px Consolas, monospace";
    ctx.fillText(`#${idx + 1}`, 34, y + 20);

    ctx.fillStyle = text;
    ctx.font = "bold 14px 'Microsoft YaHei UI', sans-serif";
    const nm = (op.is_token ? "[召] " : "") + op.display_name;
    ctx.fillText(nm.slice(0, 10), 68, y + 20);

    ctx.fillStyle = "rgba(15,23,42,0.75)";
    ctx.fillRect(barX, y + 8, barW, 16);

    const fullW = (op.primary_total / maxTot) * barW;
    let cx = barX;
    const parts = [
      [op.phys, cs.getPropertyValue("--phys").trim() || "#f97316"],
      [op.arts, cs.getPropertyValue("--arts").trim() || "#38bdf8"],
      [op.true_dmg, cs.getPropertyValue("--true").trim() || "#facc15"],
      [op.elem, cs.getPropertyValue("--elem").trim() || "#a855f7"],
    ];
    for (const [pv, pc] of parts) {
      if (pv <= 0.01) continue;
      const w = (pv / Math.max(1, op.total_dmg)) * fullW;
      ctx.fillStyle = pc;
      ctx.fillRect(cx, y + 8, Math.max(1, w), 16);
      cx += w;
    }

    const share = teamPrimary > 0 ? ((op.primary_total / teamPrimary) * 100).toFixed(1) : "0.0";
    ctx.fillStyle = text;
    ctx.font = "bold 13px Consolas, monospace";
    ctx.textAlign = "right";
    ctx.fillText(`${fmtCompact(op.primary_rate)}/s`, 650, y + 20);
    ctx.fillStyle = sub;
    ctx.fillText(`${fmtCompact(op.primary_total)}`, 725, y + 20);
    ctx.fillText(`${share}%`, 782, y + 20);
    ctx.textAlign = "left";
  });

  ctx.fillStyle = sub;
  ctx.font = "11px 'Microsoft YaHei UI', sans-serif";
  ctx.fillText("Generated by ArknightsCS PRTS Tactical Console (Game-Clock Verified)", 34, H - 30);

  const link = document.createElement("a");
  link.download = `arknights_report_${(snap.stage_id || "battle").replace(/[^a-zA-Z0-9_-]/g, "_")}.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
  toast("已导出战绩长图 PNG");
}

// ==================== SHARED FILTER BAR ====================
function renderFilterPills(compact = false) {
  return `
    <div style="display:flex;align-items:center;gap:${compact ? 4 : 8}px;flex-wrap:wrap">
      <div class="pill-group">
        <button data-set-cat="damage" class="${state.category === "damage" ? "active" : ""}">伤害</button>
        <button data-set-cat="healing" class="${state.category === "healing" ? "active" : ""}">治疗</button>
        <button data-set-cat="taken" class="${state.category === "taken" ? "active" : ""}">承伤</button>
      </div>
      <div class="pill-group">
        <button data-set-rate="full" class="${state.rateMode === "full" ? "active" : ""}">全场</button>
        <button data-set-rate="active" class="${state.rateMode === "active" ? "active" : ""}">在场</button>
        <button data-set-rate="recent5s" class="${state.rateMode === "recent5s" ? "active" : ""}">近5秒</button>
      </div>
      <button class="btn xs ${state.mergeSummons ? "active" : ""}" data-toggle-summons="1" title="切换召唤物自动并入本体或单独一行">
        ${state.mergeSummons ? "合召唤" : "拆召唤"}
      </button>
    </div>`;
}

function getActiveSnap() {
  if (state.demoMode) return buildDemoSnapshot();
  return state.snapshot;
}

function getEffectiveStatus(snap) {
  if (state.demoMode) {
    const inBattle = Boolean(snap && snap.in_battle);
    const isPaused = Boolean(snap && snap.is_paused);
    return {
      offline: false,
      inBattle,
      isPaused,
      cls: !inBattle ? "dim" : isPaused ? "warn" : "ok",
      consoleTxt: !inBattle ? "待命 / 结算" : isPaused ? "已暂停" : "战斗中",
      hudTxt: !inBattle ? "结算" : isPaused ? "暂停" : "战斗中",
    };
  }
  if (!state.connected || state.stale) {
    return {
      offline: true,
      inBattle: false,
      isPaused: false,
      cls: "bad",
      consoleTxt: state.snapshot ? "连接断开 · 数据已过期" : "未连接",
      hudTxt: "离线",
    };
  }
  const inBattle = Boolean(snap && snap.in_battle);
  const isPaused = Boolean(snap && snap.is_paused);
  return {
    offline: false,
    inBattle,
    isPaused,
    cls: !inBattle ? "dim" : isPaused ? "warn" : "ok",
    consoleTxt: !inBattle ? "待命 / 结算" : isPaused ? "已暂停" : "战斗中",
    hudTxt: !inBattle ? "结算" : isPaused ? "暂停" : "战斗中",
  };
}

// ==================== CONSOLE VIEW ====================
function renderConsoleTopbar(snap) {
  const isStandalone = !snap || snap.mode === "standalone";
  const st = getEffectiveStatus(snap);
  const safeAdminUrl = sanitizeLoopbackOrigin(state.adminUrl);

  return `
      <div class="brand">
        <div class="brand-mark">
          <svg width="16" height="16" viewBox="0 0 32 32"><path fill="currentColor" d="M16 2L3 28h6.2l6.8-13.6L22.8 28H29L16 2zm0 16.2L12.6 25h6.8L16 18.2z"/></svg>
        </div>
        <div>
          <div class="brand-title">ArknightsCS PRTS 战况台</div>
          <div class="brand-sub">Official Standalone &amp; Private Server Telemetry</div>
        </div>
      </div>

      <div class="topbar-mid">
        <span class="badge ${state.connected && !state.stale ? "ok" : "warn"}">
          <span class="dot ${state.connected && !state.stale ? "ok" : st.offline && !state.demoMode ? "bad" : "warn"}"></span>
          ${state.connected && !state.stale ? "桥接已连" : state.demoMode ? "预览数据" : state.snapshot ? "桥接断开" : "等待游戏"}
        </span>
        <span class="badge ${isStandalone ? "accent" : "ok"}">
          ${isStandalone ? "官服 Standalone" : "私服 Full"}
        </span>
        <span class="badge">
          <span class="dot ${st.cls}"></span>
          ${st.consoleTxt} · <span class="mono">${st.offline ? "--" : fmtTime(snap ? snap.duration_sec : 0)}</span>
        </span>
        ${snap && snap.stage_id && !st.offline ? `<span class="badge mono">${esc(snap.stage_id)}</span>` : ""}
      </div>

      <div class="topbar-right">
        <button class="btn sm ${state.demoMode ? "active" : ""}" data-action="toggle-demo">
          ${state.demoMode ? "退出预览" : "模拟预览"}
        </button>
        ${IS_COMPANION ? `
          <button class="btn sm" data-native="toggle_rail">侧边吸附</button>
          <button class="btn sm" data-native="toggle_hud">独立 HUD</button>
        ` : `
          <a class="btn sm" href="?view=rail" target="_blank" style="text-decoration:none">侧栏视图</a>
          <a class="btn sm" href="?view=hud" target="_blank" style="text-decoration:none">HUD 视图</a>
        `}
        ${state.adminOnline && safeAdminUrl ? `<a class="btn sm primary" href="${esc(safeAdminUrl)}" target="_blank" style="text-decoration:none">私服 Web-GM</a>` : ""}
      </div>`;
}

function renderConsoleNavbar() {
  return `
      <div class="nav-tabs">
        <button class="nav-tab ${state.tab === "live" ? "active" : ""}" data-tab="live">实时战况</button>
        <button class="nav-tab ${state.tab === "trainer" ? "active" : ""}" data-tab="trainer">战斗修改器</button>
        <button class="nav-tab ${state.tab === "history" ? "active" : ""}" data-tab="history">战绩复盘</button>
        <button class="nav-tab ${state.tab === "settings" ? "active" : ""}" data-tab="settings">外观与小窗</button>
      </div>
      <div style="display:flex;align-items:center;gap:8px">
        <span class="badge accent" data-slot="toast" style="${state.lastToast ? "" : "display:none"}">${esc(state.lastToast)}</span>
        <div class="pill-group">
          <button data-set-theme="rhodes" class="${state.theme === "rhodes" ? "active" : ""}">罗德岛</button>
          <button data-set-theme="lonetrail" class="${state.theme === "lonetrail" ? "active" : ""}">孤星</button>
          <button data-set-theme="babel" class="${state.theme === "babel" ? "active" : ""}">巴别塔</button>
        </div>
      </div>`;
}

function renderLiveTab(snap, team) {
  const { rows, teamPrimary, teamRecentRate } = computeRows(snap, state.category, state.rateMode, state.mergeSummons);
  const ovkPct = team.total_dmg > 0 ? ((team.total_overkill / team.total_dmg) * 100).toFixed(1) : "0.0";
  const enemies = (snap && snap.enemies) || [];

  let sel = rows.find((r) => r.row_id === state.selectedRowId) || rows[0] || null;
  if (sel && state.selectedRowId !== sel.row_id && rows.length) state.selectedRowId = sel.row_id;

  const maxBar = Math.max(1, ...rows.map((r) => state.rateMode === "recent5s" ? r.primary_rate : r.primary_total));
  const shareDenom = state.rateMode === "recent5s" ? Math.max(0.01, teamRecentRate) : Math.max(0.01, teamPrimary);

  return `
    <section class="kpi-grid">
      <div class="kpi-card" style="--kpi-accent:var(--accent)">
        <div class="kpi-label">团队近 5 秒 DPS</div>
        <div class="kpi-value mono">${fmtCompact(team.dps_5s)}<span style="font-size:12px;color:var(--text-sub)">/s</span></div>
        <div class="kpi-sub">近 5s 瞬时爆发口径</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:var(--accent-2)">
        <div class="kpi-label">全场平均 DPS</div>
        <div class="kpi-value mono">${fmtCompact(team.dps_full)}<span style="font-size:12px;color:var(--text-sub)">/s</span></div>
        <div class="kpi-sub">总伤害 ${fmtCompact(team.total_dmg)}</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:var(--phys)">
        <div class="kpi-label">有效伤害 / 溢出</div>
        <div class="kpi-value mono">${fmtCompact(team.total_eff_dmg)}</div>
        <div class="kpi-sub">溢出 ${fmtCompact(team.total_overkill)} (${ovkPct}%)</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:var(--heal)">
        <div class="kpi-label">团队总治疗</div>
        <div class="kpi-value mono">${fmtCompact(team.total_heal)}</div>
        <div class="kpi-sub">近 5s HPS ${fmtCompact(team.hps_5s)}/s</div>
      </div>
      <div class="kpi-card" style="--kpi-accent:var(--taken)">
        <div class="kpi-label">承伤 / 在场敌方</div>
        <div class="kpi-value mono">${fmtCompact(team.total_taken)}</div>
        <div class="kpi-sub">当前在场敌人 ${enemies.length} 名</div>
      </div>
    </section>

    <div class="combat-layout">
      <div class="stack-col">
        <section class="card">
          <div class="card-header">
            <div class="card-title">实时输出趋势（游戏逻辑时钟 · 暂停自动冻结）</div>
            <div style="display:flex;gap:6px">
              <button class="btn xs" data-action="reset-dps">清零本局</button>
              <button class="btn xs" data-action="export-live-png">导出战报图 PNG</button>
            </div>
          </div>
          <div class="card-body" style="padding:10px 12px" data-slot="live-chart">
            ${renderTimelineReplayBlock(snap, "live", false)}
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <div class="card-title">干员实战排行 (${rows.length})</div>
            ${renderFilterPills(false)}
          </div>
          <div class="card-body">
            ${rows.length === 0 ? `<div class="empty-state">进入战斗后将自动开始采集（支持官服 Standalone 与私服）。也可点击右上角「模拟预览」查看效果。</div>` : `
              ${renderDamageCompositionPanel(snap)}
              <div class="op-list">
                ${rows.map((op, i) => {
                  const [c1, c2] = hashColors(op.owner_id);
                  const initial = (op.display_name || "?").slice(0, 1);
                  const barVal = state.rateMode === "recent5s" ? op.primary_rate : op.primary_total;
                  const share = Math.min(100, Math.max(0, (barVal / shareDenom) * 100));
                  const skPct = op.total_dmg > 0 ? Math.round((op.skill_dmg / op.total_dmg) * 100) : 0;
                  return `
                  <div class="op-row ${sel && sel.row_id === op.row_id ? "selected" : ""}" data-select-row="${esc(op.row_id)}">
                    <div class="op-rank mono">#${i + 1}</div>
                    <div class="op-avatar" style="--av-c1:${c1};--av-c2:${c2}">${esc(initial)}</div>
                    <div class="op-name-cell">
                      <div class="op-name">
                        ${op.is_token ? `<span class="tok-tag">召</span>` : ""}
                        <span>${esc(op.display_name)}</span>
                      </div>
                      <div class="op-sub mono">
                        在场 ${op.active_sec.toFixed(0)}s${op.total_dmg > 0 ? ` · 技 ${skPct}%` : ""}${op.summons.length ? ` · +${op.summons.length}召` : ""}
                      </div>
                    </div>
                    <div class="op-bar-col">
                      ${renderStackedBar(op, barVal / maxBar, state.category)}
                      ${renderOpCompositionLine(op)}
                    </div>
                    <div class="op-metrics mono">
                      <span class="op-rate">${fmtCompact(op.primary_rate)}/s</span>
                      <span class="op-total">${fmtCompact(op.primary_total)}</span>
                      <span class="op-pct">${share.toFixed(0)}%</span>
                    </div>
                  </div>`;
                }).join("")}
              </div>
              <div class="legend">
                <span class="legend-item"><i class="swatch" style="background:var(--phys)"></i>物理</span>
                <span class="legend-item"><i class="swatch" style="background:var(--arts)"></i>法术</span>
                <span class="legend-item"><i class="swatch" style="background:var(--true)"></i>真伤</span>
                <span class="legend-item"><i class="swatch" style="background:var(--elem)"></i>元素</span>
                <span class="legend-item"><i class="swatch" style="background:var(--heal)"></i>治疗</span>
                <span class="legend-item"><i class="swatch" style="background:var(--taken)"></i>承伤</span>
                <span style="margin-left:auto">点击干员查看右侧明细</span>
              </div>
            `}
          </div>
        </section>
      </div>

      <div class="stack-col">
        <section class="card">
          <div class="card-header">
            <div class="card-title">干员详情检视</div>
            ${sel ? `<span class="badge mono">${esc(sel.source_id)}</span>` : ""}
          </div>
          <div class="card-body">
            ${!sel ? `<div class="empty-state">暂无选中干员</div>` : renderInspectorBody(sel, snap)}
          </div>
        </section>

        <section class="card">
          <div class="card-header">
            <div class="card-title">实时敌情 (${enemies.length})</div>
            <span class="badge mono">存活目标</span>
          </div>
          <div class="card-body">
            ${enemies.length === 0 ? `<div class="empty-state" style="padding:14px">当前无在场存活敌人</div>` : `
              <div class="enemy-list">
                ${enemies.map((e) => {
                  const pct = e.max_hp > 0 ? Math.min(100, Math.max(0, (e.hp / e.max_hp) * 100)) : 0;
                  return `
                  <div class="enemy-row ${e.is_boss ? "boss" : ""}">
                    <div class="enemy-head">
                      <span>${e.is_boss ? `<span class="badge bad" style="padding:0 5px;margin-right:4px">BOSS</span>` : ""}${esc(e.name)}</span>
                      <span class="mono" style="font-size:11px;color:var(--text-sub)">${fmtCompact(e.hp)} / ${fmtCompact(e.max_hp)}</span>
                    </div>
                    <div class="enemy-bar"><span style="width:${pct.toFixed(1)}%"></span></div>
                  </div>`;
                }).join("")}
              </div>`}
          </div>
        </section>
      </div>
    </div>`;
}

function renderInspectorBody(op, snap) {
  const dur = Math.max(1, Number(snap && snap.duration_sec) || 1);
  const act = op.active_sec >= 0.5 ? op.active_sec : dur;
  const ovkPct = op.total_dmg > 0 ? ((op.overkill / op.total_dmg) * 100).toFixed(1) : "0.0";
  const skPct = op.total_dmg > 0 ? ((op.skill_dmg / op.total_dmg) * 100).toFixed(1) : "0.0";
  const skCov = act > 0 ? Math.min(100, (op.skill_sec / act) * 100).toFixed(1) : "0.0";
  return `
    <div class="inspector-top">
      ${renderDonut(op)}
      <div style="min-width:0">
        <div style="font-size:16px;font-weight:800;display:flex;align-items:center;gap:6px">
          ${op.is_token ? `<span class="tok-tag">召唤物</span>` : ""}
          ${esc(op.display_name)}
        </div>
        ${op.is_token && op.owner_id !== op.source_id ? `<div style="font-size:11px;color:var(--text-sub)">归属干员: ${esc(op.owner_name)}</div>` : ""}
        <div class="mono" style="font-size:11px;color:var(--text-dim);margin-top:4px">
          命中 ${safeInt(op.hits, 0)} · 在场 ${op.active_sec.toFixed(1)}s / 全场 ${dur.toFixed(1)}s
        </div>
      </div>
    </div>
    <div class="stat-grid mono">
      <div class="stat-cell"><div class="k">全场 DPS</div><div class="v">${fmtCompact(op.total_dmg / dur)}/s</div></div>
      <div class="stat-cell"><div class="k">在场活跃 DPS</div><div class="v">${fmtCompact(op.total_dmg / act)}/s</div></div>
      <div class="stat-cell"><div class="k">物理 / 法术</div><div class="v"><span style="color:var(--phys)">${fmtCompact(op.phys)}</span> / <span style="color:var(--arts)">${fmtCompact(op.arts)}</span></div></div>
      <div class="stat-cell"><div class="k">真伤 / 元素</div><div class="v"><span style="color:var(--true)">${fmtCompact(op.true_dmg)}</span> / <span style="color:var(--elem)">${fmtCompact(op.elem)}</span></div></div>
      <div class="stat-cell"><div class="k">有效伤害</div><div class="v">${fmtCompact(op.eff_dmg)}</div></div>
      <div class="stat-cell"><div class="k">溢出伤害</div><div class="v">${fmtCompact(op.overkill)} (${ovkPct}%)</div></div>
      <div class="stat-cell"><div class="k">技能期伤害</div><div class="v">${fmtCompact(op.skill_dmg)} (${skPct}%)</div></div>
      <div class="stat-cell"><div class="k">技能时间覆盖</div><div class="v">${op.skill_sec.toFixed(1)}s (${skCov}%)</div></div>
      <div class="stat-cell"><div class="k">总治疗</div><div class="v" style="color:var(--heal)">${fmtCompact(op.heal)}</div></div>
      <div class="stat-cell"><div class="k">总承伤</div><div class="v" style="color:var(--taken)">${fmtCompact(op.taken)}</div></div>
    </div>
    ${op.summons.length ? `
      <div class="summon-list">
        <div style="font-size:11px;color:var(--text-dim);font-weight:600">已并入召唤物明细</div>
        ${op.summons.map((s) => `
          <div class="summon-item mono">
            <span>└ ${esc(s.name)}</span>
            <span>伤 ${fmtCompact(s.dmg)}${s.heal > 0 ? ` · 疗 ${fmtCompact(s.heal)}` : ""}</span>
          </div>`).join("")}
      </div>` : ""}`;
}

// ==================== TRAINER TAB ====================
const TRAINER_GROUPS = [
  {
    title: "费用与部署",
    items: [
      ["zero_cost", "零费部署"],
      ["zero_deploy_cnt", "无部署上限"],
      ["deploy_everywhere", "全图任意部署"],
      ["zero_cooldown", "零再部署冷却"],
      ["unlimited_token", "无限召唤物"],
      ["pause_deploy", "暂停允许部署"],
      ["no_ban_card", "解除禁卡限制"],
      ["allow_dup_char", "允许重复部署"],
    ],
  },
  {
    title: "技能与生存",
    items: [
      ["no_sp", "无限技力 (零耗SP)"],
      ["auto_skill", "自动释放技能"],
      ["unlimited_ammo", "无限弹药"],
      ["withdraw_everything", "全局任意撤退"],
      ["heal_everyone", "全体可受治疗"],
      ["instant_kill", "一击秒杀"],
      ["god_mode", "我方无敌"],
    ],
  },
  {
    title: "射程、视野与热键",
    items: [
      ["global_range", "全图射程"],
      ["anti_air", "全员对空"],
      ["true_aoe", "真群攻 (无目标上限)"],
      ["vision", "全图视野 (驱散迷雾)"],
      ["enable_hotkeys", "局内快捷键 (F7~F10)"],
    ],
  },
];

function renderTrainerTab(snap) {
  const tr = (snap && snap.trainer) || {};
  const activeHooks = safeInt(tr.active_hooks, 0);
  const totalHooks = safeInt(tr.total_hooks, 0);
  const dmgMult = Number.isFinite(Number(tr.damage_mult)) ? Number(tr.damage_mult) : 1;
  const spdMult = Number.isFinite(Number(tr.speed_mult)) ? Number(tr.speed_mult) : 1;
  return `
    <div data-trainer-root="1">
    <div class="card" style="margin-bottom:12px">
      <div class="card-header">
        <div class="card-title">战斗修改器总控（官服 Standalone / 私服通用）</div>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
          <span class="badge ${tr.hooks_installed ? "ok" : "warn"} mono" data-slot="trainer-hooks-badge">
            IL2CPP Hooks ${activeHooks}/${totalHooks}
          </span>
          <button class="btn sm ${tr.enabled ? "primary" : ""}" data-trainer-toggle="enabled" data-slot="trainer-enabled-btn">
            ${tr.enabled ? "修改器：已启用" : "修改器：已暂停"}
          </button>
          <button class="btn sm danger" data-trainer-cmd="kill_all_enemies">清场秒杀全敌</button>
          <button class="btn sm primary" data-trainer-cmd="win_battle">直接战斗胜利</button>
          <button class="btn sm" data-trainer-cmd="reset_defaults">恢复默认</button>
          <button class="btn sm" data-trainer-cmd="reload_illusts">重载立绘</button>
        </div>
      </div>
      <div class="card-body" style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
        <div class="slider-row">
          <div style="display:flex;justify-content:space-between">
            <span>伤害倍率</span>
            <strong class="mono" style="color:var(--accent)" data-trainer-slider-val="damage_mult">${dmgMult.toFixed(1)}x</strong>
          </div>
          <input type="range" min="0.5" max="20" step="0.5" value="${dmgMult}" data-trainer-slider="damage_mult"/>
        </div>
        <div class="slider-row">
          <div style="display:flex;justify-content:space-between">
            <span>战斗倍速</span>
            <strong class="mono" style="color:var(--accent)" data-trainer-slider-val="speed_mult">${spdMult.toFixed(2)}x</strong>
          </div>
          <input type="range" min="0.5" max="6" step="0.25" value="${spdMult}" data-trainer-slider="speed_mult"/>
        </div>
      </div>
    </div>

    <div class="trainer-grid">
      ${TRAINER_GROUPS.map((g) => `
        <section class="card">
          <div class="card-header"><div class="card-title">${g.title}</div></div>
          <div class="card-body">
            <div class="toggle-list">
              ${g.items.map(([k, label]) => `
                <div class="toggle-row" data-trainer-toggle="${k}">
                  <span>${label}</span>
                  <span class="switch ${tr[k] ? "on" : ""}" data-trainer-switch="${k}"></span>
                </div>`).join("")}
            </div>
          </div>
        </section>`).join("")}
    </div>
    </div>`;
}

function patchTrainerTab(container, snap) {
  const tr = (snap && snap.trainer) || {};
  const badge = container.querySelector('[data-slot="trainer-hooks-badge"]');
  if (badge) {
    badge.className = `badge ${tr.hooks_installed ? "ok" : "warn"} mono`;
    badge.textContent = `IL2CPP Hooks ${safeInt(tr.active_hooks, 0)}/${safeInt(tr.total_hooks, 0)}`;
  }
  const enBtn = container.querySelector('[data-slot="trainer-enabled-btn"]');
  if (enBtn) {
    enBtn.classList.toggle("primary", Boolean(tr.enabled));
    enBtn.textContent = tr.enabled ? "修改器：已启用" : "修改器：已暂停";
  }
  container.querySelectorAll("[data-trainer-switch]").forEach((sw) => {
    const key = sw.dataset.trainerSwitch;
    sw.classList.toggle("on", Boolean(tr[key]));
  });
  const sliderSpecs = [
    ["damage_mult", 1, (v) => `${v.toFixed(1)}x`],
    ["speed_mult", 1, (v) => `${v.toFixed(2)}x`],
  ];
  for (const [key, defVal, fmt] of sliderSpecs) {
    const input = container.querySelector(`input[data-trainer-slider="${key}"]`);
    const label = container.querySelector(`[data-trainer-slider-val="${key}"]`);
    // Preserve actively dragged/focused slider until user commits
    if (activeSliderKeys.has(key) || (input && document.activeElement === input)) {
      continue;
    }
    const v = Number.isFinite(Number(tr[key])) ? Number(tr[key]) : defVal;
    if (input) input.value = String(v);
    if (label) label.textContent = fmt(v);
  }
}

// ==================== HISTORY TAB ====================
function getEffectiveHistoryList() {
  if (state.historyList.length > 0) return state.historyList;
  if (state.demoMode) return getDemoHistoryBundle().records;
  return [];
}

function getFilteredHistory() {
  const kw = state.historySearch.trim().toLowerCase();
  const base = getEffectiveHistoryList();
  return base.filter((r) => {
    if (!kw) return true;
    const ops = Array.isArray(r.op_names) ? r.op_names.join(" ").toLowerCase() : "";
    const mvp = String(r.mvp_name || r.top_op || "").toLowerCase();
    return (r.stage_id || "").toLowerCase().includes(kw) || mvp.includes(kw) || ops.includes(kw);
  });
}

function renderHistoryListItems(list) {
  if (list.length === 0) {
    return `<div class="empty-state">暂无本地记录（每次战斗结束自动落盘至 %LOCALAPPDATA%\\ArknightsCS\\battle_history，或开启右上角「模拟预览」体验复盘功能）</div>`;
  }
  return list.map((r) => {
    const mvp = r.mvp_name || r.top_op || "";
    const opNames = Array.isArray(r.op_names) && r.op_names.length ? r.op_names : (mvp ? [mvp] : []);
    return `
    <div class="hist-item ${state.selectedHistId === r.id ? "selected" : ""}" data-select-hist="${esc(r.id)}">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px">
        <strong class="mono">${esc(r.stage_id)}</strong>
        <span class="badge ${r.victory ? "ok" : "bad"}" style="padding:0 6px">${r.victory ? "胜利" : "结束"}</span>
      </div>
      <div class="mono" style="font-size:11px;color:var(--text-sub);display:flex;justify-content:space-between">
        <span>${fmtDate(r.saved_at)} · ${fmtTime(r.duration_sec)}</span>
        <span>${fmtCompact(r.total_dmg)} · ${fmtCompact(r.dps_full)}/s</span>
      </div>
      ${opNames.length ? `<div style="font-size:11px;color:var(--text-dim);margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">MVP: ${esc(mvp || opNames[0])} · ${esc(opNames.slice(0, 4).join(" / "))}${opNames.length > 4 ? ` +${opNames.length - 4}` : ""}</div>` : ""}
    </div>`;
  }).join("");
}

function deriveSquadNamesFromDoc(doc) {
  const agg = computeRows(doc, "damage", "full", true);
  if (agg.rows.length > 0) return agg.rows.map((r) => r.display_name);
  const healAgg = computeRows(doc, "healing", "full", true);
  return healAgg.rows.map((r) => r.display_name);
}

function renderStageLeaderboard(doc, loadedId) {
  if (!doc) return "";
  const stageId = doc.stage_id || "unknown_stage";
  const all = getEffectiveHistoryList();
  const runs = all.filter((r) => (r.stage_id || "unknown_stage") === stageId).map((r) => Object.assign({}, r));

  if (!runs.some((r) => r.id === loadedId)) {
    const t = doc.team || {};
    const names = deriveSquadNamesFromDoc(doc);
    runs.push({
      id: loadedId,
      saved_at: doc.saved_at || 0,
      stage_id: stageId,
      duration_sec: Number(doc.duration_sec) || 0,
      victory: doc.victory !== false,
      total_dmg: Number(t.total_dmg) || 0,
      dps_full: Number(t.dps_full) || 0,
      op_count: names.length,
      mvp_name: names[0] || "",
      op_names: names,
    });
  }

  for (const r of runs) {
    if (r.id === loadedId && (!Array.isArray(r.op_names) || r.op_names.length === 0)) {
      const names = deriveSquadNamesFromDoc(doc);
      r.op_names = names;
      if (!r.mvp_name) r.mvp_name = names[0] || "";
    }
  }

  if (state.stageBoardSort === "speed") {
    runs.sort((a, b) => {
      const va = a.victory !== false ? 1 : 0;
      const vb = b.victory !== false ? 1 : 0;
      if (va !== vb) return vb - va;
      const da = Math.max(0.1, Number(a.duration_sec) || 999999);
      const db = Math.max(0.1, Number(b.duration_sec) || 999999);
      if (Math.abs(da - db) > 0.05) return da - db;
      return (Number(b.dps_full) || 0) - (Number(a.dps_full) || 0);
    });
  } else {
    runs.sort((a, b) => {
      const diff = (Number(b.dps_full) || 0) - (Number(a.dps_full) || 0);
      if (Math.abs(diff) > 0.05) return diff;
      return (Number(a.duration_sec) || 0) - (Number(b.duration_sec) || 0);
    });
  }

  const maxDps = Math.max(1, ...runs.map((r) => Number(r.dps_full) || 0));

  return `
    <div class="stage-board">
      <div class="stage-board-head">
        <div class="stage-board-title">
          <span>同关卡阵容榜</span>
          <span class="badge accent mono">${esc(stageId)} · ${runs.length} 场</span>
        </div>
        <div class="pill-group">
          <button type="button" data-stage-sort="dps" class="${state.stageBoardSort === "dps" ? "active" : ""}">按全场 DPS</button>
          <button type="button" data-stage-sort="speed" class="${state.stageBoardSort === "speed" ? "active" : ""}">按通关速度</button>
        </div>
      </div>
      <div class="stage-board-list">
        ${runs.map((r, idx) => {
          const isCur = r.id === loadedId;
          const mvp = r.mvp_name || r.top_op || "";
          const ops = Array.isArray(r.op_names) && r.op_names.length ? r.op_names : (mvp ? [mvp] : []);
          const barPct = Math.max(3, Math.min(100, ((Number(r.dps_full) || 0) / maxDps) * 100));
          return `
            <div class="stage-board-row ${isCur ? "is-current" : ""}" data-select-hist="${esc(r.id)}">
              <div class="sb-rank mono">#${idx + 1}</div>
              <div style="min-width:0">
                <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px;flex-wrap:wrap">
                  <span class="badge ${r.victory !== false ? "ok" : "bad"}" style="padding:0 5px">${r.victory !== false ? "胜利" : "结束"}</span>
                  ${isCur ? `<span class="badge accent" style="padding:0 6px">当前战报</span>` : ""}
                  <span class="mono" style="font-size:10px;color:var(--text-dim)">${fmtDate(r.saved_at)}</span>
                </div>
                <div class="squad-chips">
                  ${ops.length === 0 ? `<span class="squad-chip">${safeInt(r.op_count, 0)}名干员</span>` : ops.slice(0, 5).map((nm, k) => `
                    <span class="squad-chip ${k === 0 ? "mvp" : ""}">${k === 0 ? "★ " : ""}${esc(nm)}</span>
                  `).join("")}
                  ${ops.length > 5 ? `<span class="squad-chip mono">+${ops.length - 5}</span>` : ""}
                </div>
              </div>
              <div class="sb-bar-wrap">
                <div class="sb-bar-track"><div class="sb-bar-fill" style="width:${barPct.toFixed(1)}%"></div></div>
                <div class="mono" style="font-size:10px;color:var(--text-dim);display:flex;justify-content:space-between">
                  <span>总伤 ${fmtCompact(r.total_dmg)}</span>
                  <span>${safeInt(r.op_count || ops.length, 0)}人编队</span>
                </div>
              </div>
              <div class="sb-metrics mono">
                <strong style="color:var(--accent);font-size:13px">${fmtCompact(r.dps_full)}/s</strong>
                <span style="color:var(--text-sub)">耗时 ${fmtTime(r.duration_sec)}</span>
              </div>
            </div>`;
        }).join("")}
      </div>
    </div>`;
}

function renderHistoryDetailInner() {
  const doc = state.selectedHistDoc;
  const loadedId = state.loadedHistId;
  const ready = Boolean(doc && loadedId && !state.selectedHistLoading);
  const cat = state.histCategory || "damage";
  const agg = ready ? computeRows(doc, cat, "full", state.mergeSummons) : null;
  const team = (doc && doc.team) || {};

  return `
        <div class="card-header">
          <div class="card-title">
            ${state.selectedHistLoading ? "正在加载战报详情..." : ready ? `战报复盘 // ${esc(doc.stage_id)}` : "战报复盘"}
            ${ready ? `<span class="badge ${doc.victory !== false ? "ok" : "bad"}" style="margin-left:4px">${doc.victory !== false ? "胜利" : "结束"} · ${fmtTime(doc.duration_sec)} · ${fmtCompact(team.dps_full)}/s</span>` : ""}
          </div>
          ${ready ? `
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <div class="pill-group">
                <button type="button" data-set-hist-cat="damage" class="${cat === "damage" ? "active" : ""}">伤害</button>
                <button type="button" data-set-hist-cat="healing" class="${cat === "healing" ? "active" : ""}">治疗</button>
                <button type="button" data-set-hist-cat="taken" class="${cat === "taken" ? "active" : ""}">承伤</button>
              </div>
              <button class="btn xs ${state.mergeSummons ? "active" : ""}" data-toggle-summons="1">${state.mergeSummons ? "合召唤" : "拆召唤"}</button>
              <button class="btn xs primary" data-action="export-hist-png" data-hist-id="${esc(loadedId)}">导出长图 PNG</button>
              <button class="btn xs" data-action="export-hist-json" data-hist-id="${esc(loadedId)}">导出 JSON</button>
              <button class="btn xs danger" data-action="delete-hist" data-hist-id="${esc(loadedId)}">删除</button>
            </div>` : ""}
        </div>
        <div class="card-body">
          ${state.selectedHistLoading ? `<div class="empty-state">正在读取战报详情...</div>` : !ready ? `<div class="empty-state">请从左侧选择一场历史战绩进行复盘</div>` : `
            <div style="margin-bottom:12px">${renderTimelineReplayBlock(doc, "hist", false)}</div>
            ${renderDamageCompositionPanel(doc)}
            <div class="op-list">
              ${agg.rows.length === 0 ? `<div class="empty-state" style="padding:14px">该分类下暂无干员记录</div>` : agg.rows.map((op, i) => {
                const [c1, c2] = hashColors(op.owner_id);
                const maxTot = Math.max(1, agg.rows[0].primary_total);
                const share = agg.teamPrimary > 0 ? (op.primary_total / agg.teamPrimary) * 100 : 0;
                const dur = Math.max(1, Number(doc.duration_sec) || 1);
                const act = op.active_sec >= 0.5 ? op.active_sec : dur;
                const skCov = act > 0 ? Math.min(100, (op.skill_sec / act) * 100) : 0;
                return `
                <div class="op-row" style="cursor:default">
                  <div class="op-rank mono">#${i + 1}</div>
                  <div class="op-avatar" style="--av-c1:${c1};--av-c2:${c2}">${esc(op.display_name.slice(0, 1))}</div>
                  <div class="op-name-cell">
                    <div class="op-name">${op.is_token ? `<span class="tok-tag">召</span>` : ""}<span>${esc(op.display_name)}</span></div>
                    <div class="op-sub mono">在场 ${op.active_sec.toFixed(0)}s · 技覆 ${skCov.toFixed(0)}% (${op.skill_sec.toFixed(1)}s)</div>
                  </div>
                  <div class="op-bar-col">
                    ${renderStackedBar(op, op.primary_total / maxTot, cat)}
                    ${renderOpCompositionLine(op)}
                  </div>
                  <div class="op-metrics mono">
                    <span class="op-rate">${fmtCompact(op.primary_rate)}/s</span>
                    <span class="op-total">${fmtCompact(op.primary_total)}</span>
                    <span class="op-pct">${share.toFixed(0)}%</span>
                  </div>
                </div>`;
              }).join("")}
            </div>
            ${renderStageLeaderboard(doc, loadedId)}`}
        </div>`;
}

function renderHistoryTab() {
  const list = getFilteredHistory();
  return `
    <div class="history-layout" data-history-root="1">
      <section class="card">
        <div class="card-header">
          <div class="card-title">本地离线战绩 (<span data-slot="hist-count">${list.length}</span>)</div>
          <button class="btn xs" data-action="refresh-history">刷新</button>
        </div>
        <div class="card-body">
          <input class="input" placeholder="筛选关卡或干员名..." value="${esc(state.historySearch)}" data-history-search="1" style="margin-bottom:8px"/>
          <div class="hist-list" data-slot="hist-list">
            ${renderHistoryListItems(list)}
          </div>
        </div>
      </section>

      <section class="card" data-slot="hist-detail">
        ${renderHistoryDetailInner()}
      </section>
    </div>`;
}

function patchHistoryList(container) {
  const list = getFilteredHistory();
  const countEl = container.querySelector('[data-slot="hist-count"]');
  if (countEl) countEl.textContent = String(list.length);
  const listEl = container.querySelector('[data-slot="hist-list"]');
  if (listEl) {
    const prevTop = listEl.scrollTop;
    listEl.innerHTML = renderHistoryListItems(list);
    listEl.scrollTop = prevTop;
  }
}

function patchHistoryDetail(container) {
  container.querySelectorAll(".hist-item").forEach((item) => {
    item.classList.toggle("selected", item.dataset.selectHist === state.selectedHistId);
  });
  const detailEl = container.querySelector('[data-slot="hist-detail"]');
  if (detailEl) {
    detailEl.innerHTML = renderHistoryDetailInner();
    updateTimelineHoverDom("hist");
  }
}

// ==================== SETTINGS TAB ====================
function renderSettingsTab(snap) {
  const hudVis = Boolean(snap && snap.hud_visible);
  return `
    <div class="stack-col" data-settings-root="1">
      <section class="card">
        <div class="card-header"><div class="card-title">界面皮肤主题（实时无闪烁热切）</div></div>
        <div class="card-body">
          <div class="theme-cards">
            <div class="theme-card ${state.theme === "rhodes" ? "active" : ""}" data-set-theme="rhodes">
              <div style="font-weight:700;margin-bottom:4px;color:#38bdf8">罗德岛 · 战术暗黑</div>
              <div style="font-size:11px;color:var(--text-sub)">深炭蓝黑底 + 罗德岛青蓝高光，日常推图清晰护眼</div>
            </div>
            <div class="theme-card ${state.theme === "lonetrail" ? "active" : ""}" data-set-theme="lonetrail">
              <div style="font-weight:700;margin-bottom:4px;color:#f97316">孤星 · 现代轨道</div>
              <div style="font-size:11px;color:var(--text-sub)">哑光金属灰 + 孤星橙/青蓝读数，高对比数据面板</div>
            </div>
            <div class="theme-card ${state.theme === "babel" ? "active" : ""}" data-set-theme="babel">
              <div style="font-weight:700;margin-bottom:4px;color:#e11d48">巴别塔 · 战地档案</div>
              <div style="font-size:11px;color:var(--text-sub)">炭黑卷宗 + 暖象牙白数字 + 暗红批注边框</div>
            </div>
          </div>
        </div>
      </section>

      <section class="card">
        <div class="card-header"><div class="card-title">悬浮层与伴侣壳控制</div></div>
        <div class="card-body" style="display:grid;grid-template-columns:1fr 1fr;gap:14px">
          <div class="toggle-list">
            <div class="toggle-row" data-action="toggle-ingame-hud">
              <div>
                <div>游戏内 ImGui 迷你 HUD (F6)</div>
                <div style="font-size:11px;color:var(--text-dim)">使用外置透明 HUD / 副屏时可关闭内嵌 HUD</div>
              </div>
              <span class="switch ${hudVis ? "on" : ""}" data-slot="ingame-hud-switch"></span>
            </div>
            <div class="toggle-row" data-native="toggle_hud_lock">
              <div>
                <div>锁定外置 HUD 鼠标穿透 (Ctrl+Shift+L)</div>
                <div style="font-size:11px;color:var(--text-dim)">${IS_COMPANION ? "锁定后点击直接穿透到下方游戏窗口" : "需通过 ak-companion.exe 伴侣壳运行"}</div>
              </div>
              <span class="switch ${state.hudLocked ? "on" : ""}" data-slot="hud-lock-switch"></span>
            </div>
          </div>

          <div>
            <div class="slider-row">
              <div style="display:flex;justify-content:space-between">
                <span>外置 HUD 透明度</span>
                <strong class="mono" data-slot="hud-opacity-val">${state.hudOpacity}%</strong>
              </div>
              <input type="range" min="35" max="100" step="1" value="${state.hudOpacity}" data-hud-opacity="1"/>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px">
              <span>侧边栏贴靠游戏方向</span>
              <div class="pill-group">
                <button data-rail-side="left" class="${state.railSide === "left" ? "active" : ""}">游戏左侧</button>
                <button data-rail-side="right" class="${state.railSide === "right" ? "active" : ""}">游戏右侧</button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </div>`;
}

function patchSettingsTab(container, snap) {
  const hudVis = Boolean(snap && snap.hud_visible);
  container.querySelectorAll(".theme-card[data-set-theme]").forEach((card) => {
    card.classList.toggle("active", card.dataset.setTheme === state.theme);
  });
  const hudSw = container.querySelector('[data-slot="ingame-hud-switch"]');
  if (hudSw) hudSw.classList.toggle("on", hudVis);
  const lockSw = container.querySelector('[data-slot="hud-lock-switch"]');
  if (lockSw) lockSw.classList.toggle("on", Boolean(state.hudLocked));
  container.querySelectorAll("button[data-rail-side]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.railSide === state.railSide);
  });
  const opInput = container.querySelector("input[data-hud-opacity]");
  const opVal = container.querySelector('[data-slot="hud-opacity-val"]');
  if (!activeHudOpacityDragging && (!opInput || document.activeElement !== opInput)) {
    if (opInput) opInput.value = String(state.hudOpacity);
    if (opVal) opVal.textContent = `${state.hudOpacity}%`;
  }
}

// ==================== SIDERAIL VIEW (?view=rail) ====================
function renderSideRailHeader(snap, team, st) {
  return `
      <div class="rail-top-row">
        <div style="display:flex;align-items:center;gap:6px">
          <span class="dot ${st.cls}"></span>
          <strong class="mono" style="font-size:13px">${st.offline ? "离线" : fmtTime(snap ? snap.duration_sec : 0)}</strong>
          <span class="mono" style="color:${st.offline ? "var(--text-dim)" : "var(--accent)"};font-weight:700">${st.offline ? "--/s" : `${fmtCompact(team.dps_5s)}/s`}</span>
        </div>
        <div style="display:flex;gap:4px">
          <button class="btn xs" data-action="reset-dps" title="清零">清零</button>
          ${IS_COMPANION ? `
            <button class="btn xs" data-native="toggle_hud" title="弹出独立HUD">HUD</button>
            <button class="btn xs" data-native="show_console" title="打开主窗">主窗</button>
          ` : `<a class="btn xs" href="?view=console" style="text-decoration:none">主窗</a>`}
        </div>
      </div>
      <div style="font-size:10px;color:var(--text-dim);display:flex;justify-content:space-between">
        <span>${st.offline ? "桥接已断开 · 正在重连" : snap && snap.stage_id ? esc(snap.stage_id) : "等待战斗"}</span>
        <span>${st.offline ? "离线" : snap && snap.mode === "standalone" ? "官服" : "私服"}</span>
      </div>`;
}

function renderSideRailTabs(enemies) {
  return `
      <button class="btn xs ${state.railTab === "dps" ? "active" : ""}" data-rail-tab="dps">输出</button>
      <button class="btn xs ${state.railTab === "enemies" ? "active" : ""}" data-rail-tab="enemies">敌情 (${enemies.length})</button>
      <button class="btn xs ${state.railTab === "trainer" ? "active" : ""}" data-rail-tab="trainer">修改器</button>`;
}

function renderSideRailBody(snap, st) {
  const { rows, teamPrimary, teamRecentRate } = computeRows(snap, state.category, state.rateMode, state.mergeSummons);
  const maxBar = Math.max(1, ...rows.map((r) => state.rateMode === "recent5s" ? r.primary_rate : r.primary_total));
  const shareDenom = state.rateMode === "recent5s" ? Math.max(0.01, teamRecentRate) : Math.max(0.01, teamPrimary);
  const enemies = (snap && snap.enemies) || [];
  const tr = (snap && snap.trainer) || {};
  const offlineBanner = st.offline
    ? `<div class="offline-banner">桥接连接已断开，当前显示为过期快照或等待重连...</div>`
    : "";

  if (state.railTab === "dps") {
    return `
        ${offlineBanner}
        <div style="margin-bottom:8px">${renderFilterPills(true)}</div>
        <div style="margin-bottom:8px" data-slot="rail-chart">${renderTimelineReplayBlock(snap, "rail", true)}</div>
        ${rows.length === 0 ? `<div class="empty-state">${st.offline ? "等待桥接重连..." : "等待战斗伤害..."}</div>` : rows.slice(0, 12).map((op, i) => {
          const barVal = state.rateMode === "recent5s" ? op.primary_rate : op.primary_total;
          const share = Math.min(100, (barVal / shareDenom) * 100);
          return `
          <div class="rail-op-row">
            <span class="mono" style="font-size:10px;color:var(--text-dim)">${i + 1}</span>
            <span style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(op.display_name)}">
              ${op.is_token ? `<span class="tok-tag">召</span>` : ""}${esc(op.display_name)}
            </span>
            ${renderStackedBar(op, barVal / maxBar, state.category)}
            <span class="mono" style="font-size:11px;text-align:right;white-space:nowrap">${fmtCompact(op.primary_rate)}/s <span style="color:var(--text-dim)">${share.toFixed(0)}%</span></span>
          </div>`;
        }).join("")}`;
  }

  if (state.railTab === "enemies") {
    return `
        ${offlineBanner}
        <div class="enemy-list" style="max-height:none">
          ${enemies.length === 0 ? `<div class="empty-state">${st.offline ? "桥接已断开" : "无存活敌人"}</div>` : enemies.map((e) => {
            const pct = e.max_hp > 0 ? Math.min(100, (e.hp / e.max_hp) * 100) : 0;
            return `<div class="enemy-row ${e.is_boss ? "boss" : ""}">
              <div class="enemy-head">
                <span>${e.is_boss ? "★ " : ""}${esc(e.name)}</span>
                <span class="mono" style="font-size:10px">${fmtCompact(e.hp)}/${fmtCompact(e.max_hp)}</span>
              </div>
              <div class="enemy-bar"><span style="width:${pct.toFixed(1)}%"></span></div>
            </div>`;
          }).join("")}
        </div>`;
  }

  return `
        ${offlineBanner}
        <div data-rail-trainer-root="1">
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;margin-bottom:8px">
            <button class="btn xs danger" data-trainer-cmd="kill_all_enemies">清场全敌</button>
            <button class="btn xs primary" data-trainer-cmd="win_battle">直接胜利</button>
          </div>
          <div class="toggle-list">
            ${[
              ["enabled", "修改器总开关"],
              ["zero_cost", "零费部署"],
              ["zero_deploy_cnt", "无部署上限"],
              ["zero_cooldown", "零再部署CD"],
              ["no_sp", "无限技力"],
              ["auto_skill", "自动开技能"],
              ["instant_kill", "一击秒杀"],
              ["god_mode", "我方无敌"],
              ["global_range", "全图射程"],
              ["true_aoe", "真群攻"],
            ].map(([k, lbl]) => `
              <div class="toggle-row" style="padding:5px 7px" data-trainer-toggle="${k}">
                <span style="font-size:12px">${lbl}</span>
                <span class="switch ${tr[k] ? "on" : ""}" data-trainer-switch="${k}"></span>
              </div>`).join("")}
          </div>
        </div>`;
}

// ==================== TRANSPARENT HUD VIEW (?view=hud) ====================
function renderHudInner(snap, st) {
  const team = (snap && snap.team) || {};
  const { rows, teamPrimary, teamRecentRate } = computeRows(snap, state.category, state.rateMode, state.mergeSummons);
  const maxBar = Math.max(1, ...rows.map((r) => state.rateMode === "recent5s" ? r.primary_rate : r.primary_total));
  const shareDenom = state.rateMode === "recent5s" ? Math.max(0.01, teamRecentRate) : Math.max(0.01, teamPrimary);

  return `
      <div class="hud-header" data-drag-region="1">
        <div style="display:flex;align-items:center;gap:6px;pointer-events:none">
          <span class="dot ${st.cls}"></span>
          <span style="font-size:12px;font-weight:700">${st.hudTxt}</span>
          <span class="mono" style="font-size:12px;color:var(--text-sub)">${st.offline ? "--" : fmtTime(snap ? snap.duration_sec : 0)}</span>
          <span class="mono" style="font-size:12px;font-weight:800;color:${st.offline ? "var(--text-dim)" : "var(--accent)"}">${st.offline ? "--/s" : `${fmtCompact(state.rateMode === "recent5s" ? team.dps_5s : team.dps_full)}/s`}</span>
        </div>
        <div style="display:flex;gap:3px">
          <button class="btn xs" data-action="cycle-rate">${state.rateMode === "full" ? "全场" : state.rateMode === "active" ? "在场" : "近5s"}</button>
          <button class="btn xs" data-toggle-summons="1">${state.mergeSummons ? "合召" : "拆召"}</button>
          <button class="btn xs" data-action="reset-dps">清</button>
          ${IS_COMPANION ? `<button class="btn xs" data-native="toggle_hud_lock" title="锁定穿透 (Ctrl+Shift+L)">${state.hudLocked ? "锁" : "移"}</button>` : ""}
          ${IS_COMPANION ? `<button class="btn xs" data-native="toggle_hud" title="隐藏悬浮 HUD (Ctrl+Shift+H)">×</button>` : ""}
        </div>
      </div>

      ${st.offline ? `<div style="font-size:11px;color:var(--warn);padding:4px 2px">桥接已断开，正在重连...${rows.length > 0 ? "（以下为上次过期快照）" : ""}</div>` : ""}
      ${rows.length === 0 ? `<div style="font-size:11px;color:var(--text-dim);padding:6px 2px">${st.offline ? "等待游戏桥接上线..." : "等待战斗数据... (可拖拽顶部栏移至窗外/副屏)"}</div>` : rows.slice(0, 8).map((op, i) => {
        const barVal = state.rateMode === "recent5s" ? op.primary_rate : op.primary_total;
        const share = Math.min(100, (barVal / shareDenom) * 100);
        return `
        <div class="hud-row" style="${st.offline ? "opacity:0.55" : ""}">
          <span class="mono" style="font-size:10px;color:var(--text-dim)">${i + 1}</span>
          <span style="font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
            ${op.is_token ? `<span class="tok-tag">召</span>` : ""}${esc(op.display_name)}
          </span>
          ${renderStackedBar(op, barVal / maxBar, state.category)}
          <span class="mono" style="font-size:11px;text-align:right;white-space:nowrap">
            <b>${fmtCompact(op.primary_rate)}/s</b> <span style="color:var(--text-sub)">${fmtCompact(op.primary_total)}</span> <span style="color:var(--text-dim)">${share.toFixed(0)}%</span>
          </span>
        </div>`;
      }).join("")}`;
}

// ==================== PERSISTENT MOUNT & INCREMENTAL RENDER ====================
let mountedView = "";
let mountedConsoleTab = "";
let mountedRailTab = "";
const activeSliderKeys = new Set();
let activeHudOpacityDragging = false;

function render(opts = {}) {
  const root = document.getElementById("app");
  if (!root) return;
  const source = opts.source || "full";
  const snap = getActiveSnap();
  const team = (snap && snap.team) || {};
  const st = getEffectiveStatus(snap);

  if (VIEW_MODE === "hud") {
    if (mountedView !== "hud" || !root.querySelector(".hud-root")) {
      root.innerHTML = `<div class="hud-root"><div class="hud-card" data-slot="hud-card"></div></div>`;
      mountedView = "hud";
    }
    const card = root.querySelector('[data-slot="hud-card"]');
    if (card) {
      card.style.opacity = (state.hudOpacity / 100).toFixed(2);
      card.classList.toggle("is-offline", Boolean(st.offline));
      if (source !== "opacity") {
        card.innerHTML = renderHudInner(snap, st);
        scheduleHudWindowResize();
      }
    }
    return;
  }

  if (VIEW_MODE === "rail") {
    if (mountedView !== "rail" || !root.querySelector(".rail-shell")) {
      root.innerHTML = `
        <div class="rail-shell">
          <div class="rail-header" data-slot="rail-header"></div>
          <div class="rail-tabs" data-slot="rail-tabs"></div>
          <div class="rail-body" data-slot="rail-body"></div>
        </div>`;
      mountedView = "rail";
      mountedRailTab = "";
    }
    const hdr = root.querySelector('[data-slot="rail-header"]');
    const tabs = root.querySelector('[data-slot="rail-tabs"]');
    const body = root.querySelector('[data-slot="rail-body"]');
    if (source === "chart" && state.railTab === "dps") {
      updateTimelineHoverDom("rail");
      return;
    }
    if (hdr) hdr.innerHTML = renderSideRailHeader(snap, team, st);
    if (tabs) tabs.innerHTML = renderSideRailTabs((snap && snap.enemies) || []);
    if (body) {
      if (
        state.railTab === "trainer" &&
        mountedRailTab === "trainer" &&
        body.querySelector("[data-rail-trainer-root]") &&
        source === "snapshot"
      ) {
        const tr = (snap && snap.trainer) || {};
        body.querySelectorAll("[data-trainer-switch]").forEach((sw) => {
          sw.classList.toggle("on", Boolean(tr[sw.dataset.trainerSwitch]));
        });
      } else {
        const prevScroll = mountedRailTab === state.railTab ? body.scrollTop : 0;
        body.innerHTML = renderSideRailBody(snap, st);
        body.scrollTop = prevScroll;
        mountedRailTab = state.railTab;
        if (state.railTab === "dps") updateTimelineHoverDom("rail");
      }
    }
    return;
  }

  // Console View
  if (mountedView !== "console" || !root.querySelector(".console-shell")) {
    root.innerHTML = `
      <div class="console-shell">
        <header class="topbar" data-slot="topbar"></header>
        <nav class="nav-bar" data-slot="navbar"></nav>
        <main class="main-scroll" data-slot="main"></main>
      </div>`;
    mountedView = "console";
    mountedConsoleTab = "";
  }

  if (source === "toast") {
    const toastSlot = root.querySelector('[data-slot="toast"]');
    if (toastSlot) {
      toastSlot.textContent = state.lastToast || "";
      toastSlot.style.display = state.lastToast ? "" : "none";
    }
    return;
  }

  const topbar = root.querySelector('[data-slot="topbar"]');
  const navbar = root.querySelector('[data-slot="navbar"]');
  const mainEl = root.querySelector('[data-slot="main"]');

  if (source === "chart") {
    syncAllTimelineCanvases();
    return;
  }

  if (source === "history-filter" && state.tab === "history" && mountedConsoleTab === "history") {
    if (mainEl) patchHistoryList(mainEl);
    return;
  }

  if (source === "history-detail" && state.tab === "history" && mountedConsoleTab === "history") {
    if (mainEl) patchHistoryDetail(mainEl);
    return;
  }

  if (topbar) topbar.innerHTML = renderConsoleTopbar(snap);
  if (navbar && source !== "snapshot") navbar.innerHTML = renderConsoleNavbar();
  if (!mainEl) return;

  if (state.tab === "live") {
    const keepScroll = mountedConsoleTab === "live";
    const mainScroll = keepScroll ? mainEl.scrollTop : 0;
    const prevOpList = keepScroll ? mainEl.querySelector(".op-list") : null;
    const opScroll = prevOpList ? prevOpList.scrollTop : 0;
    const prevEnemyList = keepScroll ? mainEl.querySelector(".enemy-list") : null;
    const enemyScroll = prevEnemyList ? prevEnemyList.scrollTop : 0;

    mainEl.innerHTML = renderLiveTab(snap, team);
    mountedConsoleTab = "live";
    mainEl.scrollTop = mainScroll;
    const nextOpList = mainEl.querySelector(".op-list");
    if (nextOpList && opScroll) nextOpList.scrollTop = opScroll;
    const nextEnemyList = mainEl.querySelector(".enemy-list");
    if (nextEnemyList && enemyScroll) nextEnemyList.scrollTop = enemyScroll;
    updateTimelineHoverDom("live");
  } else if (state.tab === "trainer") {
    if (mountedConsoleTab !== "trainer" || !mainEl.querySelector("[data-trainer-root]")) {
      mainEl.innerHTML = renderTrainerTab(snap);
      mainEl.scrollTop = 0;
      mountedConsoleTab = "trainer";
    } else {
      patchTrainerTab(mainEl, snap);
    }
  } else if (state.tab === "history") {
    if (mountedConsoleTab !== "history" || !mainEl.querySelector("[data-history-root]")) {
      mainEl.innerHTML = renderHistoryTab();
      mainEl.scrollTop = 0;
      mountedConsoleTab = "history";
      updateTimelineHoverDom("hist");
    } else if (source !== "snapshot") {
      patchHistoryList(mainEl);
      patchHistoryDetail(mainEl);
    }
  } else if (state.tab === "settings") {
    if (mountedConsoleTab !== "settings" || !mainEl.querySelector("[data-settings-root]")) {
      mainEl.innerHTML = renderSettingsTab(snap);
      mainEl.scrollTop = 0;
      mountedConsoleTab = "settings";
    } else {
      patchSettingsTab(mainEl, snap);
    }
  }
}

let historyLoadGen = 0;

async function refreshHistory() {
  if (state.demoMode && state.historyList.length === 0 && !state.selectedHistId) {
    const demoFirst = getDemoHistoryBundle().records[0];
    if (demoFirst) await selectHistory(demoFirst.id);
  }
  try {
    const res = await apiFetch("/api/live/history");
    state.historyList = Array.isArray(res.records) ? res.records : [];
  } catch (_) {}

  const effList = getEffectiveHistoryList();
  if (state.selectedHistId && !effList.some((r) => r.id === state.selectedHistId)) {
    historyLoadGen += 1;
    state.selectedHistId = null;
    state.loadedHistId = null;
    state.selectedHistDoc = null;
    state.selectedHistLoading = false;
  }
  if (effList.length && !state.selectedHistId) {
    render({ source: "history-filter" });
    await selectHistory(effList[0].id);
    return;
  }
  render({ source: "history-filter" });
  render({ source: "history-detail" });
}

async function selectHistory(id) {
  const reqGen = ++historyLoadGen;
  state.selectedHistId = id;
  state.hoverChartByKind.hist = null;
  if (String(id || "").startsWith("demo_hist_")) {
    const demoBundle = getDemoHistoryBundle();
    state.selectedHistDoc = demoBundle.docs[id] || null;
    state.loadedHistId = state.selectedHistDoc ? id : null;
    state.selectedHistLoading = false;
    render({ source: "history-detail" });
    return;
  }
  state.loadedHistId = null;
  state.selectedHistDoc = null;
  state.selectedHistLoading = true;
  render({ source: "history-detail" });
  try {
    const doc = await apiFetch(`/api/live/history/${encodeURIComponent(id)}`);
    if (reqGen !== historyLoadGen) return;
    state.selectedHistDoc = doc;
    state.loadedHistId = id;
  } catch (_) {
    if (reqGen !== historyLoadGen) return;
    state.selectedHistDoc = null;
    state.loadedHistId = null;
    toast("战报详情加载失败");
  } finally {
    if (reqGen === historyLoadGen) {
      state.selectedHistLoading = false;
      render({ source: "history-detail" });
    }
  }
}

async function probeAdminServer(url) {
  const safeOrigin = sanitizeLoopbackOrigin(url);
  if (!safeOrigin) {
    state.adminOnline = false;
    return;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1200);
    const r = await fetch(`${safeOrigin}/api/admin/status`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (r.ok) {
      state.adminUrl = safeOrigin;
      state.adminOnline = true;
      render({ source: "snapshot" });
    } else {
      state.adminOnline = false;
    }
  } catch (_) {
    state.adminOnline = false;
  }
}

// Cross-pane companion sync channel (keeps newly opened HUD panes in lock sync within a session)
const companionChannel =
  typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("ak_ui_companion") : null;
if (companionChannel) {
  companionChannel.addEventListener("message", (evt) => {
    const msg = evt.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "hud_lock_state") {
      state.hudLocked = Boolean(msg.locked);
      render();
    } else if (msg.type === "request_state" && VIEW_MODE === "console") {
      companionChannel.postMessage({ type: "hud_lock_state", locked: state.hudLocked });
    }
  });
}

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-tab],[data-rail-tab],[data-set-cat],[data-set-hist-cat],[data-set-rate],[data-toggle-summons],[data-toggle-series],[data-stage-sort],[data-select-row],[data-set-theme],[data-action],[data-trainer-toggle],[data-trainer-cmd],[data-select-hist],[data-native],[data-rail-side]");
  if (!el) return;

  if (el.dataset.toggleSeries) {
    const k = el.dataset.toggleSeries;
    if (Object.prototype.hasOwnProperty.call(state.chartSeries, k)) {
      state.chartSeries[k] = !state.chartSeries[k];
      el.classList.toggle("on", state.chartSeries[k]);
      syncAllTimelineCanvases();
    }
    return;
  }
  if (el.dataset.stageSort) {
    state.stageBoardSort = el.dataset.stageSort;
    render({ source: "history-detail" });
    return;
  }
  if (el.dataset.setHistCat) {
    state.histCategory = el.dataset.setHistCat;
    render({ source: "history-detail" });
    return;
  }
  if (el.dataset.tab) {
    state.tab = el.dataset.tab;
    if (state.tab === "history") refreshHistory();
    render();
    return;
  }
  if (el.dataset.railTab) {
    state.railTab = el.dataset.railTab;
    render();
    return;
  }
  if (el.dataset.setCat) {
    state.category = el.dataset.setCat;
    render();
    return;
  }
  if (el.dataset.setRate) {
    state.rateMode = el.dataset.setRate;
    render();
    return;
  }
  if (el.dataset.toggleSummons) {
    state.mergeSummons = !state.mergeSummons;
    render();
    return;
  }
  if (el.dataset.selectRow) {
    state.selectedRowId = el.dataset.selectRow;
    render();
    return;
  }
  if (el.dataset.setTheme) {
    state.theme = el.dataset.setTheme;
    localStorage.setItem("ak_ui_theme", state.theme);
    document.documentElement.dataset.theme = state.theme;
    postNative({ type: "set_theme", theme: state.theme });
    render();
    return;
  }
  if (el.dataset.railSide) {
    state.railSide = el.dataset.railSide;
    localStorage.setItem("ak_rail_side", state.railSide);
    postNative({ type: "set_rail_side", side: state.railSide });
    render();
    return;
  }
  if (el.dataset.native) {
    if (el.dataset.native === "toggle_hud_lock") {
      state.hudLocked = !state.hudLocked;
      if (companionChannel) {
        companionChannel.postMessage({ type: "hud_lock_state", locked: state.hudLocked });
      }
    }
    postNative({ type: el.dataset.native, locked: state.hudLocked });
    render();
    return;
  }
  if (el.dataset.selectHist) {
    await selectHistory(el.dataset.selectHist);
    return;
  }
  if (el.dataset.trainerToggle) {
    const key = el.dataset.trainerToggle;
    const snap = getActiveSnap();
    const cur = Boolean(snap && snap.trainer && snap.trainer[key]);
    if (state.demoMode) {
      toast("预览模式下不修改实机开关");
      return;
    }
    try {
      const res = await apiFetch("/api/live/trainer/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: !cur }),
      });
      if (res && res.ok === false) {
        toast(res.error || res.message || "修改器开关被拒绝");
        return;
      }
      if (state.snapshot && state.snapshot.trainer) state.snapshot.trainer[key] = !cur;
      render({ source: "snapshot" });
    } catch (_) {
      toast("修改器同步失败");
    }
    return;
  }
  if (el.dataset.trainerCmd) {
    const cmd = el.dataset.trainerCmd;
    if (state.demoMode) {
      toast("预览模式下不触发指令");
      return;
    }
    try {
      const res = await apiFetch("/api/live/trainer/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd }),
      });
      if (res && res.ok === false) {
        toast(res.error || res.message || `指令被拒绝: ${cmd}`);
        return;
      }
      toast(`已发送指令: ${cmd}`);
    } catch (_) {
      toast("发送指令失败");
    }
    return;
  }
  if (el.dataset.action) {
    const act = el.dataset.action;
    if (act === "toggle-demo") {
      state.demoMode = !state.demoMode;
      if (!state.demoMode && String(state.selectedHistId || "").startsWith("demo_hist_")) {
        state.selectedHistId = null;
        state.loadedHistId = null;
        state.selectedHistDoc = null;
      }
      if (state.tab === "history") refreshHistory();
      render();
    } else if (act === "cycle-rate") {
      const order = ["full", "active", "recent5s"];
      state.rateMode = order[(order.indexOf(state.rateMode) + 1) % order.length];
      render();
    } else if (act === "reset-dps") {
      if (state.demoMode) {
        toast("预览模式下不重置实机统计");
        return;
      }
      try {
        const res = await apiFetch("/api/live/dps/reset", { method: "POST" });
        if (res && res.ok === false) {
          toast(res.error || res.message || "清零统计被拒绝");
          return;
        }
        toast("已清空本局统计");
      } catch (_) {
        toast("清零统计失败");
      }
    } else if (act === "toggle-ingame-hud") {
      if (state.demoMode) {
        toast("预览模式下不修改实机 HUD");
        return;
      }
      const cur = Boolean(state.snapshot && state.snapshot.hud_visible);
      try {
        const r = await apiFetch("/api/live/dps/hud", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ visible: !cur }),
        });
        if (r && r.ok === false) {
          toast(r.error || r.message || "HUD 状态切换被拒绝");
          return;
        }
        if (state.snapshot) state.snapshot.hud_visible = Boolean(r.visible);
        render({ source: "snapshot" });
      } catch (_) {
        toast("HUD 状态同步失败");
      }
    } else if (act === "export-live-png") {
      exportReportPng(getActiveSnap());
    } else if (act === "refresh-history") {
      refreshHistory();
    } else if (act === "export-hist-png") {
      const targetId = el.dataset.histId || state.loadedHistId;
      if (!state.selectedHistLoading && state.selectedHistDoc && targetId && targetId === state.loadedHistId) {
        exportReportPng(state.selectedHistDoc);
      }
    } else if (act === "export-hist-json") {
      const targetId = el.dataset.histId || state.loadedHistId;
      if (!state.selectedHistLoading && state.selectedHistDoc && targetId && targetId === state.loadedHistId) {
        const blob = new Blob([JSON.stringify(state.selectedHistDoc, null, 2)], { type: "application/json" });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = `${targetId}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
      }
    } else if (act === "delete-hist") {
      const targetId = el.dataset.histId || state.loadedHistId;
      if (state.selectedHistLoading || !targetId || targetId !== state.loadedHistId) {
        return;
      }
      if (String(targetId).startsWith("demo_hist_")) {
        toast("预览模式下不删除演示战报");
        return;
      }
      historyLoadGen += 1;
      try {
        const res = await apiFetch(`/api/live/history/${encodeURIComponent(targetId)}`, { method: "DELETE" });
        if (res && res.ok === false) {
          toast(res.error || res.message || "删除历史记录失败");
          return;
        }
        state.selectedHistId = null;
        state.loadedHistId = null;
        state.selectedHistDoc = null;
        state.selectedHistLoading = false;
        await refreshHistory();
        toast("已删除历史记录");
      } catch (_) {
        toast("删除历史记录失败");
      }
    }
  }
});

document.addEventListener("pointerdown", (e) => {
  const el = e.target;
  if (el && el.dataset && el.dataset.trainerSlider) {
    activeSliderKeys.add(el.dataset.trainerSlider);
  } else if (el && el.dataset && el.dataset.hudOpacity) {
    activeHudOpacityDragging = true;
  }
});

const clearActiveSliderDrag = () => {
  activeSliderKeys.clear();
  activeHudOpacityDragging = false;
};
window.addEventListener("pointerup", clearActiveSliderDrag);
window.addEventListener("pointercancel", clearActiveSliderDrag);
window.addEventListener("blur", clearActiveSliderDrag);

document.addEventListener("input", (e) => {
  const el = e.target;
  if (!el || !el.dataset) return;
  if (el.dataset.historySearch) {
    state.historySearch = el.value;
    render({ source: "history-filter" });
  } else if (el.dataset.hudOpacity) {
    state.hudOpacity = Number(el.value);
    localStorage.setItem("ak_hud_opacity", String(state.hudOpacity));
    postNative({ type: "set_hud_opacity", opacity: state.hudOpacity });
    const valEl = document.querySelector('[data-slot="hud-opacity-val"]');
    if (valEl) valEl.textContent = `${state.hudOpacity}%`;
    if (VIEW_MODE === "hud") render({ source: "opacity" });
  } else if (el.dataset.trainerSlider) {
    const key = el.dataset.trainerSlider;
    const val = Number(el.value);
    activeSliderKeys.add(key);
    if (state.snapshot && state.snapshot.trainer) state.snapshot.trainer[key] = val;
    const label = document.querySelector(`[data-trainer-slider-val="${key}"]`);
    if (label && Number.isFinite(val)) {
      label.textContent = key === "damage_mult" ? `${val.toFixed(1)}x` : `${val.toFixed(2)}x`;
    }
  }
});

document.addEventListener("change", async (e) => {
  const el = e.target;
  if (!el || !el.dataset) return;
  if (el.dataset.hudOpacity) {
    activeHudOpacityDragging = false;
    return;
  }
  if (el.dataset.trainerSlider) {
    const key = el.dataset.trainerSlider;
    const val = Number(el.value);
    activeSliderKeys.delete(key);
    if (state.demoMode) {
      toast("预览模式下不修改实机数值");
      return;
    }
    try {
      const res = await apiFetch("/api/live/trainer/state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: val }),
      });
      if (res && res.ok === false) {
        toast(res.error || res.message || "修改器数值被拒绝");
      }
    } catch (_) {
      toast("修改器数值同步失败");
    }
  }
});

// HTML5 Canvas Timeline hover crosshair (updates only canvas + floating HUD + Gantt cursor; zero DOM teardown)
document.addEventListener("mousemove", (e) => {
  const wrap = e.target.closest("[data-timeline-wrap]");
  for (const k of ["live", "hist", "rail"]) {
    if ((!wrap || wrap.dataset.timelineWrap !== k) && state.hoverChartByKind[k] !== null) {
      state.hoverChartByKind[k] = null;
      updateTimelineHoverDom(k);
    }
  }
  if (!wrap) return;
  if (e.target.closest(".timeline-toolbar")) return;

  const kind = wrap.dataset.timelineWrap;
  const snap = getSnapForChartKind(kind);
  const pts = Array.isArray(snap && snap.timeline) ? snap.timeline : [];
  if (pts.length < 2) return;

  const canvas = wrap.querySelector(`[data-timeline-canvas="${kind}"]`);
  const compact = canvas && canvas.dataset.compact === "1";
  const rect = (canvas || wrap).getBoundingClientRect();
  const padL = compact ? 8 : GANTT_PAD_L;
  const padR = compact ? 8 : GANTT_PAD_R;
  const plotW = Math.max(1, rect.width - padL - padR);
  const relX = e.clientX - rect.left - padL;
  if (relX < -6 || relX > plotW + 6) {
    if (state.hoverChartByKind[kind] !== null) {
      state.hoverChartByKind[kind] = null;
      updateTimelineHoverDom(kind);
    }
    return;
  }

  const ratio = Math.max(0, Math.min(1, relX / plotW));
  const { t0, t1 } = getTimelineBounds(snap);
  const targetT = t0 + ratio * (t1 - t0);

  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.abs((Number(pts[i].t) || 0) - targetT);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  if (state.hoverChartByKind[kind] !== bestIdx) {
    state.hoverChartByKind[kind] = bestIdx;
    updateTimelineHoverDom(kind);
  }
});

document.addEventListener("mouseleave", () => {
  for (const k of ["live", "hist", "rail"]) {
    if (state.hoverChartByKind[k] !== null) {
      state.hoverChartByKind[k] = null;
      updateTimelineHoverDom(k);
    }
  }
});

window.addEventListener("resize", () => {
  syncAllTimelineCanvases();
});

// Native window drag for frameless transparent HUD
document.addEventListener("mousedown", (e) => {
  if (VIEW_MODE === "hud" && !state.hudLocked && e.target.closest("[data-drag-region]") && !e.target.closest("button")) {
    postNative({ type: "drag_hud" });
  }
});

// Companion HUD auto-height fit & ImGui HUD mutual exclusion
let hudWindowVisible = VIEW_MODE === "hud";
let hudNeedsMutexSync = VIEW_MODE === "hud";
let lastReportedHudHeight = 0;
let hudResizeRaf = 0;

function scheduleHudWindowResize(force = false) {
  if (VIEW_MODE !== "hud" || !IS_COMPANION) return;
  if (hudResizeRaf) return;
  hudResizeRaf = requestAnimationFrame(() => {
    hudResizeRaf = 0;
    const rootEl = document.querySelector(".hud-root");
    if (!rootEl) return;
    const rect = rootEl.getBoundingClientRect();
    const h = Math.max(72, Math.min(440, Math.ceil(rect.height + 2)));
    if (force || Math.abs(h - lastReportedHudHeight) >= 2) {
      lastReportedHudHeight = h;
      postNative({ type: "resize_hud", height: h });
    }
  });
}

function syncHudMutualExclusion(snap) {
  if (VIEW_MODE !== "hud" || !hudWindowVisible || !hudNeedsMutexSync) return;
  if (!state.connected || state.demoMode || !snap) return;
  hudNeedsMutexSync = false;
  if (snap.hud_visible === true) {
    apiFetch("/api/live/dps/hud", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visible: false }),
    }).catch(() => {});
  }
}

// Receive native Companion shell broadcasts (theme sync / lock sync / opacity / visibility)
function handleNativeBroadcast(msg) {
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "hud_lock_state") {
    state.hudLocked = Boolean(msg.locked);
    render();
  } else if (msg.type === "hud_visibility") {
    const vis = Boolean(msg.visible);
    hudWindowVisible = vis;
    if (vis) {
      hudNeedsMutexSync = true;
      syncHudMutualExclusion(state.snapshot);
      scheduleHudWindowResize(true);
    } else {
      hudNeedsMutexSync = false;
    }
  } else if (msg.type === "companion_state") {
    const comp = msg.companion && typeof msg.companion === "object" ? msg.companion : msg;
    if (typeof comp.hud_locked === "boolean") {
      state.hudLocked = comp.hud_locked;
      render();
    }
  } else if (msg.type === "theme_sync" && msg.theme) {
    state.theme = msg.theme;
    document.documentElement.dataset.theme = state.theme;
    render();
  } else if (msg.type === "hud_opacity" && typeof msg.opacity === "number") {
    state.hudOpacity = msg.opacity;
    render({ source: VIEW_MODE === "hud" ? "opacity" : "snapshot" });
  }
}
window.addEventListener("ak-native-msg", (evt) => handleNativeBroadcast(evt.detail));
if (window.chrome && window.chrome.webview) {
  window.chrome.webview.addEventListener("message", (evt) => handleNativeBroadcast(evt.data));
}

// ==================== SSE STREAM + HEARTBEAT + AUTO RECONNECT ====================
let sse = null;
let probedAdmin = false;
let heartbeatTimer = 0;
let reconnectTimer = 0;
const HEARTBEAT_TIMEOUT_MS = 4500;

function clearHeartbeatWatchdog() {
  if (heartbeatTimer) {
    clearTimeout(heartbeatTimer);
    heartbeatTimer = 0;
  }
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = 0;
    connectStream();
  }, delayMs);
}

function markStreamDisconnected(delayMs) {
  clearHeartbeatWatchdog();
  state.connected = false;
  state.stale = true;
  probedAdmin = false;
  state.adminOnline = false;
  if (sse) {
    try { sse.close(); } catch (_) {}
    sse = null;
  }
  render({ source: "snapshot" });
  scheduleReconnect(delayMs);
}

function resetHeartbeatWatchdog() {
  clearHeartbeatWatchdog();
  heartbeatTimer = setTimeout(() => {
    heartbeatTimer = 0;
    markStreamDisconnected(1800);
  }, HEARTBEAT_TIMEOUT_MS);
}

function connectStream() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = 0;
  }
  clearHeartbeatWatchdog();
  if (sse) {
    try { sse.close(); } catch (_) {}
    sse = null;
  }
  try {
    sse = new EventSource(`${BRIDGE_BASE}/api/live/stream`);
    resetHeartbeatWatchdog();
    sse.addEventListener("snapshot", (ev) => {
      try {
        const snap = JSON.parse(ev.data);
        const wasOffline = !state.connected || state.stale;
        state.connected = true;
        state.stale = false;
        state.lastSnapshotAt = Date.now();
        state.snapshot = snap;
        resetHeartbeatWatchdog();
        if (wasOffline) {
          probedAdmin = false;
          state.adminOnline = false;
          if (VIEW_MODE === "hud" && hudWindowVisible) {
            hudNeedsMutexSync = true;
          }
        }
        syncHudMutualExclusion(snap);
        if (!probedAdmin && snap.mode === "full" && snap.admin_url) {
          const safeAdmin = sanitizeLoopbackOrigin(snap.admin_url);
          probedAdmin = true;
          if (safeAdmin) {
            state.adminUrl = safeAdmin;
            probeAdminServer(safeAdmin);
          }
        }
        if (!state.demoMode) render({ source: "snapshot" });
      } catch (_) {}
    });
    sse.onerror = () => {
      markStreamDisconnected(1800);
    };
  } catch (_) {
    markStreamDisconnected(2000);
  }
}

render();
if (companionChannel && VIEW_MODE !== "console") {
  companionChannel.postMessage({ type: "request_state" });
}
connectStream();
