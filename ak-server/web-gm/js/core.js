/* ArknightsCS Web GM — Core State, Helpers & Hooks (Layer 0) */

export const state = {
  playerId: "",
  playerEpoch: 0,
  status: null,
  rlv2: null,
  trainer: null,
  specialOps: null,
  lastImportPreview: null,
  relicTheme: "rogue_5",
  endingsTheme: "",
  seasons: null,
  gachaPools: [],
  selectedPoolId: "",
  illustDataBase64: "",
  illustFiles: [],
  slots: [],
  modOps: [],
  selectedModOp: null,
  activeMods: {},
  activeModsRev: 0,
  modLoaderEnabled: false,
  modAbPacks: [],
  replays: [],
  studioPacks: [],
  studioPack: null,
  studioPackOriginalId: "",
  studioZoneIdx: 0,
  studioSelectedNodeId: "",
  studioLinkMode: false,
  studioLinkSourceId: "",
  studioDrag: null,
  studioRules: null,
  studioTechNodes: [],
  studioTechTotal: 20,
  studioSubView: "map",
  studioSummary: null,
  studioStories: [],
  studioStory: null,
  studioStoryOriginalId: "",
  studioActiveStoryId: "",
  studioSelectedSceneIdx: 0,
  studioChars: [],
  studioChar: null,
  studioCharOriginalId: "",
  studioIllustList: [],
  studioLevels: [],
  studioLevel: null,
  studioLevelOriginalId: "",
  studioDirty: {
    pack: false,
    story: false,
    char: false,
    level: false,
  },
  studioLevelMode: "paint",
  studioActiveTile: "tile_road",
  studioSelectedRouteIdx: 0,
  studioLevelPainting: false,
  studioLevelBindings: [],
  studioEnemyCache: {},
  studioLevelSim: {
    playing: false,
    t: 0,
    maxT: 30,
    speed: 1,
    rafId: 0,
    lastFrameTs: 0,
  },
  studioSimConfig: null,
  reports: [],
  selectedReportId: "",
  selectedReport: null,
};

export const TRAINER_TOGGLES = [
  { key: "god_mode", label: "我方无敌 (god_mode)", desc: "干员免疫致死与伤害" },
  { key: "instant_kill", label: "一击必杀 (instant_kill)", desc: "任意攻击秒杀敌人" },
  { key: "zero_cost", label: "0 费用部署 (zero_cost)", desc: "部署干员不消耗费用" },
  { key: "zero_deploy_cnt", label: "无限部署位 (zero_deploy_cnt)", desc: "部署不占用人口上限" },
  { key: "deploy_everywhere", label: "全地形部署 (deploy_everywhere)", desc: "高台/地面任意位置可下" },
  { key: "zero_cooldown", label: "0 再部署冷却 (zero_cooldown)", desc: "撤退/阵亡立即再部署" },
  { key: "no_sp", label: "无限技力 / 秒开技能 (no_sp)", desc: "技能无需技力冷却" },
  { key: "unlimited_ammo", label: "无限弹药 (unlimited_ammo)", desc: "弹药类技能永不消耗" },
  { key: "unlimited_token", label: "无限召唤物 (unlimited_token)", desc: "召唤物数量无上限" },
  { key: "withdraw_everything", label: "强制可撤退 (withdraw_everything)", desc: "允许撤退不可撤退单位" },
  { key: "heal_everyone", label: "可治疗绝食干员 (heal_everyone)", desc: "允许医疗奶绝食/召唤物" },
  { key: "pause_deploy", label: "暂停部署 (pause_deploy)", desc: "暂停期间自由部署/开技能" },
  { key: "global_range", label: "全图攻击范围 (global_range)", desc: "攻击范围覆盖全地图" },
  { key: "anti_air", label: "全员对空 (anti_air)", desc: "近战/地面单位可攻击无人机" },
  { key: "true_aoe", label: "全员群攻 (true_aoe)", desc: "单体攻击变为范围群体伤害" },
  { key: "no_ban_card", label: "无视禁卡 (no_ban_card)", desc: "解除合约/关卡干员禁用" },
  { key: "allow_dup_char", label: "允许同名异格同队 (allow_dup_char)", desc: "解除同名干员编队限制" },
  { key: "auto_skill", label: "自动开技能 (auto_skill)", desc: "技能就绪时自动释放" },
  { key: "vision", label: "全图视野 (vision)", desc: "驱散肉鸽/关卡迷雾视野" },
];

export const SPECIAL_OP_GROUP_TITLES = {
  elite_6star: "6★ 精英干员（肉鸽限定）",
  elite_5star: "5★ 精英干员",
  special_npc: "特殊 NPC / 联动干员",
  reserve: "3★ / 4★ 预备干员",
};

export function $(id) {
  return document.getElementById(id);
}

export function esc(str) {
  return String(str == null ? "" : str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function toast(msg, kind = "ok") {
  const container = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

export function bumpPlayerEpoch() {
  state.playerEpoch = (state.playerEpoch || 0) + 1;
  return state.playerEpoch;
}

export function isStalePlayerEpoch(reqEpoch, reqPlayerId) {
  if (reqEpoch !== state.playerEpoch) return true;
  if (reqPlayerId !== undefined && reqPlayerId !== state.playerId) return true;
  return false;
}

export function formatApiErrorDetail(rawDetail, fallback = "Request failed") {
  if (rawDetail == null || rawDetail === "") return fallback;
  if (typeof rawDetail === "string") return rawDetail;
  if (Array.isArray(rawDetail)) {
    const parts = rawDetail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const loc = Array.isArray(item.loc)
            ? item.loc.filter((seg) => seg !== "body").join(".")
            : "";
          const msg = item.msg || item.message || JSON.stringify(item);
          return loc ? `${loc}: ${msg}` : String(msg);
        }
        return String(item);
      })
      .filter(Boolean);
    return parts.length ? parts.join("; ") : fallback;
  }
  if (typeof rawDetail === "object") {
    return rawDetail.msg || rawDetail.message || JSON.stringify(rawDetail);
  }
  return String(rawDetail);
}

export async function api(path, opts = {}) {
  const fetchOpts = {
    method: opts.method || "GET",
    headers: { "Content-Type": "application/json" },
  };
  if (opts.body !== undefined) {
    fetchOpts.body = JSON.stringify(opts.body);
  }
  const resp = await fetch(path, fetchOpts);
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    const detail = formatApiErrorDetail(data.detail ?? data.error, `HTTP ${resp.status}`);
    throw new Error(detail);
  }
  return data;
}

export function qp(params) {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  });
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export function fmtTime(ts) {
  if (!ts) return "--";
  const d = new Date(ts * 1000);
  return d.toLocaleString("zh-CN", { hour12: false });
}


export function normalizeStars(item) {
  if (typeof item.stars === "number" && item.stars >= 1) return item.stars;
  const r = item.rarity;
  if (typeof r === "string") {
    const m = r.match(/TIER_(\d)/i);
    if (m) return parseInt(m[1], 10);
    const n = parseInt(r, 10);
    if (!Number.isNaN(n)) return n <= 2 ? n + 1 : n;
  }
  if (typeof r === "number") {
    return r <= 2 ? r + 1 : r;
  }
  return 3;
}

export function safeNum(val, fallback) {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function fmtNum(val, digits = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return "--";
  if (digits === 0) return String(Math.round(n));
  return String(Number(n.toFixed(digits)));
}

export function clampStars(val) {
  return Math.max(0, Math.min(6, Number(val) || 0));
}

export const hooks = {
  refreshAll: null,
  loadStudioAll: null,
  stopLevelSim: null,
};
