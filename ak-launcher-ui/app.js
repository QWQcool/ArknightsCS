/* ============================================================================
 * ArknightsCS Terra Luminous Glass Official Spine Launcher — UI Controller
 * 100% Offline: Pure local HTML5/CSS/JS + local Spine 3.8 WebGL runtime.
 * ============================================================================ */

(function initLauncherApp(global) {
  "use strict";

  const THEMES = global.AK_THEMES;
  const PARTICLES = global.AK_PARTICLES;
  const SPINE_MOD = global.AK_SPINE_STAGE;

  const DEFAULT_DYNCHAR_ID = "char_1037_amiya3_sale#13";
  const DEFAULT_CHARART_ID = "char_1037_amiya3";
  const DEFAULT_HOMEBG_ID = "bg_laterano_1";

  const DEFAULT_SETTINGS = {
    exe_path: "",
    mode: "Native",
    theme: "sky_academy",
    custom_bg_url: "",
    custom_bg_kind: "",
    custom_hero_url: "",
    hide_hero: false,
    popout_enabled: true,
    parallax_enabled: true,
    particles_enabled: true,
    bg_blur: 0,
    bg_brightness: 100,
    hero_transform: {
      x: 0,
      y: 0,
      scale: 1,
      flip_x: false
    },
    disable_imgui: false,
    no_battle_trainer: false,
    no_admin: false,
    keep_server: false,
    auto_open_hud: false,
    auto_open_rail: false,
    auto_open_web_gm: false,
    visual_mode: "ak_spine",
    ak_dynchar_id: DEFAULT_DYNCHAR_ID,
    ak_charart_id: DEFAULT_CHARART_ID,
    ak_charart_variant: "",
    ak_homebg_id: DEFAULT_HOMEBG_ID,
    glass_tone: "auto",
    voice_enabled: true,
    voice_lang: "cn",
    voice_volume: 0.85,
    spine_anim_speed: 1.0,
    sidebar_default_open: false,
    favorite_operators: [],
    random_fav_on_start: false,
    carousel_interval_sec: 0,
    bgm_enabled: false,
    bgm_volume: 0.4,
    bgm_track: "synth_terra",
    mute_bgm_in_game: true,
    close_to_tray: true,
    auto_companion_on_game: true
  };

  const MODE_META = {
    Native: {
      desc: "本地私服 + Web GM + 肉鸽导演 + 修改器",
      ctaSub: "私服 · Native"
    },
    Standalone: {
      desc: "不改官服联网 · 仅挂 DPS 监视 / 修改器 / 伴侣 HUD",
      ctaSub: "官服 · Standalone"
    }
  };

  const ACTION_LABELS = {
    launch: "启动游戏",
    setup_pc: "安装/更新客户端注入",
    restore_pc: "还原原版备份",
    check_symbols: "客户端符号自检",
    check_version_status: "检测版本状态",
    verify_client_symbols: "客户端符号体检",
    sync_gamedata: "同步最新数据表",
    build_native: "重编 Native DLL",
    open_web_gm: "打开 Web GM 控制台",
    open_folder: "打开本地目录"
  };

  const QUICK_NON_BLOCKING_TASKS = new Set(["open_web_gm", "open_folder"]);

  const SCENE_TONE_HINTS = {
    bg_lonetrail_1: "dark",
    bg_laterano_1: "light",
    bg_elitelounge_1: "dark",
    bg_anniversary_1: "light",
    bg_rhodes_day: "light",
    bg_siesta_1: "light",
    bg_dossoles_1: "light",
    bg_kjerag_1: "light",
    bg_rhodes_night: "dark",
    bg_abyssal_1: "dark",
    bg_kazdel_1: "dark"
  };

  const HAS_NATIVE_IPC =
    typeof global.ipc !== "undefined" &&
    global.ipc !== null &&
    typeof global.ipc.postMessage === "function";

  let reqSeq = 0;
  let saveTimer = 0;
  let latestSettingsSaveReqId = "";
  let localSettingsRev = 0;
  let savedSettingsRev = 0;
  let settingsHydrated = false;
  const saveReqRevs = new Map();
  const stateReqStartRev = new Map();
  let restoreConfirmTimer = 0;
  let restoreConfirming = false;
  let heroLoadToken = 0;
  let bgLoadToken = 0;
  let pendingDropPath = "";
  let pendingDropToken = "";
  let quoteIndex = 0;
  let activePanel = ""; // "" | "dock" | "studio" | "settings"
  let activeStudioTab = "operators"; // "operators" | "scenes" | "custom"
  let activeOpSubtab = "spine"; // "spine" | "charart"
  let opSearchQuery = "";
  let sceneSearchQuery = "";
  let opRenderLimit = 60;
  let logOpen = false;
  let pureMode = false;
  let pureModePreviousFocus = null;
  let initialSidebarApplied = false;
  let unlockBannerDismissed = false;
  let lastPokeMs = 0;
  let isHeroDragging = false;
  let pendingPokeTimer = 0;
  let cancelActiveHeroDrag = () => {};
  let transformHudTimer = 0;
  let subtitleFadeTimer = 0;
  let spineLoadGen = 0;
  let opFavFilterOnly = false;
  let initialRandomFavDone = false;
  let carouselTimer = 0;
  let windowHiddenToTray = false;
  let pendingDroppedAudioFallback = null;

  let particleEngine = null;
  let spineStage = null;

  const BUILTIN_SYNTH_TRACKS = [
    {
      id: "synth_terra",
      label: "✦ 泰拉星穹环境音 (内置离线合成)"
    },
    {
      id: "synth_rhodes",
      label: "✦ 罗德岛静谧夜航 (内置离线合成)"
    }
  ];

  const bgmState = {
    tracksLoaded: false,
    customTracks: [],
    akTracks: [],
    extractingBgmId: "",
    failedAkBgmIds: new Set(),
    mutedByGame: false,
    playing: false,
    activeMode: "", // "" | "synth" | "audio"
    activeTrackId: "",
    audio: typeof Audio !== "undefined" ? new Audio() : null,
    fadeTimer: 0,
    audioCtx: null,
    synthSession: null,
    pendingUnlock: false,
    deleteFallbackTimer: 0
  };

  const DOUBLE_CLICK_DELAY_MS = 260;

  // Locally created blob URLs & failure/attempt guards
  const localBlobUrls = new Set();
  const failedSpineLoadKeys = new Set();
  const failedSpineCharartAttempted = new Set();
  const voiceFetchAttempted = new Set();
  const voiceFetchInFlight = new Set();

  // Preview query overrides (used for browser preview & headless Chromium QA)
  const previewHints = {
    glassOverride: "",
    spineBase: "",
    homebgUrl: "",
    voiceBase: "",
    noClient: false,
    previewStage: false,
    panelParam: "",
    pureParam: false,
    mockCandidates: false
  };

  // In-memory extracted official asset caches
  const dyncharCache = new Map(); // id -> { base_url, manifest }
  const charartCache = new Map(); // id -> { base_url, manifest }
  const homebgCache = new Map(); // id -> { url, manifest }
  const voiceCache = new Map(); // `${char_id}|${lang}` -> { base_url, manifest }

  const pendingVoicePlay = { key: "", kind: "" };

  // Voice playback state
  const voicePlayer = {
    audio: typeof Audio !== "undefined" ? new Audio() : null,
    playing: false,
    activeClip: null,
    cursor: 0
  };

  const appState = {
    repo_root: "",
    exe_path: "",
    exe_exists: false,
    client_type: "",
    dll_boot_ok: false,
    dll_mod_ok: false,
    dll_patched_in_game: false,
    server_running: false,
    admin_running: false,
    bridge_running: false,
    game_running: false,
    ak_cache_bytes: 0,
    ak_client_assets_ready: false,
    ak_bundled_assets_ready: false,
    active_task: null,
    settings: cloneSettings(DEFAULT_SETTINGS),
    custom_media: [],
    illust_gallery: [],
    companion: {
      console_visible: false,
      rail_visible: false,
      hud_visible: false,
      hud_locked: false
    },
    player_id: "",
    slots: [],
    active_slot_id: "",
    logs: [],
    catalog: {
      loaded: false,
      loading: false,
      available: false,
      reason: "",
      default_dynchar_id: DEFAULT_DYNCHAR_ID,
      default_homebg_id: DEFAULT_HOMEBG_ID,
      voice_langs: ["cn", "jp"],
      dynchars: [],
      chararts: [],
      home_bgs: []
    },
    loadingDyncharId: "",
    loadingCharartId: "",
    loadingHomebgId: "",
    activeSpineBaseKey: "",
    pendingSpineBaseKey: "",
    activeHomebgSuggestedGlass: "",
    sentinel: {
      checkingVersion: false,
      syncingGamedata: false,
      verifyingSymbols: false,
      versionReqId: "",
      syncReqId: "",
      symbolReqId: "",
      lastSyncDoneReqId: "",
      lastSyncDoneAt: 0,
      versionState: null, // { ok, data, error, diffSummary, clientVersionChanged }
      symbolState: null,  // { ok, data, error, legacyImports }
      detailsExpanded: false
    }
  };

  // Cached DOM references
  const dom = {};

  function $(id) {
    return document.getElementById(id);
  }

  function clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  }

  function isApprovedLocalHost(hostname) {
    const h = String(hostname || "").toLowerCase();
    return (
      h === "127.0.0.1" ||
      h === "localhost" ||
      h === "[::1]" ||
      h === "::1" ||
      h === "aklauncher.localhost"
    );
  }

  function isApprovedLocalUrl(rawUrl) {
    const s = String(rawUrl || "").trim();
    if (!s || s.startsWith("//")) return false;
    if (s.startsWith("blob:")) {
      return localBlobUrls.has(s);
    }
    try {
      const u = new URL(s, global.location.origin);
      if (u.protocol === "aklauncher:") {
        return true;
      }
      if (u.protocol === "http:") {
        return isApprovedLocalHost(u.hostname);
      }
      if (u.protocol === "file:") {
        return global.location.protocol === "file:";
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function sanitizeLocalMediaUrl(rawUrl) {
    const s = String(rawUrl || "").trim();
    if (!s) return "";
    return isApprovedLocalUrl(s) ? s : "";
  }

  function cloneSettings(src) {
    const s = src && typeof src === "object" ? src : {};
    const ht = s.hero_transform && typeof s.hero_transform === "object" ? s.hero_transform : {};
    const vMode =
      s.visual_mode === "ak_spine" ||
      s.visual_mode === "ak_static" ||
      s.visual_mode === "builtin" ||
      s.visual_mode === "custom"
        ? s.visual_mode
        : DEFAULT_SETTINGS.visual_mode;
    const gTone =
      s.glass_tone === "light" || s.glass_tone === "dark" ? s.glass_tone : "auto";

    const rawMode =
      typeof s.mode === "string" && s.mode.trim()
        ? s.mode.trim()
        : typeof s.launch_mode === "string" && s.launch_mode.trim()
          ? s.launch_mode.trim()
          : "";
    const normalizedMode = rawMode.toLowerCase() === "standalone" ? "Standalone" : "Native";

    return {
      exe_path: typeof s.exe_path === "string" ? s.exe_path : DEFAULT_SETTINGS.exe_path,
      mode: normalizedMode,
      theme:
        typeof s.theme === "string" && THEMES && THEMES.map[s.theme]
          ? s.theme
          : DEFAULT_SETTINGS.theme,
      custom_bg_url: typeof s.custom_bg_url === "string" ? sanitizeLocalMediaUrl(s.custom_bg_url) : "",
      custom_bg_kind: typeof s.custom_bg_kind === "string" ? s.custom_bg_kind : "",
      custom_hero_url: typeof s.custom_hero_url === "string" ? sanitizeLocalMediaUrl(s.custom_hero_url) : "",
      hide_hero: Boolean(s.hide_hero),
      popout_enabled: s.popout_enabled === undefined ? true : Boolean(s.popout_enabled),
      parallax_enabled: s.parallax_enabled === undefined ? true : Boolean(s.parallax_enabled),
      particles_enabled: s.particles_enabled === undefined ? true : Boolean(s.particles_enabled),
      bg_blur: clampNum(s.bg_blur, 0, 12, 0),
      bg_brightness: clampNum(s.bg_brightness, 60, 120, 100),
      hero_transform: {
        x: clampNum(ht.x, -500, 500, 0),
        y: clampNum(ht.y, -500, 500, 0),
        scale: clampNum(ht.scale, 0.4, 2.4, 1),
        flip_x: Boolean(ht.flip_x)
      },
      disable_imgui: Boolean(s.disable_imgui),
      no_battle_trainer: Boolean(s.no_battle_trainer),
      no_admin: Boolean(s.no_admin),
      keep_server: Boolean(s.keep_server),
      auto_open_hud: Boolean(s.auto_open_hud),
      auto_open_rail: Boolean(s.auto_open_rail),
      auto_open_web_gm: Boolean(s.auto_open_web_gm),
      visual_mode: vMode,
      ak_dynchar_id:
        typeof s.ak_dynchar_id === "string" && s.ak_dynchar_id
          ? s.ak_dynchar_id
          : DEFAULT_DYNCHAR_ID,
      ak_charart_id:
        typeof s.ak_charart_id === "string" && s.ak_charart_id
          ? s.ak_charart_id
          : DEFAULT_CHARART_ID,
      ak_charart_variant: typeof s.ak_charart_variant === "string" ? s.ak_charart_variant : "",
      ak_homebg_id:
        typeof s.ak_homebg_id === "string" && s.ak_homebg_id
          ? s.ak_homebg_id
          : DEFAULT_HOMEBG_ID,
      glass_tone: gTone,
      voice_enabled: s.voice_enabled === undefined ? true : Boolean(s.voice_enabled),
      voice_lang: typeof s.voice_lang === "string" && s.voice_lang ? s.voice_lang : "cn",
      voice_volume: clampNum(s.voice_volume, 0, 1, 0.85),
      spine_anim_speed: clampNum(s.spine_anim_speed, 0.5, 1.5, 1.0),
      sidebar_default_open: Boolean(s.sidebar_default_open),
      favorite_operators: normalizeFavoriteList(s.favorite_operators),
      random_fav_on_start: Boolean(s.random_fav_on_start),
      carousel_interval_sec: clampNum(
        Math.round(Number(s.carousel_interval_sec) || 0),
        0,
        86400,
        0
      ),
      bgm_enabled: Boolean(s.bgm_enabled),
      bgm_volume: normalizeUnitVolume(s.bgm_volume, 0.4),
      bgm_track:
        typeof s.bgm_track === "string" && s.bgm_track.trim()
          ? s.bgm_track.trim()
          : DEFAULT_SETTINGS.bgm_track,
      mute_bgm_in_game:
        s.mute_bgm_in_game === undefined ? true : Boolean(s.mute_bgm_in_game),
      close_to_tray: s.close_to_tray === undefined ? true : Boolean(s.close_to_tray),
      auto_companion_on_game:
        s.auto_companion_on_game === undefined ? true : Boolean(s.auto_companion_on_game)
    };
  }

  function normalizeFavoriteList(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    const out = [];
    raw.forEach((item) => {
      if (typeof item === "string") {
        const trimmed = item.trim();
        if (trimmed && !seen.has(trimmed)) {
          seen.add(trimmed);
          out.push(trimmed);
        }
      }
    });
    return out;
  }

  function normalizeUnitVolume(raw, fallback) {
    if (raw === undefined || raw === null || raw === "") return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    if (n > 1) return Math.round(clampNum(n / 100, 0, 1, fallback) * 100) / 100;
    return Math.round(clampNum(n, 0, 1, fallback) * 100) / 100;
  }

  function isAudioPath(pathOrUrl) {
    return /\.(mp3|ogg|wav|flac|m4a)(\?|#|$)/i.test(String(pathOrUrl || ""));
  }

  function isVideoPath(pathOrUrl) {
    return /\.(mp4|webm)(\?|#|$)/i.test(String(pathOrUrl || ""));
  }

  function baseName(filePath) {
    const clean = String(filePath || "").replace(/\\/g, "/");
    const idx = clean.lastIndexOf("/");
    return idx >= 0 ? clean.slice(idx + 1) : clean;
  }

  function ensureTrailingSlash(u) {
    const s = String(u || "").trim();
    if (!s) return "";
    return s.endsWith("/") ? s : `${s}/`;
  }

  function joinCacheUrl(base, file) {
    const cleanFile = String(file || "").replace(/^\/+/, "");
    const encoded = cleanFile
      .split("/")
      .map((seg) => encodeURIComponent(seg))
      .join("/");
    return `${ensureTrailingSlash(base)}${encoded}`;
  }

  function formatBytes(bytes) {
    const n = Number(bytes) || 0;
    if (n <= 0) return "0 MB";
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function formatTimeNow() {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const ss = String(d.getSeconds()).padStart(2, "0");
    return `${hh}:${mm}:${ss}`;
  }

  function shortClientLabel(clientType, exePath, exeExists) {
    if (!exePath || !exeExists) return "未选择";
    const s = String(clientType || exePath).toLowerCase();
    if (s.includes("bili")) return "B服客户端";
    return "官服客户端";
  }

  function langShortLabel(lang) {
    const l = String(lang || "cn").toLowerCase();
    if (l === "jp") return "日";
    if (l === "en") return "英";
    if (l === "kr") return "韩";
    return "中";
  }

  function inferSceneTone(sceneItem, cachedManifest) {
    if (cachedManifest && (cachedManifest.suggested_glass === "light" || cachedManifest.suggested_glass === "dark")) {
      return cachedManifest.suggested_glass;
    }
    const id = sceneItem && sceneItem.id ? String(sceneItem.id).toLowerCase() : "";
    if (SCENE_TONE_HINTS[id]) return SCENE_TONE_HINTS[id];
    if (sceneItem && (sceneItem.suggested_glass === "light" || sceneItem.suggested_glass === "dark")) {
      return sceneItem.suggested_glass;
    }
    const text = `${id} ${(sceneItem && sceneItem.name) || ""}`.toLowerCase();
    if (/(night|dark|abyss|shadow|kazdel|dusk|midnight|暮|夜|暗|渊)/.test(text)) {
      return "dark";
    }
    return "light";
  }

  /* ==========================================================================
   * IPC Bridge (+ High-Fidelity Browser Preview Mock Mode)
   * ========================================================================== */
  function sendIpc(payload) {
    const msg = Object.assign({ reqId: `req_${++reqSeq}` }, payload);
    if (msg.type === "get_state") {
      stateReqStartRev.set(msg.reqId, localSettingsRev);
      if (stateReqStartRev.size > 64) {
        const oldestKey = stateReqStartRev.keys().next().value;
        stateReqStartRev.delete(oldestKey);
      }
    }
    if (HAS_NATIVE_IPC) {
      try {
        global.ipc.postMessage(JSON.stringify(msg));
      } catch (err) {
        appendLog("ipc", `IPC 发送失败: ${String(err)}`, "error");
      }
      return msg.reqId;
    }
    handleMockIpc(msg);
    return msg.reqId;
  }

  function sendSentinelIpc(cmdName, extra) {
    const id = `req_${++reqSeq}`;
    const msg = Object.assign(
      {
        type: cmdName,
        cmd: cmdName,
        reqId: id,
        req_id: id
      },
      extra || {}
    );
    if (HAS_NATIVE_IPC) {
      try {
        global.ipc.postMessage(JSON.stringify(msg));
      } catch (err) {
        appendLog("ipc", `IPC 发送失败: ${String(err)}`, "error");
      }
      return id;
    }
    handleMockIpc(msg);
    return id;
  }

  function dispatchMockEvent(detail) {
    global.setTimeout(() => {
      global.dispatchEvent(new CustomEvent("ak-launcher-msg", { detail }));
    }, 30);
  }

  const MOCK_CATALOG = {
    default_dynchar_id: DEFAULT_DYNCHAR_ID,
    default_homebg_id: DEFAULT_HOMEBG_ID,
    voice_langs: ["cn", "jp"],
    dynchars: [
      {
        id: "char_1037_amiya3_sale#13",
        safe_id: "char_1037_amiya3_sale__13",
        char_id: "char_1037_amiya3",
        name: "阿米娅(医疗)",
        appellation: "Amiya (Medic)",
        skin_name: "寰宇独奏",
        skin_group: "音律联觉",
        label: "医疗升变阿米娅 · 寰宇独奏",
        rarity: 5,
        profession: "MEDIC",
        is_default: true
      },
      {
        id: "char_113_cqbw_2",
        safe_id: "char_113_cqbw_2",
        char_id: "char_113_cqbw",
        name: "W",
        appellation: "W",
        skin_name: "精英二阶",
        skin_group: "默认",
        label: "W · 精英二阶",
        rarity: 6,
        profession: "SNIPER",
        is_default: false
      },
      {
        id: "char_1012_skadi2_2",
        safe_id: "char_1012_skadi2_2",
        char_id: "char_1012_skadi2",
        name: "浊心斯卡蒂",
        appellation: "Skadi the Corrupting Heart",
        skin_name: "精英二阶",
        skin_group: "默认",
        label: "浊心斯卡蒂 · 精英二阶",
        rarity: 6,
        profession: "SUPPORT",
        is_default: false
      },
      {
        id: "char_003_kalts_boc#6",
        safe_id: "char_003_kalts_boc__6",
        char_id: "char_003_kalts",
        name: "凯尔希",
        appellation: "Kal'tsit",
        skin_name: "残余",
        skin_group: "斗争血脉",
        label: "凯尔希 · 残余",
        rarity: 6,
        profession: "MEDIC",
        is_default: false
      },
      {
        id: "char_1014_nearl2_2",
        safe_id: "char_1014_nearl2_2",
        char_id: "char_1014_nearl2",
        name: "耀骑士临光",
        appellation: "Nearl the Radiant Knight",
        skin_name: "精英二阶",
        skin_group: "默认",
        label: "耀骑士临光 · 精英二阶",
        rarity: 6,
        profession: "WARRIOR",
        is_default: false
      },
      {
        id: "char_1013_chen2_2",
        safe_id: "char_1013_chen2_2",
        char_id: "char_1013_chen2",
        name: "假日威龙陈",
        appellation: "Ch'en the Holungday",
        skin_name: "精英二阶",
        skin_group: "默认",
        label: "假日威龙陈 · 精英二阶",
        rarity: 6,
        profession: "SNIPER",
        is_default: false
      },
      {
        id: "char_2023_ling_2",
        safe_id: "char_2023_ling_2",
        char_id: "char_2023_ling",
        name: "令",
        appellation: "Ling",
        skin_name: "精英二阶",
        skin_group: "默认",
        label: "令 · 精英二阶",
        rarity: 6,
        profession: "SUPPORT",
        is_default: false
      },
      {
        id: "char_4058_pepe_2",
        safe_id: "char_4058_pepe_2",
        char_id: "char_4058_pepe",
        name: "佩佩",
        appellation: "Pepe",
        skin_name: "精英二阶",
        skin_group: "默认",
        label: "佩佩 · 精英二阶",
        rarity: 6,
        profession: "WARRIOR",
        is_default: false
      },
      {
        id: "char_1001_amiya2_sale#16",
        safe_id: "char_1001_amiya2_sale__16",
        char_id: "char_1001_amiya2",
        name: "阿米娅(近卫)",
        appellation: "Amiya (Guard)",
        skin_name: "轻拂晨曦",
        skin_group: "音律联觉",
        label: "近卫升变阿米娅 · 轻拂晨曦",
        rarity: 5,
        profession: "WARRIOR",
        is_default: false
      }
    ],
    chararts: [
      {
        id: "char_1037_amiya3",
        safe_id: "char_1037_amiya3",
        name: "阿米娅(医疗)",
        appellation: "Amiya (Medic)",
        rarity: 5,
        profession: "MEDIC"
      },
      {
        id: "char_003_kalts",
        safe_id: "char_003_kalts",
        name: "凯尔希",
        appellation: "Kal'tsit",
        rarity: 6,
        profession: "MEDIC"
      },
      {
        id: "char_1012_skadi2",
        safe_id: "char_1012_skadi2",
        name: "浊心斯卡蒂",
        appellation: "Skadi the Corrupting Heart",
        rarity: 6,
        profession: "SUPPORT"
      },
      {
        id: "char_1014_nearl2",
        safe_id: "char_1014_nearl2",
        name: "耀骑士临光",
        appellation: "Nearl the Radiant Knight",
        rarity: 6,
        profession: "WARRIOR"
      }
    ],
    home_bgs: [
      {
        id: "bg_laterano_1",
        safe_id: "bg_laterano_1",
        name: "拉特兰 · 澄空",
        desc: "阳光穿过大教堂玻璃窗的明亮白昼",
        bg_type: "OFFICIAL",
        suggested_glass: "light",
        is_default: true
      },
      {
        id: "bg_lonetrail_1",
        safe_id: "bg_lonetrail_1",
        name: "孤星 · 星迹",
        desc: "深空观测厅与璀璨星轨",
        bg_type: "OFFICIAL",
        suggested_glass: "dark",
        is_default: false
      },
      {
        id: "bg_elitelounge_1",
        safe_id: "bg_elitelounge_1",
        name: "罗德岛精英休息室",
        desc: "静谧舰桥与室内暖光氛围",
        bg_type: "OFFICIAL",
        suggested_glass: "dark",
        is_default: false
      },
      {
        id: "bg_rhodes_night",
        safe_id: "bg_rhodes_night",
        name: "罗德岛暮夜甲板",
        desc: "星云与舰桥航灯交织的夜色",
        bg_type: "OFFICIAL",
        suggested_glass: "dark",
        is_default: false
      }
    ]
  };

  const mockStore = {
    exe_path: "D:\\Arknights bilibili\\games\\Arknights\\Arknights.exe",
    exe_exists: true,
    client_type: "Bilibili PC",
    dll_boot_ok: true,
    dll_mod_ok: true,
    dll_patched_in_game: true,
    server_running: true,
    admin_running: true,
    bridge_running: true,
    game_running: false,
    ak_cache_bytes: 28 * 1024 * 1024,
    ak_client_assets_ready: true,
    companion: {
      console_visible: false,
      rail_visible: false,
      hud_visible: true,
      hud_locked: false
    },
    settings: cloneSettings(
      Object.assign({}, DEFAULT_SETTINGS, {
        visual_mode: "builtin"
      })
    ),
    custom_media: [],
    custom_bgms: [],
    ak_bgms: [
      {
        id: "ak:m_sys_void",
        bgm_id: "m_sys_void",
        name: "大厅 · 孤星星轨 (官方配乐)",
        cached: false,
        url: ""
      },
      {
        id: "ak:m_sys_title",
        bgm_id: "m_sys_title",
        name: "序曲 · 罗德岛黎明 (官方配乐)",
        cached: false,
        url: ""
      }
    ],
    illust_gallery: [
      {
        filename: "sky_academy_hero.png",
        url: "assets/themes/sky_academy/hero.png",
        char_hint: "晴空看板 · 示例"
      },
      {
        filename: "sakura_breeze_hero.png",
        url: "assets/themes/sakura_breeze/hero.png",
        char_hint: "樱雪看板 · 示例"
      },
      {
        filename: "starlight_harbor_hero.png",
        url: "assets/themes/starlight_harbor/hero.png",
        char_hint: "星港看板 · 示例"
      }
    ],
    player_id: "uid_10001",
    active_slot_id: "slot_full_roster",
    slots: [
      {
        slot_id: "slot_full_roster",
        name: "全图鉴满配档",
        kind: "full",
        note: "全干员精二满潜 + 肉鸽全解锁",
        char_count: 340,
        updated_at: "2026-12-28",
        active: true
      },
      {
        slot_id: "slot_rogue_challenge",
        name: "萨卡兹肉鸽开荒档",
        kind: "custom",
        note: "15 难度分队专练",
        char_count: 128,
        updated_at: "2026-12-27",
        active: false
      },
      {
        slot_id: "slot_fresh_doctor",
        name: "初始纯净开局档",
        kind: "starter",
        note: "从零体验主线",
        char_count: 16,
        updated_at: "2026-12-25",
        active: false
      }
    ]
  };

  function handleMockIpc(req) {
    switch (req.type || req.cmd) {
      case "get_state": {
        mockStore.settings.exe_path = mockStore.exe_path;
        dispatchMockEvent({
          type: "state",
          reqId: req.reqId,
          state: {
            repo_root: "D:\\ArknightsCS",
            exe_path: mockStore.exe_path,
            exe_exists: mockStore.exe_exists,
            client_type: mockStore.client_type,
            dll_boot_ok: mockStore.dll_boot_ok,
            dll_mod_ok: mockStore.dll_mod_ok,
            dll_patched_in_game: mockStore.dll_patched_in_game,
            server_running: mockStore.server_running,
            admin_running: mockStore.admin_running,
            bridge_running: mockStore.bridge_running,
            game_running: mockStore.game_running,
            ak_cache_bytes: mockStore.ak_cache_bytes,
            ak_client_assets_ready: mockStore.ak_client_assets_ready,
            active_task: appState.active_task,
            settings: cloneSettings(mockStore.settings),
            custom_media: mockStore.custom_media.slice(),
            illust_gallery: mockStore.illust_gallery.slice(),
            companion: Object.assign({}, mockStore.companion)
          }
        });
        break;
      }
      case "ak_assets_catalog": {
        if (!mockStore.ak_client_assets_ready) {
          dispatchMockEvent({
            type: "ak_catalog",
            reqId: req.reqId,
            ok: true,
            available: false,
            reason: "game_not_found",
            dynchars: [],
            chararts: [],
            home_bgs: [],
            voice_langs: []
          });
          break;
        }
        dispatchMockEvent({
          type: "ak_catalog",
          reqId: req.reqId,
          ok: true,
          available: true,
          game_dir: "D:\\Arknights bilibili\\games\\Arknights",
          default_dynchar_id: MOCK_CATALOG.default_dynchar_id,
          default_homebg_id: MOCK_CATALOG.default_homebg_id,
          voice_langs: MOCK_CATALOG.voice_langs.slice(),
          dynchars: MOCK_CATALOG.dynchars.slice(),
          chararts: MOCK_CATALOG.chararts.slice(),
          home_bgs: MOCK_CATALOG.home_bgs.slice()
        });
        break;
      }
      case "ak_extract_dynchar": {
        if (previewHints.spineBase) {
          fetch(joinCacheUrl(previewHints.spineBase, "manifest.json"))
            .then((r) => (r.ok ? r.json() : null))
            .then((manifest) => {
              const resolvedId = (manifest && manifest.id) || req.id;
              if (manifest && manifest.id) {
                appState.settings.ak_dynchar_id = manifest.id;
                mockStore.settings.ak_dynchar_id = manifest.id;
              }
              dispatchMockEvent({
                type: "ak_dynchar_ready",
                reqId: req.reqId,
                ok: Boolean(manifest),
                id: resolvedId,
                requested_id: req.id,
                cached: true,
                base_url: ensureTrailingSlash(previewHints.spineBase),
                manifest,
                error: manifest ? "" : "预览静态服务器未返回 manifest.json"
              });
            })
            .catch((err) => {
              dispatchMockEvent({
                type: "ak_dynchar_ready",
                reqId: req.reqId,
                ok: false,
                id: req.id,
                error: String(err)
              });
            });
          break;
        }
        dispatchMockEvent({
          type: "ak_dynchar_ready",
          reqId: req.reqId,
          ok: false,
          id: req.id,
          error: "浏览器独立预览模式需通过 ArknightsCS.exe 或 ?spine_base= 加载本地 Spine 资源"
        });
        break;
      }
      case "ak_extract_charart": {
        dispatchMockEvent({
          type: "ak_charart_ready",
          reqId: req.reqId,
          ok: true,
          id: req.id,
          cached: true,
          base_url: "assets/themes/sky_academy/",
          manifest: {
            schema_version: 1,
            id: req.id,
            default_variant: "e2",
            variants: [
              { key: "e2", label: "精二立绘 (预览)", file: "hero.png", width: 1024, height: 1024 }
            ]
          }
        });
        break;
      }
      case "ak_extract_homebg": {
        if (previewHints.homebgUrl) {
          const baseDir = previewHints.homebgUrl.replace(/[^/]+$/, "");
          fetch(joinCacheUrl(baseDir, "manifest.json"))
            .then((r) => (r.ok ? r.json() : null))
            .catch(() => null)
            .then((manifest) => {
              const fallbackTone = SCENE_TONE_HINTS[req.id] || "light";
              dispatchMockEvent({
                type: "ak_homebg_ready",
                reqId: req.reqId,
                ok: true,
                id: req.id,
                cached: true,
                url: previewHints.homebgUrl,
                manifest: manifest || {
                  id: req.id,
                  suggested_glass: fallbackTone,
                  avg_luma: fallbackTone === "light" ? 168 : 62
                }
              });
            });
          break;
        }
        const tone = SCENE_TONE_HINTS[req.id] || "light";
        const previewBg =
          tone === "dark"
            ? "assets/themes/starlight_harbor/bg.webp"
            : "assets/themes/sky_academy/bg.webp";
        dispatchMockEvent({
          type: "ak_homebg_ready",
          reqId: req.reqId,
          ok: true,
          id: req.id,
          cached: true,
          url: previewBg,
          manifest: {
            id: req.id,
            suggested_glass: tone,
            avg_luma: tone === "light" ? 172 : 58
          }
        });
        break;
      }
      case "ak_extract_voice": {
        if (previewHints.voiceBase) {
          fetch(joinCacheUrl(previewHints.voiceBase, "manifest.json"))
            .then((r) => (r.ok ? r.json() : null))
            .then((manifest) => {
              dispatchMockEvent({
                type: "ak_voice_ready",
                reqId: req.reqId,
                ok: Boolean(manifest),
                char_id: req.char_id,
                lang: (manifest && manifest.lang) || req.lang || "cn",
                requested_lang: req.lang || "cn",
                cached: true,
                base_url: ensureTrailingSlash(previewHints.voiceBase),
                manifest,
                error: manifest ? "" : "语音清单不可用"
              });
            })
            .catch((err) => {
              dispatchMockEvent({
                type: "ak_voice_ready",
                reqId: req.reqId,
                ok: false,
                char_id: req.char_id,
                lang: req.lang || "cn",
                error: String(err)
              });
            });
          break;
        }
        dispatchMockEvent({
          type: "ak_voice_ready",
          reqId: req.reqId,
          ok: true,
          char_id: req.char_id,
          lang: req.lang || "cn",
          requested_lang: req.lang || "cn",
          cached: true,
          base_url: "",
          manifest: {
            char_id: req.char_id,
            lang: req.lang || "cn",
            clips: [
              {
                key: "greeting",
                voice_id: "CN_042",
                title: "问候",
                text: "博士，今天也要照顾好自己的身体哦。医疗部随时为您准备了温茶。",
                file: "",
                kind: "greeting",
                duration: 3.2
              },
              {
                key: "touch",
                voice_id: "CN_034",
                title: "信赖触摸",
                text: "嗯？博士，我的小提琴弦刚刚调好音，要听一段新练习的旋律吗？",
                file: "",
                kind: "touch",
                duration: 3.8
              }
            ]
          }
        });
        break;
      }
      case "ak_clear_cache": {
        const freed = mockStore.ak_cache_bytes;
        mockStore.ak_cache_bytes = 0;
        dispatchMockEvent({
          type: "ak_cache_cleared",
          reqId: req.reqId,
          ok: true,
          freed_bytes: freed,
          remaining_bytes: 0
        });
        break;
      }
      case "save_settings": {
        mockStore.settings = cloneSettings(req.settings);
        dispatchMockEvent({
          type: "settings_saved",
          reqId: req.reqId,
          ok: true,
          settings: cloneSettings(mockStore.settings)
        });
        break;
      }
      case "list_slots": {
        dispatchMockEvent({
          type: "slots_list",
          reqId: req.reqId,
          player_id: mockStore.player_id,
          slots: mockStore.slots.map((s) =>
            Object.assign({}, s, { active: s.slot_id === mockStore.active_slot_id })
          ),
          active_slot_id: mockStore.active_slot_id
        });
        break;
      }
      case "activate_slot": {
        mockStore.active_slot_id = req.slot_id || mockStore.active_slot_id;
        const found = mockStore.slots.find((s) => s.slot_id === mockStore.active_slot_id);
        dispatchMockEvent({
          type: "slot_activated",
          reqId: req.reqId,
          ok: true,
          slot_id: mockStore.active_slot_id,
          message: `已切换至存档「${found ? found.name : mockStore.active_slot_id}」（预览模拟）`
        });
        break;
      }
      case "toggle_hud": {
        mockStore.companion.hud_visible = !mockStore.companion.hud_visible;
        dispatchMockEvent({
          type: "companion_state",
          reqId: req.reqId,
          companion: Object.assign({}, mockStore.companion)
        });
        break;
      }
      case "toggle_rail": {
        mockStore.companion.rail_visible = !mockStore.companion.rail_visible;
        dispatchMockEvent({
          type: "companion_state",
          reqId: req.reqId,
          companion: Object.assign({}, mockStore.companion)
        });
        break;
      }
      case "show_console": {
        mockStore.companion.console_visible = true;
        showToast("已请求打开伴侣完整控制台（预览模式）", "info");
        dispatchMockEvent({
          type: "companion_state",
          reqId: req.reqId,
          companion: Object.assign({}, mockStore.companion)
        });
        break;
      }
      case "pick_exe_file": {
        const nextPath =
          mockStore.client_type === "Bilibili PC" && mockStore.exe_exists
            ? "C:\\Program Files\\Hypergryph\\Arknights\\Arknights.exe"
            : "D:\\Arknights bilibili\\games\\Arknights\\Arknights.exe";
        mockStore.exe_path = nextPath;
        mockStore.exe_exists = true;
        mockStore.ak_client_assets_ready = true;
        mockStore.client_type = nextPath.toLowerCase().includes("bili")
          ? "Bilibili PC"
          : "Official/Windows PC";
        dispatchMockEvent({
          type: "exe_picked",
          reqId: req.reqId,
          path: mockStore.exe_path,
          client_type: mockStore.client_type
        });
        break;
      }
      case "pick_media_file": {
        showToast("预览模式支持直接拖入本地 PNG/JPG/WebP/GIF/MP4 文件即时预览", "info");
        break;
      }
      case "delete_custom_media": {
        mockStore.custom_media = mockStore.custom_media.filter(
          (m) => m.filename !== req.filename
        );
        dispatchMockEvent({
          type: "media_deleted",
          reqId: req.reqId,
          ok: true,
          filename: req.filename
        });
        break;
      }
      case "launch_game": {
        simulateMockTask("launch", [
          { p: 18, label: "校验 Arknights.exe 与 DLL 清单...", level: "info" },
          { p: 44, label: "同步 ak_bootstrap.dll / ak_mod.dll...", level: "info" },
          { p: 72, label: "本地服务端 :8443 与 Web GM :8444 在线就绪", level: "ok" },
          { p: 96, label: `正在拉起游戏客户端 (${req.mode || "Native"})...`, level: "ok" }
        ]);
        break;
      }
      case "run_action": {
        if (req.action === "open_web_gm") {
          showToast("已请求打开本地 Web GM 控制台 (:8444)", "ok");
          return;
        }
        if (req.action === "open_folder") {
          showToast(`已请求打开目录: ${req.folder || "repo_root"}`, "info");
          return;
        }
        simulateMockTask(req.action || "task", [
          { p: 25, label: `开始执行 ${ACTION_LABELS[req.action] || req.action}...`, level: "info" },
          { p: 65, label: "后台静默管道输出正常，无黑窗阻塞...", level: "info" },
          { p: 100, label: `${ACTION_LABELS[req.action] || req.action} 执行完成`, level: "ok" }
        ]);
        break;
      }
      case "check_version_status": {
        const rid = req.req_id || req.reqId || "";
        global.setTimeout(() => {
          dispatchMockEvent({
            type: "version_status_result",
            req_id: rid,
            reqId: rid,
            ok: true,
            data: {
              local_data_version_short: "80.4.0",
              local_windows: { clientVersion: "2.8.01", resVersion: "26-04-07-15-07-08-mock" },
              live_windows: { clientVersion: "2.8.01", resVersion: "26-04-07-15-07-08-mock" },
              live_b_windows: { clientVersion: "2.8.01", resVersion: "26-04-07-15-07-08-mock" },
              stale: false,
              version_stale: false,
              excel_stale: false,
              client_version_changed: false,
              excel_count: 58,
              summary: "本地数据表与官服最新版本已同步（预览模拟）",
              mirrors: {}
            }
          });
        }, 360);
        break;
      }
      case "sync_gamedata": {
        const rid = req.req_id || req.reqId || "";
        const steps = [
          { t: 220, line: "正在拉取最新社区数据表镜像...", level: "info" },
          { t: 540, line: "已校验 58 张核心 Excel 数据表并更新官服版本号", level: "ok" },
          { t: 840, line: "完成变更差异分析 (新增干员 +2 · 皮肤 +5)", level: "ok" }
        ];
        steps.forEach((st) => {
          global.setTimeout(() => {
            dispatchMockEvent({
              type: "task_log",
              task: "sync_gamedata",
              line: st.line,
              level: st.level
            });
          }, st.t);
        });
        global.setTimeout(() => {
          dispatchMockEvent({
            type: "sync_gamedata_result",
            req_id: rid,
            reqId: rid,
            ok: true,
            data: {
              local_data_version_short: "80.4.0",
              local_windows: { clientVersion: "2.8.01", resVersion: "26-04-07-15-07-08-mock" },
              excel_count: 58,
              diff: {
                added_chars_count: 2,
                added_special_ops_count: 0,
                added_skins_count: 5,
                added_rlv2_themes: [],
                client_version_changed: false
              }
            }
          });
        }, 980);
        break;
      }
      case "verify_client_symbols": {
        const rid = req.req_id || req.reqId || "";
        global.setTimeout(() => {
          if (previewHints.mockCandidates) {
            dispatchMockEvent({
              type: "verify_symbols_result",
              req_id: rid,
              reqId: rid,
              ok: true,
              data: {
                ok: false,
                summary: {
                  passed: 166,
                  missed: 2,
                  required_missed: 1,
                  total: 168,
                  hooks_passed: 61,
                  hooks_total: 63
                },
                metadata: {
                  version: 29,
                  typedef_layout: "v29_264",
                  type_count: 14820,
                  method_count: 112430
                },
                patch_info: {},
                groups: {
                  "Battle & Trainer": {
                    passed: 80,
                    missed: 2,
                    required_missed: 1,
                    total: 82,
                    items: [
                      {
                        ok: false,
                        required: true,
                        role: "hook",
                        target: "Torappu.Battle.Character::ModifyHp(2)",
                        detail: "参数数量变更或重命名",
                        candidates: [
                          "Torappu.Battle.Character::ModifyHp(3)",
                          "Torappu.Battle.Character::ModifyHpInternal(2)"
                        ]
                      }
                    ]
                  }
                }
              }
            });
            return;
          }
          dispatchMockEvent({
            type: "verify_symbols_result",
            req_id: rid,
            reqId: rid,
            ok: true,
            data: {
              ok: true,
              summary: {
                passed: 168,
                missed: 0,
                required_missed: 0,
                total: 168,
                hooks_passed: 63,
                hooks_total: 63
              },
              metadata: {
                version: 29,
                typedef_layout: "v29_264",
                type_count: 14820,
                method_count: 112430
              },
              patch_info: {
                "hgdownloadsdk.dll": {
                  exists: true,
                  highlighted_imports: ["ak_bootstrap.dll"],
                  legacy_imports: []
                },
                "hgdownloadsdk.dll.bak": {
                  exists: true,
                  highlighted_imports: [],
                  legacy_imports: []
                }
              },
              groups: {
                "Qt5/libcurl": { passed: 6, missed: 0, required_missed: 0, total: 6, items: [] },
                "Network & Login": { passed: 24, missed: 0, required_missed: 0, total: 24, items: [] },
                "Battle & Trainer": { passed: 82, missed: 0, required_missed: 0, total: 82, items: [] },
                "Roguelike & UI": { passed: 56, missed: 0, required_missed: 0, total: 56, items: [] }
              }
            }
          });
        }, 420);
        break;
      }
      case "list_bgm_tracks": {
        dispatchMockEvent({
          type: "bgm_tracks",
          reqId: req.reqId,
          ok: true,
          custom: mockStore.custom_bgms.slice(),
          official: mockStore.ak_client_assets_ready ? mockStore.ak_bgms.slice() : []
        });
        break;
      }
      case "pick_bgm_file": {
        showToast("预览模式支持直接将本地 MP3 / OGG / WAV / FLAC / M4A 拖入窗口播放", "info");
        break;
      }
      case "delete_custom_bgm":
      case "delete_bgm_file":
      case "delete_bgm_track": {
        const fname =
          req.filename || String(req.track || "").replace(/^custom:/, "");
        mockStore.custom_bgms = mockStore.custom_bgms.filter(
          (item) => item.filename !== fname
        );
        dispatchMockEvent({
          type: "bgm_deleted",
          reqId: req.reqId,
          ok: true,
          filename: fname
        });
        break;
      }
      case "extract_ak_bgm": {
        const bgmId = req.bgm_id || req.id || "";
        global.setTimeout(() => {
          dispatchMockEvent({
            type: "ak_bgm_extracted",
            reqId: req.reqId,
            ok: false,
            bgm_id: bgmId,
            error: "独立浏览器预览未挂载本地客户端解包服务，请使用内置离线合成音或拖入本地音频"
          });
        }, 320);
        break;
      }
      case "win_close": {
        if (req.force_quit || !appState.settings.close_to_tray) {
          showToast("已请求直接退出启动器（预览模拟）", "info");
        } else {
          showToast("已隐藏到系统托盘（预览模拟，按住 Shift 点击 × 可直接退出）", "info");
        }
        break;
      }
      case "quit_app": {
        showToast("已请求完全退出启动器程序（预览模拟）", "info");
        break;
      }
      case "window_minimize":
      case "window_close":
      case "window_drag": {
        break;
      }
      default:
        break;
    }
  }

  function simulateMockTask(taskName, steps) {
    steps.forEach((step, idx) => {
      global.setTimeout(() => {
        global.dispatchEvent(
          new CustomEvent("ak-launcher-msg", {
            detail: {
              type: "task_progress",
              task: taskName,
              percent: step.p,
              label: step.label
            }
          })
        );
        global.dispatchEvent(
          new CustomEvent("ak-launcher-msg", {
            detail: {
              type: "task_log",
              task: taskName,
              line: step.label,
              level: step.level
            }
          })
        );
        if (idx === steps.length - 1) {
          global.setTimeout(() => {
            global.dispatchEvent(
              new CustomEvent("ak-launcher-msg", {
                detail: {
                  type: "task_done",
                  task: taskName,
                  ok: true,
                  exit_code: 0
                }
              })
            );
          }, 360);
        }
      }, 320 * (idx + 1));
    });
  }

  /* ==========================================================================
   * Inbound Message Dispatcher
   * ========================================================================== */
  function onLauncherMessage(event) {
    const msg = event && event.detail ? event.detail : null;
    if (!msg || typeof msg !== "object") return;

    switch (msg.type) {
      case "state": {
        const payload = msg.state && typeof msg.state === "object" ? msg.state : msg;
        applyFullState(payload, msg.reqId || "");
        break;
      }
      case "settings_saved": {
        const reqRev = msg.reqId && saveReqRevs.has(msg.reqId) ? saveReqRevs.get(msg.reqId) : 0;
        if (msg.reqId) saveReqRevs.delete(msg.reqId);
        if (msg.ok === false) {
          const errText = msg.message || msg.error || "保存设置失败";
          appendLog("settings", errText, "error");
          showToast(errText, "err");
          break;
        }
        if (reqRev > savedSettingsRev) {
          savedSettingsRev = reqRev;
        }
        // Ignore stale save replies unless this reply covers the latest local edit
        if (
          isHeroDragging ||
          saveTimer ||
          reqRev < localSettingsRev ||
          (msg.reqId && latestSettingsSaveReqId && msg.reqId !== latestSettingsSaveReqId)
        ) {
          break;
        }
        if (msg.settings && typeof msg.settings === "object") {
          appState.settings = cloneSettings(msg.settings);
          settingsHydrated = true;
          renderVisualStage();
          renderControlsFromSettings();
          renderFavoriteUi();
          syncCarouselTimer();
          syncBgmPlayback();
        }
        break;
      }
      case "exe_picked": {
        if (msg.path) {
          appState.exe_path = msg.path;
          appState.exe_exists = true;
          appState.client_type = msg.client_type || appState.client_type;
          appState.settings.exe_path = msg.path;
          appState.catalog.loaded = false;
          appState.catalog.loading = false;
          unlockBannerDismissed = false;
          renderEnvAndStatus();
          renderControlsFromSettings();
          showToast(`已选择客户端: ${baseName(msg.path)}，正在扫描官方资源...`, "ok");
          sendIpc({ type: "get_state" });
          requestOfficialCatalog();
        }
        break;
      }
      case "ak_catalog": {
        handleAkCatalog(msg);
        break;
      }
      case "ak_dynchar_ready": {
        handleAkDyncharReady(msg);
        break;
      }
      case "ak_charart_ready": {
        handleAkCharartReady(msg);
        break;
      }
      case "ak_homebg_ready": {
        handleAkHomebgReady(msg);
        break;
      }
      case "ak_voice_ready": {
        handleAkVoiceReady(msg);
        break;
      }
      case "ak_cache_cleared": {
        handleAkCacheCleared(msg);
        break;
      }
      case "media_imported": {
        handleMediaImported(msg);
        break;
      }
      case "media_deleted": {
        handleMediaDeleted(msg);
        break;
      }
      case "bgm_tracks":
      case "bgm_tracks_list":
      case "list_bgm_tracks_result": {
        handleBgmTracksList(msg);
        break;
      }
      case "bgm_imported": {
        handleBgmImported(msg);
        break;
      }
      case "bgm_deleted":
      case "custom_bgm_deleted": {
        handleBgmDeleted(msg);
        break;
      }
      case "ak_bgm_extracted":
      case "ak_bgm_ready": {
        handleAkBgmExtracted(msg);
        break;
      }
      case "game_running_changed": {
        const nextRunning = Boolean(msg.running);
        const changed = appState.game_running !== nextRunning;
        appState.game_running = nextRunning;
        if (changed) {
          renderEnvAndStatus();
          renderTaskProgress();
        }
        syncBgmPlayback();
        break;
      }
      case "window_visibility_changed":
      case "tray_visibility_changed": {
        if (typeof msg.visible === "boolean") {
          windowHiddenToTray = !msg.visible;
        } else if (typeof msg.hidden === "boolean") {
          windowHiddenToTray = msg.hidden;
        }
        break;
      }
      case "slots_list": {
        appState.player_id = msg.player_id || "";
        appState.slots = Array.isArray(msg.slots) ? msg.slots : [];
        appState.active_slot_id = msg.active_slot_id || "";
        renderSlots();
        break;
      }
      case "slot_activated": {
        dom.btnActivateSlot.disabled = false;
        dom.btnActivateSlot.textContent = "切换";
        if (msg.ok) {
          appState.active_slot_id = msg.slot_id || appState.active_slot_id;
          showToast(msg.message || "存档槽位切换成功", "ok");
          appendLog("slots", msg.message || `已激活槽位 ${appState.active_slot_id}`, "ok");
          sendIpc({ type: "list_slots" });
        } else {
          showToast(msg.message || "存档切换失败", "err");
          appendLog("slots", msg.message || "存档切换失败", "error");
        }
        break;
      }
      case "task_log": {
        appendLog(msg.task || "task", msg.line || "", msg.level || "info");
        break;
      }
      case "task_progress": {
        appState.active_task = {
          task: msg.task || "launch",
          percent: clampNum(msg.percent, 0, 100, 0),
          label: msg.label || "正在执行..."
        };
        renderTaskProgress();
        break;
      }
      case "task_done": {
        const taskName = msg.task || "";
        const taskLabel = ACTION_LABELS[taskName] || taskName || "后台任务";
        const errText = msg.message || msg.error || "";
        const isQuickAction = QUICK_NON_BLOCKING_TASKS.has(taskName);

        if (isQuickAction) {
          if (msg.ok) {
            showToast(`已${taskLabel}`, "info");
          } else {
            const detail = errText ? `: ${errText}` : "";
            appendLog(taskName || "action", `${taskLabel}失败${detail}`, "error");
            showToast(`${taskLabel}失败${detail}`, "err");
          }
          break;
        }

        if (
          !appState.active_task ||
          !taskName ||
          appState.active_task.task === taskName
        ) {
          appState.active_task = null;
        }

        const isDuplicateSyncDone =
          taskName === "sync_gamedata" &&
          (appState.sentinel.syncingGamedata ||
            (msg.reqId && appState.sentinel.lastSyncDoneReqId === msg.reqId) ||
            (msg.req_id && appState.sentinel.lastSyncDoneReqId === msg.req_id) ||
            Date.now() - appState.sentinel.lastSyncDoneAt < 1800);

        if (isDuplicateSyncDone) {
          renderTaskProgress();
          renderEnvAndStatus();
          break;
        }

        if (msg.ok) {
          appendLog(taskName || "task", `${taskLabel} 完成 (exit 0)`, "ok");
          showToast(`${taskLabel} 完成！`, "ok");
        } else {
          const code = msg.exit_code !== undefined ? ` (exit ${msg.exit_code})` : "";
          appendLog(
            taskName || "task",
            `${taskLabel} 失败${code}${errText ? ": " + errText : ""}`,
            "error"
          );
          showToast(`${taskLabel} 失败，请展开日志查看详情`, "err");
          setLogDrawerOpen(true);
        }
        renderTaskProgress();
        renderEnvAndStatus();
        global.setTimeout(() => sendIpc({ type: "get_state" }), 450);
        break;
      }
      case "version_status_result": {
        handleVersionStatusResult(msg);
        break;
      }
      case "sync_gamedata_result": {
        handleSyncGamedataResult(msg);
        break;
      }
      case "verify_symbols_result": {
        handleVerifySymbolsResult(msg);
        break;
      }
      case "companion_state": {
        const comp = msg.companion && typeof msg.companion === "object" ? msg.companion : msg;
        appState.companion = {
          console_visible: Boolean(comp.console_visible),
          rail_visible: Boolean(comp.rail_visible),
          hud_visible: Boolean(comp.hud_visible),
          hud_locked: Boolean(comp.hud_locked)
        };
        renderCompanionButtons();
        break;
      }
      case "drag_hover": {
        dom.dropOverlay.classList.toggle("is-hidden", !msg.active);
        break;
      }
      case "file_dropped": {
        dom.dropOverlay.classList.add("is-hidden");
        const filePath =
          msg.path || (Array.isArray(msg.paths) && msg.paths.length > 0 ? msg.paths[0] : "");
        const dropToken = typeof msg.drop_token === "string" ? msg.drop_token : "";
        handleNativeFileDropped(filePath, dropToken);
        break;
      }
      default:
        break;
    }
  }

  function applyFullState(s, reqId) {
    const reqStartRev = reqId && stateReqStartRev.has(reqId) ? stateReqStartRev.get(reqId) : undefined;
    if (reqId) stateReqStartRev.delete(reqId);

    if (typeof s.repo_root === "string") appState.repo_root = s.repo_root;
    if (typeof s.exe_path === "string") appState.exe_path = s.exe_path;
    if (typeof s.exe_exists === "boolean") appState.exe_exists = s.exe_exists;
    if (typeof s.client_type === "string") appState.client_type = s.client_type;
    if (typeof s.dll_boot_ok === "boolean") appState.dll_boot_ok = s.dll_boot_ok;
    if (typeof s.dll_mod_ok === "boolean") appState.dll_mod_ok = s.dll_mod_ok;
    if (typeof s.dll_patched_in_game === "boolean") {
      appState.dll_patched_in_game = s.dll_patched_in_game;
    }
    if (typeof s.server_running === "boolean") appState.server_running = s.server_running;
    if (typeof s.admin_running === "boolean") appState.admin_running = s.admin_running;
    if (typeof s.bridge_running === "boolean") appState.bridge_running = s.bridge_running;
    const prevGameRunning = appState.game_running;
    if (typeof s.game_running === "boolean") appState.game_running = s.game_running;
    if (typeof s.ak_cache_bytes === "number") appState.ak_cache_bytes = s.ak_cache_bytes;
    if (typeof s.ak_client_assets_ready === "boolean") {
      appState.ak_client_assets_ready = s.ak_client_assets_ready;
    }
    if (typeof s.ak_bundled_assets_ready === "boolean") {
      appState.ak_bundled_assets_ready = s.ak_bundled_assets_ready;
    }
    if (s.active_task !== undefined) {
      appState.active_task =
        s.active_task && typeof s.active_task === "object"
          ? s.active_task
          : typeof s.active_task === "string" && s.active_task
            ? { task: s.active_task, percent: 50, label: `正在执行 ${s.active_task}...` }
            : null;
    }
    let settingsApplied = false;
    if (s.settings && typeof s.settings === "object") {
      const hasDirtySettings =
        isHeroDragging || Boolean(saveTimer) || localSettingsRev > savedSettingsRev;
      const isStaleForSettings =
        (reqStartRev !== undefined && reqStartRev < localSettingsRev) ||
        (reqStartRev === undefined && localSettingsRev > savedSettingsRev);
      const canApplySettings =
        (!settingsHydrated && localSettingsRev === 0) ||
        (!hasDirtySettings && !isStaleForSettings);
      if (canApplySettings) {
        appState.settings = cloneSettings(s.settings);
        if (!appState.settings.exe_path && appState.exe_path) {
          appState.settings.exe_path = appState.exe_path;
        }
        settingsHydrated = true;
        settingsApplied = true;
      } else if (!appState.settings.exe_path && appState.exe_path) {
        appState.settings.exe_path = appState.exe_path;
      }
    }
    if (Array.isArray(s.custom_media)) appState.custom_media = s.custom_media;
    if (Array.isArray(s.illust_gallery)) appState.illust_gallery = s.illust_gallery;
    if (s.companion && typeof s.companion === "object") {
      appState.companion = Object.assign({}, appState.companion, s.companion);
    }
    if (
      s.version_status &&
      typeof s.version_status === "object" &&
      !appState.sentinel.versionState &&
      !appState.sentinel.checkingVersion &&
      !appState.sentinel.syncingGamedata
    ) {
      appState.sentinel.versionState = {
        ok: s.version_status.ok !== false,
        data: s.version_status,
        error: s.version_status.error || "",
        diffSummary: "",
        clientVersionChanged: Boolean(s.version_status.client_version_changed)
      };
    }

    if (settingsApplied) {
      renderAll();
      syncCarouselTimer();
      syncBgmPlayback();
    } else {
      renderEnvAndStatus();
      renderCompanionButtons();
      renderSlots();
      renderMediaGalleries();
      renderTaskProgress();
      renderCatalogCounts();
      renderCatalogOnboardingState();
      renderCacheSizeBadge();
      renderSentinelCard();
      renderFavoriteUi();
      renderBgmControls();
      if (prevGameRunning !== appState.game_running) {
        syncBgmPlayback();
      }
    }

    if (
      Array.isArray(s.bgm_tracks) ||
      Array.isArray(s.custom_bgms) ||
      Array.isArray(s.ak_bgms) ||
      Array.isArray(s.official_bgms)
    ) {
      handleBgmTracksList(s);
    }

    // Honor settings.sidebar_default_open (default false) once on initial state hydration
    if (!initialSidebarApplied) {
      initialSidebarApplied = true;
      if (
        appState.settings.sidebar_default_open &&
        !previewHints.panelParam &&
        !previewHints.pureParam &&
        !pureMode &&
        !activePanel
      ) {
        setActivePanel("dock", true);
      }
    }

    // Auto-load local official Arknights asset catalog once client or bundled preview is ready
    if (
      (appState.ak_client_assets_ready ||
        appState.ak_bundled_assets_ready ||
        previewHints.spineBase ||
        previewHints.homebgUrl) &&
      !appState.catalog.loaded &&
      !appState.catalog.loading
    ) {
      requestOfficialCatalog();
    } else {
      maybeExecuteInitialRandomFav();
    }
  }

  /* ==========================================================================
   * Official Arknights Asset Catalog & On-Demand Extraction Orchestration
   * ========================================================================== */
  function requestOfficialCatalog() {
    if (appState.catalog.loading) return;
    appState.catalog.loading = true;
    renderCatalogOnboardingState();
    sendIpc({ type: "ak_assets_catalog" });
  }

  function handleAkCatalog(msg) {
    appState.catalog.loading = false;
    appState.catalog.loaded = true;

    if (msg.ok === false) {
      appState.catalog.available = false;
      appState.catalog.reason = msg.error || "catalog_failed";
      appendLog("assets", `扫描官方资源索引失败: ${msg.error || "未知错误"}`, "warn");
      if (isMissingAssetExtractorDepError(msg.error)) {
        assetMissingDepDetected = true;
        if (!assetMissingDepToastShown) {
          assetMissingDepToastShown = true;
          showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
        }
      }
      renderCatalogOnboardingState();
      renderVisualStage();
      maybeExecuteInitialRandomFav();
      return;
    }

    appState.catalog.available = Boolean(msg.available);
    appState.catalog.bundled_ready = Boolean(msg.bundled_ready);
    if (msg.bundled_ready) {
      appState.ak_bundled_assets_ready = true;
    }
    appState.catalog.reason = msg.reason || "";
    appState.catalog.default_dynchar_id = msg.default_dynchar_id || DEFAULT_DYNCHAR_ID;
    appState.catalog.default_homebg_id = msg.default_homebg_id || DEFAULT_HOMEBG_ID;
    appState.catalog.voice_langs =
      Array.isArray(msg.voice_langs) && msg.voice_langs.length > 0
        ? msg.voice_langs
        : ["cn", "jp"];
    appState.catalog.dynchars = Array.isArray(msg.dynchars) ? msg.dynchars : [];
    appState.catalog.chararts = Array.isArray(msg.chararts) ? msg.chararts : [];
    appState.catalog.home_bgs = Array.isArray(msg.home_bgs) ? msg.home_bgs : [];

    if (appState.catalog.available) {
      appState.ak_client_assets_ready = true;
      // Validate persisted IDs against discovered local catalog
      if (
        appState.catalog.dynchars.length > 0 &&
        !appState.catalog.dynchars.some((d) => d.id === appState.settings.ak_dynchar_id)
      ) {
        appState.settings.ak_dynchar_id =
          appState.catalog.default_dynchar_id || appState.catalog.dynchars[0].id;
      }
      if (
        appState.catalog.home_bgs.length > 0 &&
        !appState.catalog.home_bgs.some((b) => b.id === appState.settings.ak_homebg_id)
      ) {
        appState.settings.ak_homebg_id =
          appState.catalog.default_homebg_id || appState.catalog.home_bgs[0].id;
      }
      if (
        appState.catalog.voice_langs.length > 0 &&
        !appState.catalog.voice_langs.includes(appState.settings.voice_lang)
      ) {
        appState.settings.voice_lang = appState.catalog.voice_langs[0];
      }
    }

    renderCatalogCounts();
    renderCatalogOnboardingState();
    renderOperatorCatalog();
    renderSceneCatalog();
    renderVisualStage();
    renderNameplate();
    renderFavoriteUi();

    maybeExecuteInitialRandomFav();

    if (appState.catalog.available) {
      sendIpc({ type: "list_bgm_tracks", cmd: "list_bgm_tracks" });
    }

    if (appState.catalog.available || appState.catalog.bundled_ready) {
      ensureOfficialVisualsLoaded();
    }
  }

  function hasOfficialVisualAccess() {
    return Boolean(
      appState.catalog.available ||
        appState.ak_client_assets_ready ||
        appState.ak_bundled_assets_ready ||
        appState.catalog.bundled_ready ||
        previewHints.spineBase ||
        previewHints.homebgUrl
    );
  }

  function isOfficialTerraActive() {
    const vm = appState.settings.visual_mode;
    if (vm === "builtin") return false;
    if (vm === "ak_spine" || vm === "ak_static") {
      return hasOfficialVisualAccess();
    }
    // custom mode with official homebg and no custom_bg_url still uses Terra glass
    return !appState.settings.custom_bg_url && hasOfficialVisualAccess();
  }

  function getActiveOperatorCharId() {
    const s = appState.settings;
    if (s.visual_mode === "ak_spine") {
      const cached = dyncharCache.get(s.ak_dynchar_id);
      if (cached && cached.manifest && cached.manifest.char_id) {
        return cached.manifest.char_id;
      }
      const item = appState.catalog.dynchars.find((d) => d.id === s.ak_dynchar_id);
      if (item && item.char_id) return item.char_id;
      return s.ak_dynchar_id.replace(/_(sale|boc|winter|summer|epoque|marthe|striker|vitafield|iter|test|2|1).*$/i, "");
    }
    if (s.visual_mode === "ak_static") {
      return s.ak_charart_id || DEFAULT_CHARART_ID;
    }
    return "";
  }

  function ensureOfficialVisualsLoaded() {
    const s = appState.settings;
    if (!hasOfficialVisualAccess()) return;

    // 1. Official Home Background (whenever not Built-in and no custom bg override)
    if (s.visual_mode !== "builtin" && !s.custom_bg_url && s.ak_homebg_id) {
      if (!homebgCache.has(s.ak_homebg_id) && appState.loadingHomebgId !== s.ak_homebg_id) {
        requestExtractHomebg(s.ak_homebg_id, false);
      }
    }

    // 2. Official Hero (Spine Dynamic or Static HD)
    if (!s.hide_hero && s.visual_mode === "ak_spine" && s.ak_dynchar_id) {
      if (!dyncharCache.has(s.ak_dynchar_id) && appState.loadingDyncharId !== s.ak_dynchar_id) {
        requestExtractDynchar(s.ak_dynchar_id, false);
      } else if (dyncharCache.has(s.ak_dynchar_id)) {
        mountCachedSpine(s.ak_dynchar_id);
      }
      const cid = getActiveOperatorCharId();
      if (cid) ensureVoiceLoaded(cid, s.voice_lang, false);
    } else if (!s.hide_hero && s.visual_mode === "ak_static" && s.ak_charart_id) {
      if (!charartCache.has(s.ak_charart_id) && appState.loadingCharartId !== s.ak_charart_id) {
        requestExtractCharart(s.ak_charart_id, false);
      }
      ensureVoiceLoaded(s.ak_charart_id, s.voice_lang, false);
    }
  }

  function requestExtractDynchar(id, force) {
    if (!id) return;
    appState.loadingDyncharId = id;
    updateStageLoadingPill();
    renderOperatorCatalog();
    sendIpc({ type: "ak_extract_dynchar", id, force: Boolean(force) });
  }

  function requestExtractCharart(id, force) {
    if (!id) return;
    appState.loadingCharartId = id;
    updateStageLoadingPill();
    renderOperatorCatalog();
    sendIpc({ type: "ak_extract_charart", id, force: Boolean(force) });
  }

  function requestExtractHomebg(id, force) {
    if (!id) return;
    appState.loadingHomebgId = id;
    updateStageLoadingPill();
    renderSceneCatalog();
    sendIpc({ type: "ak_extract_homebg", id, force: Boolean(force) });
  }

  function isValidVoiceEntry(entry) {
    return Boolean(
      entry &&
        entry.manifest &&
        Array.isArray(entry.manifest.clips) &&
        entry.manifest.clips.length > 0
    );
  }

  function showTerraFallbackQuote() {
    const quotes = THEMES.terraDefaultQuotes || [];
    if (quotes.length > 0) {
      quoteIndex = (quoteIndex + 1) % quotes.length;
      dom.quoteThemeTag.textContent = "舰桥通讯";
      dom.quoteText.textContent = quotes[quoteIndex];
      showSubtitleBubble(3200);
    }
  }

  function ensureVoiceLoaded(charId, lang, autoPlayKind) {
    if (!charId || !hasOfficialVisualAccess()) return false;
    const useLang = lang || appState.settings.voice_lang || "cn";
    const key = `${charId}|${useLang}`;
    const cached = voiceCache.get(key);
    if (cached) {
      if (!isValidVoiceEntry(cached)) {
        voiceCache.delete(key);
      } else {
        if (autoPlayKind) {
          playOperatorVoice(autoPlayKind, false, true);
        } else {
          syncNameplateSubtitleFromVoice();
        }
        return true;
      }
    }
    // Permit at most one extraction attempt per key until cache clear to avoid infinite loops
    if (voiceFetchInFlight.has(key) || voiceFetchAttempted.has(key)) {
      return false;
    }
    voiceFetchInFlight.add(key);
    voiceFetchAttempted.add(key);
    if (autoPlayKind) {
      pendingVoicePlay.key = key;
      pendingVoicePlay.kind = autoPlayKind;
    }
    sendIpc({ type: "ak_extract_voice", char_id: charId, lang: useLang });
    return true;
  }

  const ASSET_MISSING_DEP_HINT =
    "缺少官方资源解包依赖（UnityPy / Pillow）或 .venv，请先运行 .\\scripts\\setup.ps1 补装依赖（装完后语音与全量立绘将自动提取）";
  let assetMissingDepDetected = false;
  let assetMissingDepToastShown = false;

  function isMissingAssetExtractorDepError(rawErr) {
    const text = String(rawErr || "");
    return (
      /No module named\s+['"]?(UnityPy|PIL|Pillow|fmod_toolkit|pyfmodex|lz4|texture2ddecoder)/i.test(
        text
      ) ||
      /ModuleNotFoundError/i.test(text) ||
      text.includes("未找到 ak-server/.venv")
    );
  }

  function handleAkDyncharReady(msg) {
    if (
      appState.loadingDyncharId === msg.id ||
      (msg.requested_id && appState.loadingDyncharId === msg.requested_id)
    ) {
      appState.loadingDyncharId = "";
    }
    updateStageLoadingPill();

    if (msg.ok === false || !msg.base_url || !msg.manifest) {
      const errText = msg.error || msg.message || "解包动态 Spine 失败";
      appendLog("assets", `动态立绘 ${msg.id || ""} 解包失败: ${errText}`, "error");
      if (isMissingAssetExtractorDepError(errText)) {
        assetMissingDepDetected = true;
        assetMissingDepToastShown = true;
        showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
      } else {
        showToast(`动态立绘加载失败: ${errText}`, "err");
      }
      renderOperatorCatalog();
      renderVisualStage();
      return;
    }

    const cleanBase = sanitizeLocalMediaUrl(ensureTrailingSlash(msg.base_url));
    if (!cleanBase) {
      appendLog("assets", `动态立绘 ${msg.id || ""} 返回非法资源地址`, "error");
      return;
    }

    if (!msg.cached) {
      for (const k of Array.from(failedSpineLoadKeys)) {
        if (k.startsWith(`${cleanBase}|`)) failedSpineLoadKeys.delete(k);
      }
    }

    dyncharCache.set(msg.id, {
      base_url: cleanBase,
      manifest: msg.manifest
    });

    if (!msg.cached) {
      assetMissingDepDetected = false;
      appendLog("assets", `已解包动态 Spine: ${msg.id}`, "ok");
      sendIpc({ type: "get_state" });
    }

    renderOperatorCatalog();
    if (
      appState.settings.visual_mode === "ak_spine" &&
      appState.settings.ak_dynchar_id === msg.id &&
      !appState.settings.hide_hero
    ) {
      mountCachedSpine(msg.id);
      const cid = msg.manifest.char_id || getActiveOperatorCharId();
      if (cid) ensureVoiceLoaded(cid, appState.settings.voice_lang, false);
    }
    renderNameplate();
  }

  function handleAkCharartReady(msg) {
    if (appState.loadingCharartId === msg.id) {
      appState.loadingCharartId = "";
    }
    updateStageLoadingPill();

    if (msg.ok === false || !msg.base_url || !msg.manifest) {
      const errText = msg.error || msg.message || "解包静态高清立绘失败";
      appendLog("assets", `静态立绘 ${msg.id || ""} 解包失败: ${errText}`, "error");
      if (isMissingAssetExtractorDepError(errText)) {
        assetMissingDepDetected = true;
        assetMissingDepToastShown = true;
        showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
      } else {
        showToast(`静态立绘加载失败: ${errText}`, "err");
      }
      renderOperatorCatalog();
      return;
    }

    const cleanBase = sanitizeLocalMediaUrl(ensureTrailingSlash(msg.base_url));
    if (!cleanBase) {
      appendLog("assets", `静态立绘 ${msg.id || ""} 返回非法资源地址`, "error");
      return;
    }

    charartCache.set(msg.id, {
      base_url: cleanBase,
      manifest: msg.manifest
    });

    if (!msg.cached) {
      assetMissingDepDetected = false;
      appendLog("assets", `已解包高清静态立绘: ${msg.id}`, "ok");
      sendIpc({ type: "get_state" });
    }

    renderOperatorCatalog();
    renderCharartVariantBar();
    renderVisualStage();
    renderNameplate();
  }

  function handleAkHomebgReady(msg) {
    if (appState.loadingHomebgId === msg.id) {
      appState.loadingHomebgId = "";
    }
    updateStageLoadingPill();

    if (msg.ok === false || !msg.url) {
      const errText = msg.error || msg.message || "解包泰拉场景失败";
      appendLog("assets", `泰拉场景 ${msg.id || ""} 解包失败: ${errText}`, "error");
      if (isMissingAssetExtractorDepError(errText)) {
        assetMissingDepDetected = true;
        assetMissingDepToastShown = true;
        showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
      } else {
        showToast(`泰拉场景加载失败: ${errText}`, "err");
      }
      renderSceneCatalog();
      return;
    }

    const cleanUrl = sanitizeLocalMediaUrl(msg.url);
    if (!cleanUrl) {
      appendLog("assets", `泰拉场景 ${msg.id || ""} 返回非法资源地址`, "error");
      return;
    }

    homebgCache.set(msg.id, {
      url: cleanUrl,
      manifest: msg.manifest || {}
    });

    if (!msg.cached) {
      assetMissingDepDetected = false;
      appendLog("assets", `已解包官方泰拉场景: ${msg.id}`, "ok");
      sendIpc({ type: "get_state" });
    }

    renderSceneCatalog();
    renderVisualStage();
  }

  function handleAkVoiceReady(msg) {
    const resolvedLang = msg.lang || "cn";
    const resolvedKey = `${msg.char_id}|${resolvedLang}`;
    const requestedKey =
      msg.requested_lang && msg.requested_lang !== resolvedLang
        ? `${msg.char_id}|${msg.requested_lang}`
        : "";

    voiceFetchInFlight.delete(resolvedKey);
    if (requestedKey) voiceFetchInFlight.delete(requestedKey);

    const hasClips = Boolean(
      msg.ok !== false &&
        msg.manifest &&
        Array.isArray(msg.manifest.clips) &&
        msg.manifest.clips.length > 0
    );

    if (!hasClips) {
      voiceCache.delete(resolvedKey);
      if (requestedKey) voiceCache.delete(requestedKey);
      voiceFetchAttempted.add(resolvedKey);
      if (requestedKey) voiceFetchAttempted.add(requestedKey);
      const wasPendingPlay = Boolean(
        pendingVoicePlay.key &&
          (pendingVoicePlay.key === resolvedKey || pendingVoicePlay.key === requestedKey)
      );
      if (wasPendingPlay) {
        pendingVoicePlay.key = "";
        pendingVoicePlay.kind = "";
        showTerraFallbackQuote();
      }
      if (msg.error) {
        appendLog("voice", `干员语音 ${msg.char_id || ""} (${resolvedLang}) 不可用: ${msg.error}`, "warn");
        if (isMissingAssetExtractorDepError(msg.error)) {
          assetMissingDepDetected = true;
          if (!assetMissingDepToastShown || wasPendingPlay) {
            assetMissingDepToastShown = true;
            showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
          }
        }
      }
      return;
    }

    assetMissingDepDetected = false;

    const cleanBase = msg.base_url ? sanitizeLocalMediaUrl(ensureTrailingSlash(msg.base_url)) : "";
    const entry = {
      base_url: cleanBase,
      manifest: msg.manifest
    };
    voiceCache.set(resolvedKey, entry);

    const matchedKeys = [resolvedKey];
    if (requestedKey) {
      voiceCache.set(requestedKey, entry);
      matchedKeys.push(requestedKey);
    }

    const activeCid = getActiveOperatorCharId();
    const activeKey = `${activeCid}|${appState.settings.voice_lang || "cn"}`;
    if (matchedKeys.includes(activeKey)) {
      if (matchedKeys.includes(pendingVoicePlay.key) && pendingVoicePlay.kind) {
        const kind = pendingVoicePlay.kind;
        pendingVoicePlay.key = "";
        pendingVoicePlay.kind = "";
        playOperatorVoice(kind, false, true);
      } else {
        syncNameplateSubtitleFromVoice();
      }
    }
  }

  function handleAkCacheCleared(msg) {
    if (msg.ok === false) {
      const errText = msg.error || msg.message || "清理缓存失败";
      showToast(errText, "err");
      appendLog("cache", errText, "error");
      return;
    }
    dyncharCache.clear();
    charartCache.clear();
    homebgCache.clear();
    voiceCache.clear();
    failedSpineLoadKeys.clear();
    failedSpineCharartAttempted.clear();
    voiceFetchAttempted.clear();
    voiceFetchInFlight.clear();
    bgmState.failedAkBgmIds.clear();
    bgmState.akTracks.forEach((t) => {
      t.cached = false;
      t.url = "";
    });
    assetMissingDepDetected = false;
    assetMissingDepToastShown = false;
    spineLoadGen += 1;
    appState.activeSpineBaseKey = "";
    appState.pendingSpineBaseKey = "";
    if (spineStage) spineStage.unload();
    appState.ak_cache_bytes = Number(msg.remaining_bytes) || 0;
    renderCacheSizeBadge();
    renderBgmTrackOptions();
    renderBgmControls();
    showToast(`已清理本地素材缓存，释放 ${formatBytes(msg.freed_bytes || 0)}`, "ok");
    appendLog("cache", `已清理本地官方资源缓存 (${formatBytes(msg.freed_bytes || 0)})`, "ok");
    if (isOfficialTerraActive()) {
      ensureOfficialVisualsLoaded();
    }
    if (appState.settings.bgm_enabled && String(appState.settings.bgm_track || "").startsWith("ak:")) {
      syncBgmPlayback();
    }
  }

  function getSpineLoadKey(entry) {
    if (!entry || !entry.base_url || !entry.manifest) return "";
    const skel = entry.manifest.skel_file || "model.skel";
    const gen = entry.manifest.generation ? String(entry.manifest.generation) : "";
    return `${entry.base_url}|${skel}|${gen}`;
  }

  function activateSpineStaticFallback(dynId) {
    const s = appState.settings;
    if (s.hide_hero || s.visual_mode !== "ak_spine" || s.ak_dynchar_id !== dynId) {
      return;
    }
    if (spineStage) {
      spineStage.setVisible(false);
    }
    dom.viewport.classList.remove("is-spine-active");

    const entry = dyncharCache.get(dynId);
    const charId =
      (entry && entry.manifest && entry.manifest.char_id) || getActiveOperatorCharId();
    const theme = THEMES.get(s.theme);
    let fallbackSrc = theme.heroPath;

    if (charId) {
      const ca = charartCache.get(charId);
      if (ca && ca.manifest && Array.isArray(ca.manifest.variants) && ca.manifest.variants.length > 0) {
        const v =
          ca.manifest.variants.find((item) => item.key === ca.manifest.default_variant) ||
          ca.manifest.variants[0];
        if (v && v.file) {
          fallbackSrc = joinCacheUrl(ca.base_url, v.file);
        }
      } else if (
        hasOfficialVisualAccess() &&
        !failedSpineCharartAttempted.has(charId) &&
        appState.loadingCharartId !== charId
      ) {
        failedSpineCharartAttempted.add(charId);
        requestExtractCharart(charId, false);
      }
    }

    loadHeroImage(fallbackSrc);
  }

  function mountCachedSpine(id) {
    if (!spineStage || !spineStage.isRuntimeReady()) return;
    const entry = dyncharCache.get(id);
    if (!entry || !entry.base_url || !entry.manifest) return;

    const loadKey = getSpineLoadKey(entry);
    if (!loadKey) return;

    // Suppress infinite retries for a failed asset generation; show static fallback cleanly
    if (failedSpineLoadKeys.has(loadKey)) {
      activateSpineStaticFallback(id);
      return;
    }

    spineStage.setTransform(appState.settings.hero_transform);
    spineStage.setPopoutEnabled(appState.settings.popout_enabled);
    spineStage.setSpeed(appState.settings.spine_anim_speed);

    if (
      appState.activeSpineBaseKey === loadKey &&
      spineStage.hasActiveModel() &&
      spineStage.getActiveKey() === loadKey
    ) {
      spineStage.setVisible(true);
      dom.viewport.classList.add("is-spine-active");
      dom.heroImg.classList.add("is-hidden");
      dom.heroFallbackAura.classList.add("is-hidden");
      return;
    }

    if (appState.pendingSpineBaseKey === loadKey) {
      return;
    }

    const reqGen = ++spineLoadGen;
    const reqId = id;
    appState.pendingSpineBaseKey = loadKey;

    spineStage
      .load(entry.base_url, entry.manifest)
      .then((res) => {
        if (appState.pendingSpineBaseKey === loadKey) {
          appState.pendingSpineBaseKey = "";
        }
        if ((res && res.stale) || reqGen !== spineLoadGen) return;
        if (
          appState.settings.visual_mode !== "ak_spine" ||
          appState.settings.hide_hero ||
          appState.settings.ak_dynchar_id !== reqId
        ) {
          if (spineStage) spineStage.setVisible(false);
          return;
        }
        appState.activeSpineBaseKey = loadKey;
        dom.viewport.classList.add("is-spine-active");
        dom.heroImg.classList.add("is-hidden");
        dom.heroFallbackAura.classList.add("is-hidden");
        spineStage.setVisible(true);
      })
      .catch((err) => {
        if (appState.pendingSpineBaseKey === loadKey) {
          appState.pendingSpineBaseKey = "";
        }
        if (reqGen !== spineLoadGen) return;
        failedSpineLoadKeys.add(loadKey);
        if (appState.activeSpineBaseKey === loadKey) {
          appState.activeSpineBaseKey = "";
        }
        if (spineStage) spineStage.setVisible(false);
        dom.viewport.classList.remove("is-spine-active");
        appendLog("spine", `Spine 渲染异常 (${reqId}): ${String(err)}`, "error");
        showToast("Spine 动态立绘渲染异常，已切换回静态后备", "warn");
        activateSpineStaticFallback(reqId);
      });
  }

  function updateStageLoadingPill() {
    let text = "";
    if (appState.loadingDyncharId) {
      text = "正在解包官方动态 Spine 立绘...";
    } else if (appState.loadingCharartId) {
      text = "正在解包高清干员立绘...";
    } else if (appState.loadingHomebgId) {
      text = "正在解包官方泰拉场景...";
    } else if (bgmState.extractingBgmId) {
      text = "正在解包官方客户端配乐...";
    }
    dom.stageLoadingText.textContent = text;
    dom.stageLoadingPill.classList.toggle("is-hidden", !text);
  }

  /* ==========================================================================
   * Official Voice Player, Auto-Fading Subtitle Bubble & Interactive Poke
   * ========================================================================== */
  function showSubtitleBubble(autoFadeMs) {
    if (subtitleFadeTimer) {
      global.clearTimeout(subtitleFadeTimer);
      subtitleFadeTimer = 0;
    }
    dom.quotePill.classList.add("is-visible");
    if (autoFadeMs > 0) {
      subtitleFadeTimer = global.setTimeout(() => {
        subtitleFadeTimer = 0;
        if (!voicePlayer.playing) {
          dom.quotePill.classList.remove("is-visible");
        }
      }, autoFadeMs);
    }
  }

  function scheduleSubtitleFade(ms) {
    if (subtitleFadeTimer) {
      global.clearTimeout(subtitleFadeTimer);
      subtitleFadeTimer = 0;
    }
    subtitleFadeTimer = global.setTimeout(() => {
      subtitleFadeTimer = 0;
      if (!voicePlayer.playing) {
        dom.quotePill.classList.remove("is-visible");
      }
    }, Math.max(200, ms || 1500));
  }

  function setupVoiceAudio() {
    if (!voicePlayer.audio) return;
    const a = voicePlayer.audio;
    a.addEventListener("play", () => {
      voicePlayer.playing = true;
      updateVoiceUiState();
      showSubtitleBubble(0);
    });
    a.addEventListener("ended", () => {
      voicePlayer.playing = false;
      updateVoiceUiState();
      scheduleSubtitleFade(1500);
    });
    a.addEventListener("pause", () => {
      voicePlayer.playing = false;
      updateVoiceUiState();
      scheduleSubtitleFade(1500);
    });
    a.addEventListener("error", () => {
      voicePlayer.playing = false;
      updateVoiceUiState();
      scheduleSubtitleFade(1500);
    });
  }

  function stopVoicePlayback() {
    if (voicePlayer.audio) {
      try {
        voicePlayer.audio.pause();
        voicePlayer.audio.currentTime = 0;
      } catch (_) {
        // ignore
      }
    }
    voicePlayer.playing = false;
    updateVoiceUiState();
    dom.quotePill.classList.remove("is-visible");
  }

  function updateVoiceUiState() {
    const muted = !appState.settings.voice_enabled;
    dom.btnPlayVoice.classList.toggle("is-playing", voicePlayer.playing && !muted);
    dom.voiceBtnLabel.textContent = voicePlayer.playing && !muted ? "播放中" : "语音";
    dom.btnVoiceMute.classList.toggle("is-muted", muted);
    dom.iconVolOn.classList.toggle("is-hidden", muted);
    dom.iconVolOff.classList.toggle("is-hidden", !muted);
    dom.btnVoiceLang.textContent = langShortLabel(appState.settings.voice_lang);
  }

  function getActiveVoiceBundle() {
    const cid = getActiveOperatorCharId();
    if (!cid) return null;
    const key = `${cid}|${appState.settings.voice_lang || "cn"}`;
    return voiceCache.get(key) || null;
  }

  function syncNameplateSubtitleFromVoice() {
    if (!isOfficialTerraActive()) return;
    const bundle = getActiveVoiceBundle();
    const clips =
      bundle && bundle.manifest && Array.isArray(bundle.manifest.clips)
        ? bundle.manifest.clips
        : [];
    if (clips.length === 0) return;
    const clip =
      voicePlayer.activeClip && clips.some((c) => c.key === voicePlayer.activeClip.key)
        ? voicePlayer.activeClip
        : clips.find((c) => c.kind === "greeting") || clips[0];
    voicePlayer.activeClip = clip;
    dom.quoteThemeTag.textContent = clip.title || "干员语音";
    dom.quoteText.textContent = clip.text || "博士，罗德岛随时待命。";
  }

  function playOperatorVoice(preferredKind, fromPoke, skipReload) {
    if (!isOfficialTerraActive()) {
      const theme = THEMES.get(appState.settings.theme);
      quoteIndex = (quoteIndex + 1) % Math.max(1, theme.quotes.length);
      dom.quoteThemeTag.textContent = theme.name;
      dom.quoteText.textContent = theme.quotes[quoteIndex] || "";
      showSubtitleBubble(3200);
      return;
    }

    const cid = getActiveOperatorCharId();
    const bundle = getActiveVoiceBundle();
    if (!isValidVoiceEntry(bundle)) {
      if (cid) {
        const key = `${cid}|${appState.settings.voice_lang || "cn"}`;
        if (voiceCache.has(key)) {
          voiceCache.delete(key);
        }
        if (!skipReload) {
          const triggered = ensureVoiceLoaded(
            cid,
            appState.settings.voice_lang,
            preferredKind || "talk"
          );
          if (!triggered && assetMissingDepDetected && !fromPoke) {
            showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
          }
        }
      }
      showTerraFallbackQuote();
      return;
    }

    const clips = bundle.manifest.clips;
    let pool = clips;
    if (preferredKind === "touch") {
      const touchPool = clips.filter((c) => c.kind === "touch" || c.kind === "talk");
      if (touchPool.length > 0) pool = touchPool;
    }

    const clip = pool[voicePlayer.cursor % pool.length];
    voicePlayer.cursor = (voicePlayer.cursor + 1) % Math.max(1, pool.length);
    voicePlayer.activeClip = clip;

    dom.quoteThemeTag.textContent = clip.title || "干员语音";
    dom.quoteText.textContent = clip.text || "";

    if (!appState.settings.voice_enabled) {
      showSubtitleBubble(3200);
      if (!fromPoke) {
        showToast("语音已静音，已切换台词字幕", "info");
      }
      return;
    }

    if (voicePlayer.audio && bundle.base_url && clip.file) {
      const src = sanitizeLocalMediaUrl(joinCacheUrl(bundle.base_url, clip.file));
      if (!src) {
        showSubtitleBubble(3200);
        return;
      }
      showSubtitleBubble(0);
      try {
        voicePlayer.audio.pause();
        voicePlayer.audio.src = src;
        voicePlayer.audio.volume = clampNum(appState.settings.voice_volume, 0, 1, 0.85);
        voicePlayer.audio.currentTime = 0;
        const p = voicePlayer.audio.play();
        if (p && typeof p.catch === "function") {
          p.catch(() => {
            voicePlayer.playing = false;
            updateVoiceUiState();
            scheduleSubtitleFade(2600);
          });
        }
      } catch (_) {
        voicePlayer.playing = false;
        updateVoiceUiState();
        scheduleSubtitleFade(2600);
      }
    } else if (!HAS_NATIVE_IPC) {
      // Visual wave animation preview in standalone browser mock mode
      voicePlayer.playing = true;
      updateVoiceUiState();
      showSubtitleBubble(0);
      global.setTimeout(() => {
        voicePlayer.playing = false;
        updateVoiceUiState();
        scheduleSubtitleFade(1500);
      }, 2200);
    } else {
      showSubtitleBubble(3200);
    }
  }

  function spawnPokeRipple(clientX, clientY) {
    if (!dom.stageFxLayer || !dom.viewport) return;
    const rect = dom.viewport.getBoundingClientRect();
    const x = Math.round(clientX - rect.left);
    const y = Math.round(clientY - rect.top);
    const ring = document.createElement("span");
    ring.className = "poke-ripple";
    ring.style.left = `${x}px`;
    ring.style.top = `${y}px`;
    dom.stageFxLayer.appendChild(ring);
    const cleanup = () => {
      if (ring.parentNode) ring.parentNode.removeChild(ring);
    };
    ring.addEventListener("animationend", cleanup, { once: true });
    global.setTimeout(cleanup, 650);
  }

  function handleHeroStagePoke(clientX, clientY) {
    if (typeof clientX === "number" && typeof clientY === "number") {
      spawnPokeRipple(clientX, clientY);
    }
    const now = Date.now();
    if (now - lastPokeMs < 1500) return;
    lastPokeMs = now;

    if (
      appState.settings.visual_mode === "ak_spine" &&
      spineStage &&
      spineStage.hasActiveModel() &&
      dom.viewport.classList.contains("is-spine-active")
    ) {
      spineStage.triggerInteract();
    } else if (!dom.heroImg.classList.contains("is-hidden")) {
      dom.heroImg.classList.remove("is-poked");
      void dom.heroImg.offsetWidth;
      dom.heroImg.classList.add("is-poked");
    }

    playOperatorVoice("touch", true);
  }

  /* ==========================================================================
   * Scheme A: Direct Mouse Drag + Wheel Zoom + Double-Click / R Reset
   * ========================================================================== */
  function showTransformHud(text, autoHideMs) {
    if (!dom.stageTransformHud || !dom.stageTransformHudText) return;
    if (transformHudTimer) {
      global.clearTimeout(transformHudTimer);
      transformHudTimer = 0;
    }
    dom.stageTransformHudText.textContent = text;
    dom.stageTransformHud.classList.add("is-visible");
    if (autoHideMs > 0) {
      transformHudTimer = global.setTimeout(() => {
        transformHudTimer = 0;
        dom.stageTransformHud.classList.remove("is-visible");
      }, autoHideMs);
    }
  }

  function syncHeroTransformSliders() {
    const ht = appState.settings.hero_transform;
    if (dom.rangeHeroX) dom.rangeHeroX.value = String(Math.round(ht.x));
    if (dom.valHeroX) dom.valHeroX.textContent = `${Math.round(ht.x)}px`;
    if (dom.rangeHeroY) dom.rangeHeroY.value = String(Math.round(ht.y));
    if (dom.valHeroY) dom.valHeroY.textContent = `${Math.round(ht.y)}px`;
    if (dom.rangeHeroScale) dom.rangeHeroScale.value = String(Math.round(ht.scale * 100));
    if (dom.valHeroScale) dom.valHeroScale.textContent = `${ht.scale.toFixed(2)}x`;
  }

  function clearPendingPoke() {
    if (pendingPokeTimer) {
      global.clearTimeout(pendingPokeTimer);
      pendingPokeTimer = 0;
    }
  }

  function resetHeroTransform() {
    clearPendingPoke();
    cancelActiveHeroDrag();
    appState.settings.hero_transform = { x: 0, y: 0, scale: 1.0, flip_x: false };
    applyHeroTransform();
    syncHeroTransformSliders();
    if (dom.chkFlipX) dom.chkFlipX.checked = false;
    showTransformHud("立绘构图已复位", 1200);
    persistSettings(true);
  }

  function setupHeroStageGestures() {
    let dragSession = null;

    const releaseCaptureSafe = (pid) => {
      if (pid === undefined || pid === null) return;
      try {
        if (!dom.heroPokeZone.hasPointerCapture || dom.heroPokeZone.hasPointerCapture(pid)) {
          dom.heroPokeZone.releasePointerCapture(pid);
        }
      } catch (_) {
        // ignore
      }
    };

    const abortDrag = (commitIfMoved) => {
      if (!dragSession) return;
      const wasMoved = dragSession.moved;
      const pid = dragSession.pointerId;
      dragSession = null;
      isHeroDragging = false;
      dom.heroPokeZone.classList.remove("is-dragging");
      dom.viewport.classList.remove("is-hero-dragging");
      if (spineStage) spineStage.setDragging(false);
      releaseCaptureSafe(pid);
      if (wasMoved && commitIfMoved) {
        const ht = appState.settings.hero_transform;
        showTransformHud(`位置 ${Math.round(ht.x)}, ${Math.round(ht.y)} · 双击或按 R 复位`, 1200);
        persistSettings(false);
      }
    };

    cancelActiveHeroDrag = () => abortDrag(false);

    const endDrag = (e, allowPoke) => {
      if (!dragSession) return;
      if (e && e.pointerId !== undefined && e.pointerId !== dragSession.pointerId) return;
      const startX = dragSession.startX;
      const startY = dragSession.startY;
      const upX = e ? e.clientX : startX;
      const upY = e ? e.clientY : startY;
      const finalDist = Math.hypot(upX - startX, upY - startY);
      const wasMoved = dragSession.moved;
      const exceededClickThreshold = wasMoved || finalDist >= 6;
      const pid = dragSession.pointerId;
      dragSession = null;
      isHeroDragging = false;
      dom.heroPokeZone.classList.remove("is-dragging");
      dom.viewport.classList.remove("is-hero-dragging");
      if (spineStage) spineStage.setDragging(false);
      releaseCaptureSafe(pid);

      if (wasMoved) {
        const ht = appState.settings.hero_transform;
        showTransformHud(`位置 ${Math.round(ht.x)}, ${Math.round(ht.y)} · 双击或按 R 复位`, 1200);
        persistSettings(false);
      } else if (allowPoke && !exceededClickThreshold && !appState.settings.hide_hero && !activePanel) {
        if (e && e.detail >= 2) {
          clearPendingPoke();
          return;
        }
        clearPendingPoke();
        pendingPokeTimer = global.setTimeout(() => {
          pendingPokeTimer = 0;
          if (!isHeroDragging && !dragSession && !activePanel && !appState.settings.hide_hero) {
            handleHeroStagePoke(upX, upY);
          }
        }, DOUBLE_CLICK_DELAY_MS);
      }
    };

    dom.heroPokeZone.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.isPrimary === false) return;
      if (activePanel || appState.settings.hide_hero) return;
      if (dragSession) {
        abortDrag(false);
      }
      const ht = appState.settings.hero_transform;
      dragSession = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origX: Number(ht.x) || 0,
        origY: Number(ht.y) || 0,
        moved: false
      };
      // Capture immediately on pointerdown so releasing outside the stage never orphans a drag
      try {
        dom.heroPokeZone.setPointerCapture(e.pointerId);
      } catch (_) {
        // ignore
      }
    });

    dom.heroPokeZone.addEventListener("pointermove", (e) => {
      if (!dragSession || e.pointerId !== dragSession.pointerId) return;
      if (e.pointerType === "mouse" && (e.buttons & 1) === 0) {
        abortDrag(dragSession.moved);
        return;
      }
      const dx = e.clientX - dragSession.startX;
      const dy = e.clientY - dragSession.startY;

      if (!dragSession.moved && Math.hypot(dx, dy) >= 6) {
        clearPendingPoke();
        dragSession.moved = true;
        isHeroDragging = true;
        localSettingsRev += 1;
        dom.heroPokeZone.classList.add("is-dragging");
        dom.viewport.classList.add("is-hero-dragging");
        if (spineStage) spineStage.setDragging(true);
      }

      if (dragSession.moved) {
        const nx = Math.round(clampNum(dragSession.origX + dx, -500, 500, 0));
        const ny = Math.round(clampNum(dragSession.origY + dy, -500, 500, 0));
        appState.settings.hero_transform.x = nx;
        appState.settings.hero_transform.y = ny;
        applyHeroTransform();
        syncHeroTransformSliders();
        showTransformHud(`位置 ${nx}, ${ny} · 双击或按 R 复位`, 0);
      }
    });

    dom.heroPokeZone.addEventListener("pointerup", (e) => endDrag(e, true));
    dom.heroPokeZone.addEventListener("pointercancel", (e) => endDrag(e, false));
    dom.heroPokeZone.addEventListener("lostpointercapture", (e) => {
      if (dragSession && e.pointerId === dragSession.pointerId) {
        abortDrag(dragSession.moved);
      }
    });
    global.addEventListener("blur", () => {
      clearPendingPoke();
      abortDrag(dragSession ? dragSession.moved : false);
    });

    dom.heroPokeZone.addEventListener("dblclick", (e) => {
      clearPendingPoke();
      if (e.button !== 0 || activePanel || appState.settings.hide_hero) return;
      resetHeroTransform();
    });

    const handleStageWheel = (e) => {
      if (appState.settings.hide_hero || !e.deltaY) return;
      if (!isHeroDragging) {
        if (activePanel) return;
        if (
          e.target &&
          e.target.closest &&
          e.target.closest(
            ".slide-drawer, .slide-panel, .log-drawer, .studio-list, .panel-body, .dock-body, .log-list, select, textarea, input"
          )
        ) {
          return;
        }
      }
      e.preventDefault();
      const steps = clampNum(-e.deltaY / 100, -3, 3, 0);
      const factor = Math.pow(1.06, steps);
      const curScale = Number(appState.settings.hero_transform.scale) || 1.0;
      const nextScale = Math.round(clampNum(curScale * factor, 0.4, 2.4, 1.0) * 1000) / 1000;
      appState.settings.hero_transform.scale = nextScale;
      applyHeroTransform();
      syncHeroTransformSliders();
      showTransformHud(
        `缩放 ${Math.round(nextScale * 100)}% · 拖拽移动 · 双击或按 R 复位`,
        isHeroDragging ? 0 : 1200
      );
      persistSettings(false);
    };

    dom.heroPokeZone.addEventListener("wheel", handleStageWheel, { passive: false });
    // Also allow mouse-wheel zoom seamlessly while actively dragging with left button held
    global.addEventListener(
      "wheel",
      (e) => {
        if (isHeroDragging && e.target !== dom.heroPokeZone) {
          handleStageWheel(e);
        }
      },
      { passive: false }
    );
  }

  /* ==========================================================================
   * Custom Media Import / Delete / Drop
   * ========================================================================== */
  function handleMediaImported(msg) {
    const isBgmTarget =
      msg.target === "bgm" ||
      msg.kind === "bgm" ||
      msg.kind === "audio" ||
      isAudioPath(msg.url || msg.filename || "");
    if (isBgmTarget) {
      if ((msg.ok === false || !msg.url) && pendingDroppedAudioFallback) {
        const fb = pendingDroppedAudioFallback;
        pendingDroppedAudioFallback = null;
        const payload = {
          type: "import_dropped_bgm",
          cmd: "import_dropped_bgm",
          path: fb.path
        };
        if (fb.dropToken) payload.drop_token = fb.dropToken;
        sendIpc(payload);
        return;
      }
      pendingDroppedAudioFallback = null;
      handleBgmImported(msg);
      return;
    }
    if (msg.ok === false || !msg.url) {
      if (!msg.cancelled) {
        const errText = msg.message || msg.error || "导入自定义素材失败";
        appendLog("media", errText, "error");
        showToast(errText, "err");
      }
      return;
    }
    const cleanUrl = sanitizeLocalMediaUrl(msg.url);
    if (!cleanUrl) {
      const errText = "已拒绝非本地来源的自定义素材地址";
      appendLog("media", errText, "error");
      showToast(errText, "err");
      return;
    }
    const kind = msg.kind || (isVideoPath(cleanUrl) ? "video" : "image");
    const filename = msg.filename || baseName(cleanUrl);

    if (!appState.custom_media.some((m) => m.filename === filename)) {
      appState.custom_media.unshift({ filename, url: cleanUrl, kind });
    }

    const target = msg.target === "hero" && kind !== "video" ? "hero" : "bg";
    if (target === "hero") {
      appState.settings.custom_hero_url = cleanUrl;
      appState.settings.hide_hero = false;
      if (appState.settings.visual_mode === "ak_spine" || appState.settings.visual_mode === "ak_static") {
        appState.settings.visual_mode = "custom";
      }
      showToast(`已更换看板立绘: ${filename}`, "ok");
    } else {
      appState.settings.custom_bg_url = cleanUrl;
      appState.settings.custom_bg_kind = kind;
      showToast(`已更换${kind === "video" ? "动态视频" : ""}壁纸: ${filename}`, "ok");
    }

    persistSettings(true);
    renderVisualStage();
    renderControlsFromSettings();
    renderMediaGalleries();
  }

  function handleMediaDeleted(msg) {
    if (msg.ok === false) {
      const errText = msg.message || msg.error || "删除素材失败";
      appendLog("media", errText, "error");
      showToast(errText, "err");
      return;
    }
    const filename = msg.filename || "";
    const removed = appState.custom_media.find((m) => m.filename === filename);
    appState.custom_media = appState.custom_media.filter((m) => m.filename !== filename);
    if (removed) {
      let dirty = false;
      if (appState.settings.custom_bg_url === removed.url) {
        appState.settings.custom_bg_url = "";
        appState.settings.custom_bg_kind = "";
        dirty = true;
      }
      if (appState.settings.custom_hero_url === removed.url) {
        appState.settings.custom_hero_url = "";
        dirty = true;
      }
      if (dirty) {
        persistSettings(true);
        renderVisualStage();
        if (isOfficialTerraActive()) {
          ensureOfficialVisualsLoaded();
        }
      }
    }
    renderMediaGalleries();
    showToast(`已删除素材: ${filename}`, "info");
  }

  function handleNativeFileDropped(filePath, dropToken) {
    if (!filePath) return;
    const name = baseName(filePath);
    if (isAudioPath(name)) {
      pendingDroppedAudioFallback = { path: filePath, dropToken: dropToken || "" };
      const payload = {
        type: "import_dropped_file",
        cmd: "import_dropped_file",
        path: filePath,
        target: "bgm"
      };
      if (dropToken) payload.drop_token = dropToken;
      sendIpc(payload);
      return;
    }
    if (!/\.(png|jpg|jpeg|webp|gif|mp4|webm)$/i.test(name)) {
      showToast("仅支持 PNG/JPG/WebP/GIF/MP4/WebM 视觉素材或 MP3/OGG/WAV/FLAC/M4A 音乐", "warn");
      return;
    }
    if (/\.(mp4|webm|gif|jpg|jpeg)$/i.test(name)) {
      const payload = { type: "import_dropped_file", path: filePath, target: "bg" };
      if (dropToken) payload.drop_token = dropToken;
      sendIpc(payload);
      return;
    }
    pendingDropPath = filePath;
    pendingDropToken = dropToken || "";
    dom.dropChoiceName.textContent = `已拖入 ${name}`;
    dom.dropChoiceBar.classList.remove("is-hidden");
  }

  /* ==========================================================================
   * Operator Favorites & Wallpaper Carousel Engine
   * ========================================================================== */
  function getCurrentFavoriteKeys() {
    const s = appState.settings;
    const terraActive = isOfficialTerraActive();
    if (terraActive && s.visual_mode === "ak_spine" && s.ak_dynchar_id) {
      const cid = getActiveOperatorCharId();
      const aliases = [s.ak_dynchar_id];
      if (cid && cid !== s.ak_dynchar_id) aliases.push(cid);
      return { primaryKey: s.ak_dynchar_id, aliasKeys: aliases };
    }
    if (terraActive && s.visual_mode === "ak_static" && s.ak_charart_id) {
      return { primaryKey: s.ak_charart_id, aliasKeys: [s.ak_charart_id] };
    }
    if (s.visual_mode === "custom" && s.custom_hero_url) {
      const customKey = `custom:${baseName(s.custom_hero_url)}`;
      return { primaryKey: customKey, aliasKeys: [customKey] };
    }
    const themeKey = `theme:${s.theme}`;
    return { primaryKey: themeKey, aliasKeys: [themeKey, s.theme] };
  }

  function isCurrentHeroFavorited() {
    const favs = appState.settings.favorite_operators || [];
    if (favs.length === 0) return false;
    const { aliasKeys } = getCurrentFavoriteKeys();
    return aliasKeys.some((k) => favs.includes(k));
  }

  function isCatalogItemFavorited(item, isSpineTab) {
    if (!item || !item.id) return false;
    const favs = appState.settings.favorite_operators || [];
    if (favs.length === 0) return false;
    if (favs.includes(item.id)) return true;
    if (isSpineTab && item.char_id && favs.includes(item.char_id)) return true;
    return false;
  }

  function toggleCurrentHeroFavorite() {
    const { primaryKey, aliasKeys } = getCurrentFavoriteKeys();
    if (!primaryKey) return;
    const favs = normalizeFavoriteList(appState.settings.favorite_operators);
    const wasFav = aliasKeys.some((k) => favs.includes(k));
    if (wasFav) {
      appState.settings.favorite_operators = favs.filter((id) => !aliasKeys.includes(id));
      showToast("已从看板收藏夹移除", "info");
    } else {
      favs.push(primaryKey);
      appState.settings.favorite_operators = normalizeFavoriteList(favs);
      showToast("★ 已加入看板收藏夹", "ok");
    }
    persistSettings(true);
    renderFavoriteUi();
    renderOperatorCatalog();
  }

  function toggleCatalogItemFavorite(item, isSpineTab) {
    if (!item || !item.id) return;
    const favs = normalizeFavoriteList(appState.settings.favorite_operators);
    const hasExact = favs.includes(item.id);
    const hasCharAlias = Boolean(isSpineTab && item.char_id && favs.includes(item.char_id));
    if (hasExact || hasCharAlias) {
      appState.settings.favorite_operators = favs.filter((id) => {
        if (id === item.id) return false;
        if (!hasExact && hasCharAlias && id === item.char_id) return false;
        return true;
      });
      showToast(`已取消收藏：${item.name || item.id}`, "info");
    } else {
      favs.push(item.id);
      appState.settings.favorite_operators = normalizeFavoriteList(favs);
      showToast(`★ 已收藏看板：${item.name || item.id}`, "ok");
    }
    persistSettings(true);
    renderFavoriteUi();
    renderOperatorCatalog();
  }

  function countFavoritedForSubtab(isSpineTab) {
    const sourceList = isSpineTab ? appState.catalog.dynchars : appState.catalog.chararts;
    if (!Array.isArray(sourceList) || sourceList.length === 0) {
      return (appState.settings.favorite_operators || []).length;
    }
    let count = 0;
    sourceList.forEach((item) => {
      if (isCatalogItemFavorited(item, isSpineTab)) count += 1;
    });
    return count;
  }

  function renderFavoriteUi() {
    const curFav = isCurrentHeroFavorited();
    if (dom.btnFavCurrent) {
      dom.btnFavCurrent.classList.toggle("is-favorited", curFav);
      dom.btnFavCurrent.setAttribute("aria-pressed", String(curFav));
      dom.btnFavCurrent.title = curFav ? "已收藏当前看板（点击取消收藏）" : "收藏当前看板";
    }
    if (dom.btnOpFilterAll && dom.btnOpFilterFav) {
      const favCount = countFavoritedForSubtab(activeOpSubtab === "spine");
      dom.btnOpFilterAll.classList.toggle("is-active", !opFavFilterOnly);
      dom.btnOpFilterAll.setAttribute("aria-pressed", String(!opFavFilterOnly));
      dom.btnOpFilterFav.classList.toggle("is-active", opFavFilterOnly);
      dom.btnOpFilterFav.setAttribute("aria-pressed", String(opFavFilterOnly));
      dom.btnOpFilterFav.textContent = `★ 收藏 (${favCount})`;
    }
  }

  function getActiveHeroPoolKey() {
    const s = appState.settings;
    const terraActive = isOfficialTerraActive();
    if (terraActive && s.visual_mode === "ak_spine") return `ak_spine:${s.ak_dynchar_id}`;
    if (terraActive && s.visual_mode === "ak_static") return `ak_static:${s.ak_charart_id}`;
    if (s.visual_mode === "custom" && s.custom_hero_url) {
      return `custom:${baseName(s.custom_hero_url)}`;
    }
    return `builtin:${s.theme}`;
  }

  function resolveFavoriteCandidatesPool() {
    const favs = appState.settings.favorite_operators || [];
    const seen = new Set();
    const pool = [];
    const pushUnique = (entry) => {
      const key = `${entry.kind}:${entry.id}`;
      if (seen.has(key)) return;
      seen.add(key);
      pool.push(entry);
    };

    favs.forEach((favId) => {
      const dynExact = appState.catalog.dynchars.find((d) => d.id === favId);
      if (dynExact) {
        pushUnique({
          kind: "ak_spine",
          id: dynExact.id,
          label: dynExact.name || dynExact.id
        });
        return;
      }
      const artExact = appState.catalog.chararts.find((c) => c.id === favId);
      if (artExact) {
        const dynByChar = appState.catalog.dynchars.find((d) => d.char_id === favId);
        if (dynByChar && appState.settings.visual_mode !== "ak_static") {
          pushUnique({
            kind: "ak_spine",
            id: dynByChar.id,
            label: dynByChar.name || dynByChar.id
          });
        } else {
          pushUnique({
            kind: "ak_static",
            id: artExact.id,
            label: artExact.name || artExact.id
          });
        }
        return;
      }
      const dynAlias = appState.catalog.dynchars.find((d) => d.char_id === favId);
      if (dynAlias) {
        pushUnique({
          kind: "ak_spine",
          id: dynAlias.id,
          label: dynAlias.name || dynAlias.id
        });
        return;
      }
      if (favId.startsWith("theme:")) {
        const tid = favId.slice(6);
        if (THEMES && THEMES.map[tid]) {
          pushUnique({ kind: "builtin", id: tid, label: THEMES.get(tid).name });
        }
        return;
      }
      if (THEMES && THEMES.map[favId]) {
        pushUnique({ kind: "builtin", id: favId, label: THEMES.get(favId).name });
        return;
      }
      if (favId.startsWith("custom:")) {
        const fname = favId.slice(7);
        const media =
          appState.custom_media.find((m) => m.filename === fname && m.kind !== "video") ||
          appState.illust_gallery.find((m) => m.filename === fname);
        if (media && media.url) {
          pushUnique({
            kind: "custom",
            id: fname,
            url: media.url,
            label: media.char_hint || fname
          });
        }
      }
    });

    return pool;
  }

  function switchToRandomOperator(opts) {
    const options = opts || {};
    const favPool = resolveFavoriteCandidatesPool();
    const usingFavs = favPool.length > 0;
    let pool = favPool;

    if (!usingFavs) {
      if (
        appState.settings.visual_mode === "ak_static" &&
        appState.catalog.chararts.length > 0
      ) {
        pool = appState.catalog.chararts.map((c) => ({
          kind: "ak_static",
          id: c.id,
          label: c.name || c.id
        }));
      } else if (appState.catalog.dynchars.length > 0) {
        pool = appState.catalog.dynchars.map((d) => ({
          kind: "ak_spine",
          id: d.id,
          label: d.name || d.id
        }));
      } else if (appState.catalog.chararts.length > 0) {
        pool = appState.catalog.chararts.map((c) => ({
          kind: "ak_static",
          id: c.id,
          label: c.name || c.id
        }));
      } else if (THEMES && Array.isArray(THEMES.list)) {
        pool = THEMES.list.map((t) => ({
          kind: "builtin",
          id: t.id,
          label: t.name
        }));
      }
    }

    if (!pool || pool.length === 0) return false;

    const activeKey = getActiveHeroPoolKey();
    const candidates = pool.filter((entry) => `${entry.kind}:${entry.id}` !== activeKey);

    if (candidates.length === 0) {
      if (!options.silent && !options.fromCarousel && !options.fromStartup) {
        showToast("收藏夹当前仅 1 位看板且已在舞台展示，可点击 ★ 添加更多看板", "info");
      }
      return false;
    }

    const chosen = candidates[Math.floor(Math.random() * candidates.length)];
    if (!chosen) return false;

    if (chosen.kind === "ak_spine") {
      selectOfficialDynchar(chosen.id);
    } else if (chosen.kind === "ak_static") {
      selectOfficialCharart(chosen.id);
    } else if (chosen.kind === "custom" && chosen.url) {
      const safeUrl = sanitizeLocalMediaUrl(chosen.url);
      if (safeUrl) {
        appState.settings.custom_hero_url = safeUrl;
        appState.settings.visual_mode = "custom";
        appState.settings.hide_hero = false;
        persistSettings(true);
        renderVisualStage();
        renderControlsFromSettings();
      }
    } else if (chosen.kind === "builtin") {
      selectTheme(chosen.id, Boolean(options.silent));
    }

    if (!options.silent) {
      showToast(
        `🎲 已随机切换${usingFavs ? "收藏" : ""}看板：${chosen.label}`,
        "ok"
      );
    }
    return true;
  }

  function maybeExecuteInitialRandomFav() {
    if (initialRandomFavDone || !settingsHydrated) return;
    const expectsCatalog = Boolean(
      appState.ak_client_assets_ready ||
        appState.ak_bundled_assets_ready ||
        previewHints.spineBase ||
        previewHints.homebgUrl
    );
    if (expectsCatalog && !appState.catalog.loaded) return;

    initialRandomFavDone = true;
    if (appState.settings.random_fav_on_start) {
      switchToRandomOperator({ silent: true, fromStartup: true });
    }
  }

  function syncCarouselTimer() {
    if (carouselTimer) {
      global.clearInterval(carouselTimer);
      carouselTimer = 0;
    }
    const sec = Number(appState.settings.carousel_interval_sec) || 0;
    if (sec <= 0) return;

    const intervalMs = Math.max(15, sec) * 1000;
    carouselTimer = global.setInterval(() => {
      if (
        appState.game_running ||
        document.hidden ||
        windowHiddenToTray ||
        isHeroDragging ||
        appState.loadingDyncharId ||
        appState.loadingCharartId
      ) {
        return;
      }
      switchToRandomOperator({ silent: true, fromCarousel: true });
    }, intervalMs);
  }

  /* ==========================================================================
   * Ambient BGM Radio Player (Offline Web Audio Synth + Local Custom + Official AK)
   * ========================================================================== */
  const SYNTH_PRESETS = {
    synth_terra: {
      // Airy Fmaj9 celestial starlight chord pad
      voices: [
        { freq: 174.61, type: "sine", detune: -4, gain: 0.30 },
        { freq: 261.63, type: "triangle", detune: 3, gain: 0.20 },
        { freq: 329.63, type: "sine", detune: -2, gain: 0.17 },
        { freq: 392.0, type: "sine", detune: 4, gain: 0.15 },
        { freq: 523.25, type: "triangle", detune: -3, gain: 0.09, shimmer: true }
      ],
      cutoffHz: 640,
      filterQ: 0.65,
      lfoHz: 0.085,
      lfoDepthHz: 210,
      shimmerHz: 0.052,
      shimmerDepth: 0.045
    },
    synth_rhodes: {
      // Warm nocturnal Dm9 / Am7 Rhodes Island bridge deck pad
      voices: [
        { freq: 110.0, type: "sine", detune: -3, gain: 0.28 },
        { freq: 146.83, type: "sine", detune: 2, gain: 0.26 },
        { freq: 220.0, type: "triangle", detune: -4, gain: 0.17 },
        { freq: 261.63, type: "sine", detune: 3, gain: 0.15, shimmer: true },
        { freq: 329.63, type: "sine", detune: -2, gain: 0.11 }
      ],
      cutoffHz: 430,
      filterQ: 0.78,
      lfoHz: 0.055,
      lfoDepthHz: 135,
      shimmerHz: 0.041,
      shimmerDepth: 0.038
    }
  };

  function setupBgmAudio() {
    if (bgmState.audio) {
      const a = bgmState.audio;
      a.loop = true;
      a.preload = "auto";
      a.addEventListener("play", () => {
        bgmState.playing = true;
        renderBgmControls();
      });
      a.addEventListener("pause", () => {
        if (bgmState.activeMode === "audio") {
          bgmState.playing = false;
          renderBgmControls();
        }
      });
      a.addEventListener("error", () => {
        if (bgmState.activeMode === "audio") {
          bgmState.playing = false;
          renderBgmControls();
        }
      });
    }

    // Smoothly unlock suspended Web Audio / HTML5 Audio on first user interaction if bgm_enabled was persisted
    const unlockOnGesture = () => {
      if (!bgmState.pendingUnlock) return;
      bgmState.pendingUnlock = false;
      if (appState.settings.bgm_enabled && !shouldMuteBgmForGame()) {
        syncBgmPlayback();
      }
    };
    document.addEventListener("pointerdown", unlockOnGesture, { passive: true });
    document.addEventListener("keydown", unlockOnGesture, { passive: true });
  }

  function clearBgmFadeTimer() {
    if (bgmState.fadeTimer) {
      global.clearInterval(bgmState.fadeTimer);
      bgmState.fadeTimer = 0;
    }
  }

  function fadeBgmAudioTo(targetVolume, durationMs, onComplete) {
    clearBgmFadeTimer();
    const a = bgmState.audio;
    if (!a) {
      if (onComplete) onComplete();
      return;
    }
    const clampedTarget = clampNum(targetVolume, 0, 1, 0);
    if (!durationMs || durationMs <= 20) {
      a.volume = clampedTarget;
      if (onComplete) onComplete();
      return;
    }
    const startVol = clampNum(a.volume, 0, 1, 0);
    const steps = Math.max(4, Math.round(durationMs / 30));
    let step = 0;
    bgmState.fadeTimer = global.setInterval(() => {
      step += 1;
      const ratio = Math.min(1, step / steps);
      a.volume = clampNum(startVol + (clampedTarget - startVol) * ratio, 0, 1, clampedTarget);
      if (step >= steps) {
        clearBgmFadeTimer();
        if (onComplete) onComplete();
      }
    }, 30);
  }

  function ensureBgmAudioContext() {
    if (bgmState.audioCtx) return bgmState.audioCtx;
    const Ctor = global.AudioContext || global.webkitAudioContext;
    if (!Ctor) return null;
    try {
      bgmState.audioCtx = new Ctor();
      return bgmState.audioCtx;
    } catch (_) {
      return null;
    }
  }

  function retireSynthSession(session, immediate) {
    if (!session) return;
    const ctx = session.ctx;
    const stopNodes = () => {
      session.oscillators.forEach((osc) => {
        try {
          osc.stop();
          osc.disconnect();
        } catch (_) {
          // ignore
        }
      });
      try {
        session.masterGain.disconnect();
      } catch (_) {
        // ignore
      }
      if (bgmState.audioCtx && !bgmState.synthSession && bgmState.audioCtx.state === "running") {
        bgmState.audioCtx.suspend().catch(() => {});
      }
    };

    if (immediate || !ctx || ctx.state !== "running") {
      stopNodes();
      return;
    }
    try {
      const now = ctx.currentTime;
      session.masterGain.gain.cancelScheduledValues(now);
      session.masterGain.gain.setValueAtTime(
        Math.max(0.0001, session.masterGain.gain.value),
        now
      );
      session.masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.22);
    } catch (_) {
      // ignore
    }
    global.setTimeout(stopNodes, 260);
  }

  function startSynthSession(presetId, unitVolume) {
    const ctx = ensureBgmAudioContext();
    if (!ctx) return false;

    const preset = SYNTH_PRESETS[presetId] || SYNTH_PRESETS.synth_terra;
    const targetGain = Math.max(0.0001, clampNum(unitVolume, 0, 1, 0.4) * 0.24);

    if (bgmState.synthSession && bgmState.synthSession.presetId === presetId) {
      if (ctx.state === "suspended") {
        ctx.resume().catch(() => {
          bgmState.pendingUnlock = true;
        });
      }
      try {
        const now = ctx.currentTime;
        bgmState.synthSession.masterGain.gain.cancelScheduledValues(now);
        bgmState.synthSession.masterGain.gain.setTargetAtTime(targetGain, now, 0.16);
      } catch (_) {
        // ignore
      }
      bgmState.activeMode = "synth";
      bgmState.activeTrackId = presetId;
      bgmState.playing = ctx.state === "running";
      if (ctx.state !== "running") {
        ctx
          .resume()
          .then(() => {
            if (bgmState.synthSession && bgmState.activeMode === "synth") {
              bgmState.playing = true;
              renderBgmControls();
            }
          })
          .catch(() => {
            bgmState.pendingUnlock = true;
            bgmState.playing = false;
            renderBgmControls();
          });
      }
      renderBgmControls();
      return true;
    }

    const prev = bgmState.synthSession;
    bgmState.synthSession = null;
    if (prev) retireSynthSession(prev, false);

    const now = ctx.currentTime;
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.connect(ctx.destination);

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(preset.cutoffHz, now);
    filter.Q.setValueAtTime(preset.filterQ, now);
    filter.connect(masterGain);

    const oscillators = [];

    // Gentle low-pass cutoff LFO
    const filterLfo = ctx.createOscillator();
    filterLfo.type = "sine";
    filterLfo.frequency.setValueAtTime(preset.lfoHz, now);
    const filterLfoGain = ctx.createGain();
    filterLfoGain.gain.setValueAtTime(preset.lfoDepthHz, now);
    filterLfo.connect(filterLfoGain);
    filterLfoGain.connect(filter.frequency);
    filterLfo.start(now);
    oscillators.push(filterLfo);

    // Subtle shimmer amplitude LFO
    const shimmerLfo = ctx.createOscillator();
    shimmerLfo.type = "sine";
    shimmerLfo.frequency.setValueAtTime(preset.shimmerHz, now);
    const shimmerLfoGain = ctx.createGain();
    shimmerLfoGain.gain.setValueAtTime(preset.shimmerDepth, now);
    shimmerLfo.connect(shimmerLfoGain);
    shimmerLfo.start(now);
    oscillators.push(shimmerLfo);

    preset.voices.forEach((v) => {
      const osc = ctx.createOscillator();
      osc.type = v.type;
      osc.frequency.setValueAtTime(v.freq, now);
      if (v.detune) osc.detune.setValueAtTime(v.detune, now);
      const vGain = ctx.createGain();
      vGain.gain.setValueAtTime(v.gain, now);
      if (v.shimmer) {
        shimmerLfoGain.connect(vGain.gain);
      }
      osc.connect(vGain);
      vGain.connect(filter);
      osc.start(now);
      oscillators.push(osc);
    });

    masterGain.gain.setTargetAtTime(targetGain, now, 0.26);

    const session = {
      ctx,
      presetId,
      masterGain,
      oscillators
    };
    bgmState.synthSession = session;
    bgmState.activeMode = "synth";
    bgmState.activeTrackId = presetId;

    if (ctx.state === "running") {
      bgmState.playing = true;
      renderBgmControls();
    } else {
      ctx
        .resume()
        .then(() => {
          if (bgmState.synthSession === session) {
            bgmState.playing = true;
            renderBgmControls();
          }
        })
        .catch(() => {
          bgmState.pendingUnlock = true;
          bgmState.playing = false;
          renderBgmControls();
        });
    }
    return true;
  }

  function stopAudioElementSmooth(immediate) {
    const a = bgmState.audio;
    if (!a) return;
    if (immediate || a.paused) {
      clearBgmFadeTimer();
      try {
        a.pause();
      } catch (_) {
        // ignore
      }
      return;
    }
    fadeBgmAudioTo(0, 220, () => {
      try {
        a.pause();
      } catch (_) {
        // ignore
      }
    });
  }

  function stopAllBgmOutputs(immediate) {
    if (bgmState.synthSession) {
      const prev = bgmState.synthSession;
      bgmState.synthSession = null;
      retireSynthSession(prev, Boolean(immediate));
    }
    stopAudioElementSmooth(Boolean(immediate));
    bgmState.playing = false;
    bgmState.activeMode = "";
  }

  function shouldMuteBgmForGame() {
    return Boolean(appState.game_running && appState.settings.mute_bgm_in_game);
  }

  function playBgmAudioUrl(rawUrl, trackId) {
    const cleanUrl = sanitizeLocalMediaUrl(rawUrl);
    if (!cleanUrl || !bgmState.audio) {
      bgmState.playing = false;
      renderBgmControls();
      return;
    }

    if (bgmState.synthSession) {
      const prev = bgmState.synthSession;
      bgmState.synthSession = null;
      retireSynthSession(prev, false);
    }

    const a = bgmState.audio;
    const targetVol = clampNum(appState.settings.bgm_volume, 0, 1, 0.4);
    bgmState.activeMode = "audio";
    bgmState.activeTrackId = trackId;

    const sameSrc = a.dataset && a.dataset.trackUrl === cleanUrl;
    if (!sameSrc) {
      clearBgmFadeTimer();
      try {
        a.pause();
      } catch (_) {
        // ignore
      }
      if (a.dataset) a.dataset.trackUrl = cleanUrl;
      a.src = cleanUrl;
      a.currentTime = 0;
    }

    if (a.paused) {
      a.volume = Math.min(0.04, targetVol);
      const p = a.play();
      if (p && typeof p.then === "function") {
        p.then(() => {
          bgmState.playing = true;
          fadeBgmAudioTo(targetVol, 240);
          renderBgmControls();
        }).catch(() => {
          bgmState.pendingUnlock = true;
          bgmState.playing = false;
          renderBgmControls();
        });
      } else {
        bgmState.playing = true;
        fadeBgmAudioTo(targetVol, 240);
        renderBgmControls();
      }
    } else {
      bgmState.playing = true;
      fadeBgmAudioTo(targetVol, 160);
      renderBgmControls();
    }
  }

  function syncBgmPlayback() {
    const s = appState.settings;
    const wantEnabled = Boolean(s.bgm_enabled);
    const mutedForGame = wantEnabled && shouldMuteBgmForGame();
    bgmState.mutedByGame = mutedForGame;

    if (!wantEnabled || mutedForGame) {
      stopAllBgmOutputs(false);
      renderBgmControls();
      return;
    }

    const track = s.bgm_track || "synth_terra";
    if (track === "synth_terra" || track === "synth_rhodes") {
      stopAudioElementSmooth(false);
      startSynthSession(track, s.bgm_volume);
      return;
    }

    if (track.startsWith("custom:")) {
      const fname = track.slice(7);
      const found = bgmState.customTracks.find(
        (t) => t.id === track || t.filename === fname
      );
      const rawUrl =
        (found && found.url) ||
        (fname ? `/custom-bgm/${encodeURIComponent(fname)}` : "");
      playBgmAudioUrl(rawUrl, track);
      return;
    }

    if (track.startsWith("ak:")) {
      const bgmId = track.slice(3);
      if (!bgmId) return;
      const found = bgmState.akTracks.find(
        (t) => t.id === track || t.bgm_id === bgmId
      );
      if (found && found.cached && found.url) {
        playBgmAudioUrl(found.url, track);
      } else if (
        bgmState.extractingBgmId !== bgmId &&
        !bgmState.failedAkBgmIds.has(bgmId)
      ) {
        stopAllBgmOutputs(false);
        requestExtractAkBgm(bgmId);
      } else {
        renderBgmControls();
      }
      return;
    }

    // Unknown track fallback -> built-in synth
    appState.settings.bgm_track = "synth_terra";
    stopAudioElementSmooth(false);
    startSynthSession("synth_terra", s.bgm_volume);
    renderBgmTrackOptions();
  }

  function applyLiveBgmVolume(unitVol) {
    const v = clampNum(unitVol, 0, 1, 0.4);
    if (bgmState.activeMode === "synth" && bgmState.synthSession) {
      const ctx = bgmState.synthSession.ctx;
      if (ctx && ctx.state === "running") {
        const now = ctx.currentTime;
        bgmState.synthSession.masterGain.gain.cancelScheduledValues(now);
        bgmState.synthSession.masterGain.gain.setTargetAtTime(
          Math.max(0.0001, v * 0.24),
          now,
          0.04
        );
      }
    } else if (bgmState.activeMode === "audio" && bgmState.audio) {
      clearBgmFadeTimer();
      bgmState.audio.volume = v;
    }
  }

  function normalizeBgmTracksPayload(msg) {
    const root =
      msg && msg.data && typeof msg.data === "object" && !Array.isArray(msg.data)
        ? msg.data
        : msg || {};

    const customOut = [];
    const akOut = [];
    const seenCustom = new Set();
    const seenAk = new Set();

    const pushCustom = (item) => {
      if (!item) return;
      const rawObj = typeof item === "string" ? { filename: item } : item;
      const fname = String(
        rawObj.filename ||
          String(rawObj.id || "").replace(/^custom:/, "") ||
          baseName(rawObj.url || "")
      ).trim();
      if (!fname || seenCustom.has(fname)) return;
      seenCustom.add(fname);
      const rawUrl = rawObj.url || `/custom-bgm/${encodeURIComponent(fname)}`;
      customOut.push({
        id: `custom:${fname}`,
        filename: fname,
        label: String(rawObj.label || rawObj.name || rawObj.title || fname),
        url: sanitizeLocalMediaUrl(rawUrl)
      });
    };

    const pushAk = (item) => {
      if (!item || typeof item !== "object") return;
      const bgmId = String(
        item.bgm_id || String(item.id || "").replace(/^ak:/, "")
      ).trim();
      if (!bgmId || seenAk.has(bgmId)) return;
      seenAk.add(bgmId);
      const cleanUrl = item.url ? sanitizeLocalMediaUrl(item.url) : "";
      akOut.push({
        id: `ak:${bgmId}`,
        bgm_id: bgmId,
        label: String(item.label || item.name || item.title || bgmId),
        cached: Boolean(item.cached && cleanUrl),
        url: cleanUrl
      });
    };

    if (Array.isArray(root.tracks) || Array.isArray(root.bgm_tracks)) {
      const flat = Array.isArray(root.tracks) ? root.tracks : root.bgm_tracks;
      flat.forEach((item) => {
        if (!item || typeof item !== "object") return;
        const idStr = String(item.id || "");
        const kindStr = String(item.kind || item.source || "").toLowerCase();
        if (kindStr === "custom" || idStr.startsWith("custom:")) {
          pushCustom(item);
        } else if (
          kindStr === "ak" ||
          kindStr === "official" ||
          idStr.startsWith("ak:") ||
          item.bgm_id
        ) {
          pushAk(item);
        }
      });
    }

    const customArr =
      root.custom || root.custom_tracks || root.custom_bgms || null;
    if (Array.isArray(customArr)) {
      customArr.forEach(pushCustom);
    }

    const akArr =
      root.official ||
      root.ak_tracks ||
      root.ak_bgms ||
      root.official_bgms ||
      root.official_tracks ||
      null;
    if (Array.isArray(akArr)) {
      akArr.forEach(pushAk);
    }

    return { customOut, akOut };
  }

  function handleBgmTracksList(msg) {
    if (msg && msg.ok === false) return;
    const { customOut, akOut } = normalizeBgmTracksPayload(msg);

    // Preserve any local preview blob tracks created in standalone browser mode
    const blobTracks = bgmState.customTracks.filter(
      (t) => t.url && t.url.startsWith("blob:")
    );
    blobTracks.forEach((bt) => {
      if (!customOut.some((c) => c.id === bt.id)) {
        customOut.unshift(bt);
      }
    });

    bgmState.tracksLoaded = true;
    bgmState.customTracks = customOut;
    bgmState.akTracks = akOut;

    const cur = appState.settings.bgm_track || "synth_terra";
    if (
      cur.startsWith("custom:") &&
      !bgmState.customTracks.some((t) => t.id === cur)
    ) {
      appState.settings.bgm_track = "synth_terra";
      persistSettings(true);
    }

    renderBgmTrackOptions();
    renderBgmControls();
    if (appState.settings.bgm_enabled) {
      syncBgmPlayback();
    }
  }

  function handleBgmImported(msg) {
    pendingDroppedAudioFallback = null;
    if (msg.ok === false) {
      if (!msg.cancelled) {
        const errText = msg.message || msg.error || "导入音乐文件失败";
        appendLog("bgm", errText, "error");
        showToast(errText, "err");
      }
      return;
    }

    const trackObj =
      msg.track && typeof msg.track === "object" ? msg.track : null;
    const fname = String(
      msg.filename ||
        (trackObj && (trackObj.filename || String(trackObj.id || "").replace(/^custom:/, ""))) ||
        String((typeof msg.track === "string" ? msg.track : "") || msg.id || "").replace(/^custom:/, "") ||
        baseName(msg.url || (trackObj && trackObj.url) || "")
    ).trim();
    if (!fname) return;

    const rawUrl = msg.url || `/custom-bgm/${encodeURIComponent(fname)}`;
    const cleanUrl = sanitizeLocalMediaUrl(rawUrl);
    if (!cleanUrl) {
      showToast("已拒绝非本地来源的音乐地址", "err");
      return;
    }

    const trackId = `custom:${fname}`;
    const existingIdx = bgmState.customTracks.findIndex((t) => t.id === trackId);
    const entry = {
      id: trackId,
      filename: fname,
      label: String(msg.label || msg.name || fname),
      url: cleanUrl
    };
    if (existingIdx >= 0) {
      bgmState.customTracks[existingIdx] = entry;
    } else {
      bgmState.customTracks.unshift(entry);
    }
    if (!HAS_NATIVE_IPC) {
      mockStore.custom_bgms = bgmState.customTracks.slice();
    }

    appState.settings.bgm_track = trackId;
    appState.settings.bgm_enabled = true;
    persistSettings(true);
    renderBgmTrackOptions();
    renderBgmControls();
    syncBgmPlayback();
    appendLog("bgm", `已导入自定义音乐: ${fname}`, "ok");
    showToast(`已导入并切换音乐: ${fname}`, "ok");
  }

  function requestDeleteCustomBgm() {
    const cur = String(appState.settings.bgm_track || "");
    if (!cur.startsWith("custom:")) return;
    const filename = cur.slice(7);
    if (!filename) return;

    const found = bgmState.customTracks.find((t) => t.id === cur);
    if (found && found.url && found.url.startsWith("blob:")) {
      handleBgmDeleted({ ok: true, filename });
      return;
    }

    if (bgmState.deleteFallbackTimer) {
      global.clearTimeout(bgmState.deleteFallbackTimer);
      bgmState.deleteFallbackTimer = 0;
    }

    sendIpc({
      type: "delete_custom_bgm",
      cmd: "delete_custom_bgm",
      filename,
      track: cur
    });

    // Fallback alias if backend registered delete_bgm_file instead
    bgmState.deleteFallbackTimer = global.setTimeout(() => {
      bgmState.deleteFallbackTimer = 0;
      if (bgmState.customTracks.some((t) => t.filename === filename)) {
        sendIpc({
          type: "delete_bgm_file",
          cmd: "delete_bgm_file",
          filename,
          track: cur
        });
      }
    }, 340);
  }

  function handleBgmDeleted(msg) {
    if (bgmState.deleteFallbackTimer) {
      global.clearTimeout(bgmState.deleteFallbackTimer);
      bgmState.deleteFallbackTimer = 0;
    }
    if (msg.ok === false) {
      const errText = msg.message || msg.error || "删除自定义音乐失败";
      appendLog("bgm", errText, "error");
      showToast(errText, "err");
      return;
    }
    const filename = String(
      msg.filename || String(msg.track || "").replace(/^custom:/, "")
    ).trim();
    const trackId = `custom:${filename}`;
    bgmState.customTracks = bgmState.customTracks.filter(
      (t) => t.id !== trackId && t.filename !== filename
    );

    if (appState.settings.bgm_track === trackId) {
      appState.settings.bgm_track = "synth_terra";
      persistSettings(true);
      syncBgmPlayback();
    }
    renderBgmTrackOptions();
    renderBgmControls();
    showToast(`已删除自定义音乐: ${filename}`, "info");
  }

  function requestExtractAkBgm(bgmId) {
    if (!bgmId) return;
    bgmState.extractingBgmId = bgmId;
    updateStageLoadingPill();
    renderBgmTrackOptions();
    renderBgmControls();
    sendIpc({
      type: "extract_ak_bgm",
      cmd: "extract_ak_bgm",
      bgm_id: bgmId,
      id: bgmId
    });
  }

  function handleAkBgmExtracted(msg) {
    const bgmId = String(
      msg.bgm_id || msg.id || String(msg.track || "").replace(/^ak:/, "")
    ).trim();
    if (bgmState.extractingBgmId === bgmId || !bgmId) {
      bgmState.extractingBgmId = "";
    }
    updateStageLoadingPill();

    if (msg.ok === false || !msg.url) {
      if (bgmId) bgmState.failedAkBgmIds.add(bgmId);
      const errText = msg.error || msg.message || "解包官方配乐失败";
      appendLog("bgm", `官方配乐 ${bgmId} 解包失败: ${errText}`, "warn");
      if (isMissingAssetExtractorDepError(errText)) {
        assetMissingDepDetected = true;
        assetMissingDepToastShown = true;
        showToast(ASSET_MISSING_DEP_HINT, "err", 6800);
      } else {
        showToast(`官方配乐加载失败: ${errText}`, "warn");
      }
      renderBgmTrackOptions();
      renderBgmControls();
      return;
    }

    const cleanUrl = sanitizeLocalMediaUrl(msg.url);
    if (!cleanUrl) {
      appendLog("bgm", `官方配乐 ${bgmId} 返回非法本地地址`, "error");
      renderBgmControls();
      return;
    }

    bgmState.failedAkBgmIds.delete(bgmId);
    const trackId = `ak:${bgmId}`;
    const found = bgmState.akTracks.find(
      (t) => t.id === trackId || t.bgm_id === bgmId
    );
    if (found) {
      found.cached = true;
      found.url = cleanUrl;
    } else {
      bgmState.akTracks.push({
        id: trackId,
        bgm_id: bgmId,
        label: String(msg.name || msg.label || bgmId),
        cached: true,
        url: cleanUrl
      });
    }

    if (!msg.cached) {
      appendLog("bgm", `已解包官方客户端配乐: ${bgmId}`, "ok");
      sendIpc({ type: "get_state" });
    }

    renderBgmTrackOptions();
    renderBgmControls();
    if (
      appState.settings.bgm_enabled &&
      appState.settings.bgm_track === trackId &&
      !shouldMuteBgmForGame()
    ) {
      playBgmAudioUrl(cleanUrl, trackId);
    }
  }

  function renderBgmTrackOptions() {
    const sel = dom.selBgmTrack;
    if (!sel) return;
    const curTrack = appState.settings.bgm_track || "synth_terra";
    sel.textContent = "";

    // Group 1: Built-in Offline Synth
    const grpSynth = document.createElement("optgroup");
    grpSynth.label = "内置离线合成音";
    BUILTIN_SYNTH_TRACKS.forEach((t) => {
      const opt = document.createElement("option");
      opt.value = t.id;
      opt.textContent = t.label;
      grpSynth.appendChild(opt);
    });
    sel.appendChild(grpSynth);

    // Group 2: Local Custom Audio
    const grpCustom = document.createElement("optgroup");
    grpCustom.label = "本地自定义音乐";
    const customList = bgmState.customTracks.slice();
    if (
      !bgmState.tracksLoaded &&
      curTrack.startsWith("custom:") &&
      !customList.some((t) => t.id === curTrack)
    ) {
      const fname = curTrack.slice(7);
      customList.push({ id: curTrack, filename: fname, label: fname, url: "" });
    }
    if (customList.length === 0) {
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.disabled = true;
      placeholder.textContent = "暂无自定义音乐（点击「+ 导入音乐」或拖入音频）";
      grpCustom.appendChild(placeholder);
    } else {
      customList.forEach((t) => {
        const opt = document.createElement("option");
        opt.value = t.id;
        opt.textContent = `♪ ${t.label}`;
        grpCustom.appendChild(opt);
      });
    }
    sel.appendChild(grpCustom);

    // Group 3: Official Client BGM
    const grpAk = document.createElement("optgroup");
    grpAk.label = "本机客户端官方配乐";
    const akList = bgmState.akTracks.slice();
    if (
      !bgmState.tracksLoaded &&
      curTrack.startsWith("ak:") &&
      !akList.some((t) => t.id === curTrack)
    ) {
      const bid = curTrack.slice(3);
      akList.push({ id: curTrack, bgm_id: bid, label: bid, cached: false, url: "" });
    }
    if (akList.length === 0) {
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.disabled = true;
      placeholder.textContent = appState.exe_exists
        ? "暂无可用官方配乐条目"
        : "选择 Arknights.exe 后解锁官方配乐";
      grpAk.appendChild(placeholder);
    } else {
      akList.forEach((t) => {
        const opt = document.createElement("option");
        opt.value = t.id;
        const prefix =
          bgmState.extractingBgmId === t.bgm_id
            ? "⟳ "
            : t.cached
              ? "✓ "
              : "✦ ";
        opt.textContent = `${prefix}${t.label}`;
        grpAk.appendChild(opt);
      });
    }
    sel.appendChild(grpAk);

    const hasMatch = Array.from(sel.options).some(
      (o) => !o.disabled && o.value === curTrack
    );
    sel.value = hasMatch ? curTrack : "synth_terra";
  }

  function renderBgmControls() {
    if (!dom.bgmCard) return;
    const s = appState.settings;
    const isEnabled = Boolean(s.bgm_enabled);
    const isMutedGame = isEnabled && shouldMuteBgmForGame();
    const isExtracting = Boolean(bgmState.extractingBgmId);
    const isCustom = String(s.bgm_track || "").startsWith("custom:");
    const pct = Math.round(clampNum(s.bgm_volume, 0, 1, 0.4) * 100);

    dom.btnBgmDelete.classList.toggle("is-hidden", !isCustom);
    dom.rangeBgmVol.value = String(pct);
    dom.valBgmVol.textContent = `${pct}%`;
    dom.chkMuteBgmIngame.checked = Boolean(s.mute_bgm_in_game);

    const showActive = isEnabled && !isMutedGame;
    dom.btnBgmToggle.classList.toggle("is-playing", showActive);
    dom.btnBgmToggle.setAttribute("aria-pressed", String(isEnabled));
    dom.iconBgmPlay.classList.toggle("is-hidden", showActive);
    dom.iconBgmPause.classList.toggle("is-hidden", !showActive);

    if (dom.selBgmTrack && dom.selBgmTrack.value !== s.bgm_track) {
      const canSelect = Array.from(dom.selBgmTrack.options).some(
        (o) => !o.disabled && o.value === s.bgm_track
      );
      if (canSelect) dom.selBgmTrack.value = s.bgm_track;
    }

    if (isExtracting) {
      dom.bgmStatusBadge.textContent = "解包中...";
    } else if (isMutedGame) {
      dom.bgmStatusBadge.textContent = "游戏中静音";
    } else if (isEnabled) {
      dom.bgmStatusBadge.textContent = bgmState.pendingUnlock ? "点击唤醒" : "播放中";
    } else {
      dom.bgmStatusBadge.textContent = "待机";
    }

    if (dom.btnTopbarBgm) {
      dom.btnTopbarBgm.classList.toggle("is-playing", showActive);
      dom.btnTopbarBgm.classList.toggle("is-muted-game", isMutedGame);
      dom.btnTopbarBgm.setAttribute("aria-pressed", String(isEnabled));
    }
  }

  /* ==========================================================================
   * Persistence Helpers
   * ========================================================================== */
  function persistSettings(immediate) {
    localSettingsRev += 1;
    if (saveTimer) {
      global.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    const emit = () => {
      saveTimer = 0;
      const rev = localSettingsRev;
      latestSettingsSaveReqId = sendIpc({
        type: "save_settings",
        settings: cloneSettings(appState.settings)
      });
      saveReqRevs.set(latestSettingsSaveReqId, rev);
      if (saveReqRevs.size > 64) {
        const oldestKey = saveReqRevs.keys().next().value;
        saveReqRevs.delete(oldestKey);
      }
    };
    if (immediate) {
      emit();
    } else {
      saveTimer = global.setTimeout(emit, 220);
    }
  }

  /* ==========================================================================
   * Visual Rendering — Terra Glass, Official Spine, Static Portraits & Themes
   * ========================================================================== */
  function resolveEffectiveGlass() {
    if (previewHints.glassOverride === "light" || previewHints.glassOverride === "dark") {
      return previewHints.glassOverride;
    }
    const g = appState.settings.glass_tone;
    if (g === "light" || g === "dark") return g;

    if (!isOfficialTerraActive()) {
      return THEMES.get(appState.settings.theme).isDark ? "dark" : "light";
    }
    const cachedBg = homebgCache.get(appState.settings.ak_homebg_id);
    if (cachedBg && cachedBg.manifest && (cachedBg.manifest.suggested_glass === "light" || cachedBg.manifest.suggested_glass === "dark")) {
      return cachedBg.manifest.suggested_glass;
    }
    if (appState.activeHomebgSuggestedGlass === "light" || appState.activeHomebgSuggestedGlass === "dark") {
      return appState.activeHomebgSuggestedGlass;
    }
    const sceneItem = appState.catalog.home_bgs.find((b) => b.id === appState.settings.ak_homebg_id);
    return inferSceneTone(sceneItem, cachedBg ? cachedBg.manifest : null);
  }

  function renderAll() {
    renderVisualStage();
    renderBgmTrackOptions();
    renderControlsFromSettings();
    renderEnvAndStatus();
    renderCompanionButtons();
    renderSlots();
    renderMediaGalleries();
    renderTaskProgress();
    renderCatalogCounts();
    renderCatalogOnboardingState();
    renderOperatorCatalog();
    renderSceneCatalog();
    renderCacheSizeBadge();
    renderSentinelCard();
    renderFavoriteUi();
    renderBgmControls();
  }

  function renderVisualStage() {
    const s = appState.settings;
    const theme = THEMES.get(s.theme);
    const terraActive = isOfficialTerraActive();
    const effectiveGlass = resolveEffectiveGlass();

    dom.viewport.setAttribute("data-theme", theme.id);
    dom.viewport.setAttribute("data-glass", effectiveGlass);
    dom.viewport.setAttribute("data-visual", terraActive ? "terra" : "builtin");
    dom.viewport.classList.toggle("hide-hero", Boolean(s.hide_hero));

    // Zero-config unlock prompt banner when no local Arknights client is configured
    const hasFullClient = Boolean(appState.catalog.available || appState.ak_client_assets_ready);
    const showUnlockBanner = !hasFullClient && !previewHints.spineBase && !unlockBannerDismissed;
    dom.clientUnlockBanner.classList.toggle("is-hidden", !showUnlockBanner);

    // Backdrop gradient instant fallback
    dom.backdropGradient.style.background = terraActive
      ? THEMES.terraGradients[effectiveGlass] || THEMES.terraGradients.light
      : theme.stageGradient;

    // Backdrop media priority: custom_bg_url -> official Terra homebg -> built-in theme bg
    let bgSrc = "";
    let isVid = false;
    const safeCustomBg = sanitizeLocalMediaUrl(s.custom_bg_url);
    if (safeCustomBg) {
      bgSrc = safeCustomBg;
      isVid = s.custom_bg_kind === "video" || isVideoPath(bgSrc);
    } else if (terraActive) {
      const cachedBg = homebgCache.get(s.ak_homebg_id);
      if (cachedBg && cachedBg.url) {
        bgSrc = sanitizeLocalMediaUrl(cachedBg.url) || theme.bgPath;
      } else if (previewHints.homebgUrl) {
        bgSrc = sanitizeLocalMediaUrl(previewHints.homebgUrl) || theme.bgPath;
      } else {
        bgSrc = theme.bgPath;
      }
    } else {
      bgSrc = theme.bgPath;
    }

    const bgFilter = `blur(${s.bg_blur}px) brightness(${s.bg_brightness}%)`;
    dom.backdropImg.style.filter = bgFilter;
    dom.backdropVideo.style.filter = bgFilter;
    loadBackdropMedia(bgSrc, isVid);

    // Foreground Hero priority: Official Spine -> Official Static -> Custom Hero -> Built-in Theme Hero
    dom.fallbackThemeEn.textContent = terraActive ? "RHODES ISLAND" : theme.enName;
    applyHeroTransform();

    const wantSpine =
      !s.hide_hero &&
      s.visual_mode === "ak_spine" &&
      hasOfficialVisualAccess() &&
      spineStage &&
      spineStage.isRuntimeReady();

    if (wantSpine) {
      if (dyncharCache.has(s.ak_dynchar_id)) {
        mountCachedSpine(s.ak_dynchar_id);
      } else {
        // Keep clean fallback aura or previous frame while extracting
        if (spineStage && !spineStage.hasActiveModel()) {
          dom.viewport.classList.remove("is-spine-active");
          dom.heroImg.classList.add("is-hidden");
          dom.heroFallbackAura.classList.remove("is-hidden");
        }
      }
    } else {
      // Cancel any in-flight Spine load so leaving Spine mode cannot be undone late
      spineLoadGen += 1;
      appState.pendingSpineBaseKey = "";
      if (spineStage) {
        spineStage.cancelPendingLoad();
        spineStage.setVisible(false);
      }
      dom.viewport.classList.remove("is-spine-active");

      if (!s.hide_hero) {
        let heroSrc = theme.heroPath;
        if (s.visual_mode === "ak_static" && hasOfficialVisualAccess()) {
          const ca = charartCache.get(s.ak_charart_id);
          if (ca && ca.manifest && Array.isArray(ca.manifest.variants) && ca.manifest.variants.length > 0) {
            const v =
              ca.manifest.variants.find((item) => item.key === s.ak_charart_variant) ||
              ca.manifest.variants.find((item) => item.key === ca.manifest.default_variant) ||
              ca.manifest.variants[0];
            if (v && v.file) {
              heroSrc = joinCacheUrl(ca.base_url, v.file);
            }
          }
        } else if (s.custom_hero_url) {
          heroSrc = sanitizeLocalMediaUrl(s.custom_hero_url) || theme.heroPath;
        }
        loadHeroImage(heroSrc);
      }
    }

    // Theme switcher dots & Studio theme cards
    const dotBtns = dom.themeDotsPill.querySelectorAll(".theme-dot-btn");
    dotBtns.forEach((btn) => {
      btn.classList.toggle(
        "is-active",
        !terraActive && btn.dataset.themeId === theme.id
      );
    });
    const themeCards = dom.themeCardsGrid.querySelectorAll(".theme-card");
    themeCards.forEach((card) => {
      card.classList.toggle(
        "is-active",
        s.visual_mode === "builtin" && card.dataset.themeId === theme.id
      );
    });

    // Particle preset & toggle
    if (particleEngine) {
      const preset = terraActive
        ? effectiveGlass === "dark"
          ? "terra_night"
          : "terra_luminous"
        : theme.particlePreset;
      particleEngine.setPreset(preset);
      particleEngine.setEnabled(s.particles_enabled);
    }

    renderNameplate();
  }

  function renderNameplate() {
    const s = appState.settings;
    const terraActive = isOfficialTerraActive();
    const theme = THEMES.get(s.theme);

    dom.themeDotsPill.classList.toggle("is-hidden", terraActive);
    dom.btnVoiceLang.classList.toggle("is-hidden", !terraActive);
    dom.btnVoiceMute.classList.toggle("is-hidden", !terraActive);

    if (terraActive && s.visual_mode === "ak_spine") {
      const op = appState.catalog.dynchars.find((d) => d.id === s.ak_dynchar_id);
      const cached = dyncharCache.get(s.ak_dynchar_id);
      const mf = cached && cached.manifest ? cached.manifest : null;
      dom.opModeBadge.textContent = "✦ Spine";
      dom.opModeBadge.className = "op-mode-badge is-spine";
      dom.opName.textContent =
        (op && op.name) ||
        (mf && mf.name) ||
        (s.ak_dynchar_id === DEFAULT_DYNCHAR_ID ? "阿米娅(医疗)" : s.ak_dynchar_id);
      dom.opSkinBadge.textContent =
        (op && (op.skin_name || op.appellation)) ||
        (mf && (mf.skin_name || mf.appellation)) ||
        (s.ak_dynchar_id === DEFAULT_DYNCHAR_ID ? "寰宇独奏" : "动态立绘");
    } else if (terraActive && s.visual_mode === "ak_static") {
      const op = appState.catalog.chararts.find((c) => c.id === s.ak_charart_id);
      dom.opModeBadge.textContent = "静态";
      dom.opModeBadge.className = "op-mode-badge is-static";
      dom.opName.textContent = (op && op.name) || s.ak_charart_id;
      dom.opSkinBadge.textContent = (op && op.appellation) || "高清立绘";
    } else if (s.visual_mode === "custom" && s.custom_hero_url) {
      dom.opModeBadge.textContent = "自定义";
      dom.opModeBadge.className = "op-mode-badge";
      dom.opName.textContent = "自定义看板娘";
      dom.opSkinBadge.textContent = baseName(s.custom_hero_url);
    } else {
      dom.opModeBadge.textContent = "原创";
      dom.opModeBadge.className = "op-mode-badge is-builtin";
      dom.opName.textContent = theme.name;
      dom.opSkinBadge.textContent = theme.enName;
    }

    if (terraActive) {
      const bundle = getActiveVoiceBundle();
      if (bundle && bundle.manifest && Array.isArray(bundle.manifest.clips) && bundle.manifest.clips.length > 0) {
        syncNameplateSubtitleFromVoice();
      } else {
        const quotes = THEMES.terraDefaultQuotes || [];
        dom.quoteThemeTag.textContent = "罗德岛舰桥";
        dom.quoteText.textContent = quotes[quoteIndex % Math.max(1, quotes.length)] || "";
      }
    } else {
      dom.quoteThemeTag.textContent = theme.name;
      const quotes = theme.quotes || [];
      if (quotes.length > 0) {
        dom.quoteText.textContent = quotes[quoteIndex % quotes.length];
      }
    }

    updateVoiceUiState();
    renderFavoriteUi();
  }

  function loadBackdropMedia(rawSrc, isVideo) {
    const src = sanitizeLocalMediaUrl(rawSrc);
    if (isVideo) {
      dom.backdropImg.classList.add("is-hidden");
      dom.backdropImg.dataset.requestedSrc = "";
      if (!src) {
        try {
          dom.backdropVideo.pause();
        } catch (_) {
          // ignore
        }
        dom.backdropVideo.dataset.requestedSrc = "";
        dom.backdropVideo.classList.add("is-hidden");
        dom.viewport.classList.remove("has-bg-art");
        return;
      }
      if (dom.backdropVideo.dataset.requestedSrc !== src) {
        const token = ++bgLoadToken;
        dom.backdropVideo.dataset.requestedSrc = src;
        dom.backdropVideo.classList.remove("is-hidden");
        dom.backdropVideo.src = src;
        dom.backdropVideo.onloadeddata = () => {
          if (token !== bgLoadToken) return;
          dom.viewport.classList.add("has-bg-art");
          dom.backdropVideo.classList.add("is-loaded");
          dom.backdropVideo.play().catch(() => {});
        };
        dom.backdropVideo.onerror = () => {
          if (token !== bgLoadToken) return;
          dom.backdropVideo.dataset.requestedSrc = "";
          dom.viewport.classList.remove("has-bg-art");
          dom.backdropVideo.classList.add("is-hidden");
        };
      } else {
        dom.backdropVideo.classList.remove("is-hidden");
        dom.backdropVideo.play().catch(() => {});
      }
      return;
    }

    try {
      dom.backdropVideo.pause();
    } catch (_) {
      // ignore
    }
    dom.backdropVideo.dataset.requestedSrc = "";
    dom.backdropVideo.classList.add("is-hidden");

    if (!src) {
      dom.backdropImg.classList.add("is-hidden");
      dom.viewport.classList.remove("has-bg-art");
      return;
    }

    if (dom.backdropImg.dataset.requestedSrc === src) {
      if (dom.backdropImg.complete && dom.backdropImg.naturalWidth > 0) {
        dom.backdropImg.classList.remove("is-hidden");
        dom.backdropImg.classList.add("is-loaded");
        dom.viewport.classList.add("has-bg-art");
      }
      return;
    }

    const token = ++bgLoadToken;
    dom.backdropImg.dataset.requestedSrc = src;
    dom.backdropImg.classList.remove("is-hidden");
    dom.backdropImg.onload = () => {
      if (token !== bgLoadToken) return;
      dom.backdropImg.classList.add("is-loaded");
      dom.viewport.classList.add("has-bg-art");
    };
    dom.backdropImg.onerror = () => {
      if (token !== bgLoadToken) return;
      dom.backdropImg.dataset.requestedSrc = "";
      dom.backdropImg.classList.remove("is-loaded");
      dom.backdropImg.classList.add("is-hidden");
      dom.viewport.classList.remove("has-bg-art");
    };
    dom.backdropImg.src = src;
    if (dom.backdropImg.complete && dom.backdropImg.naturalWidth > 0) {
      dom.backdropImg.classList.add("is-loaded");
      dom.viewport.classList.add("has-bg-art");
    }
  }

  function loadHeroImage(rawSrc) {
    const src = sanitizeLocalMediaUrl(rawSrc);
    if (!src) {
      dom.heroImg.classList.add("is-hidden");
      dom.heroFallbackAura.classList.remove("is-hidden");
      return;
    }
    if (dom.heroImg.dataset.requestedSrc === src) {
      if (dom.heroImg.complete && dom.heroImg.naturalWidth > 0) {
        dom.heroImg.classList.remove("is-hidden");
        dom.heroImg.classList.add("is-loaded");
        dom.heroFallbackAura.classList.add("is-hidden");
      }
      return;
    }

    const token = ++heroLoadToken;
    dom.heroImg.dataset.requestedSrc = src;
    dom.heroImg.classList.remove("is-hidden");
    dom.heroImg.onload = () => {
      if (token !== heroLoadToken) return;
      dom.heroImg.classList.add("is-loaded");
      dom.heroFallbackAura.classList.add("is-hidden");
    };
    dom.heroImg.onerror = () => {
      if (token !== heroLoadToken) return;
      dom.heroImg.dataset.requestedSrc = "";
      dom.heroImg.classList.remove("is-loaded");
      dom.heroImg.classList.add("is-hidden");
      dom.heroFallbackAura.classList.remove("is-hidden");
    };
    dom.heroImg.src = src;
    if (dom.heroImg.complete && dom.heroImg.naturalWidth > 0) {
      dom.heroImg.classList.add("is-loaded");
      dom.heroFallbackAura.classList.add("is-hidden");
    }
  }

  function applyHeroTransform() {
    const ht = appState.settings.hero_transform;
    const flip = ht.flip_x ? -1 : 1;
    dom.heroUserBox.style.transform = `translate3d(${ht.x}px, ${ht.y}px, 0) scale(${ht.scale * flip}, ${ht.scale})`;
    if (spineStage) {
      spineStage.setTransform(ht);
      spineStage.setPopoutEnabled(appState.settings.popout_enabled);
      spineStage.setSpeed(appState.settings.spine_anim_speed);
    }
  }

  /* ==========================================================================
   * Render Controls, Studio 3-Tab Catalogs, Env Pills, Save Slots & Galleries
   * ========================================================================== */
  function renderControlsFromSettings() {
    const s = appState.settings;
    const isStandalone = s.mode === "Standalone";

    dom.btnModeNative.classList.toggle("is-active", !isStandalone);
    dom.btnModeNative.setAttribute("aria-selected", String(!isStandalone));
    dom.btnModeStandalone.classList.toggle("is-active", isStandalone);
    dom.btnModeStandalone.setAttribute("aria-selected", String(isStandalone));

    dom.btnMiniModeNative.classList.toggle("is-active", !isStandalone);
    dom.btnMiniModeNative.setAttribute("aria-selected", String(!isStandalone));
    dom.btnMiniModeStandalone.classList.toggle("is-active", isStandalone);
    dom.btnMiniModeStandalone.setAttribute("aria-selected", String(isStandalone));

    const meta = isStandalone ? MODE_META.Standalone : MODE_META.Native;
    dom.modeDesc.textContent = meta.desc;
    if (!appState.active_task) {
      dom.ctaSubLabel.textContent = meta.ctaSub;
    }

    // Glass tone segmented buttons
    const toneBtns = dom.glassToneSegmented.querySelectorAll(".glass-tone-btn");
    toneBtns.forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.glassTone === s.glass_tone);
    });

    // Studio sliders & toggles
    syncHeroTransformSliders();
    dom.rangeSpineSpeed.value = String(Math.round(s.spine_anim_speed * 100));
    dom.valSpineSpeed.textContent = `${s.spine_anim_speed.toFixed(2)}x`;
    dom.rangeVoiceVol.value = String(Math.round(s.voice_volume * 100));
    dom.valVoiceVol.textContent = `${Math.round(s.voice_volume * 100)}%`;
    dom.rangeBgBlur.value = String(s.bg_blur);
    dom.valBgBlur.textContent = `${s.bg_blur}px`;
    dom.rangeBgBright.value = String(s.bg_brightness);
    dom.valBgBright.textContent = `${s.bg_brightness}%`;

    dom.chkFlipX.checked = s.hero_transform.flip_x;
    dom.chkParallax.checked = s.parallax_enabled;
    dom.chkParticles.checked = s.particles_enabled;
    dom.chkHideHero.checked = s.hide_hero;

    // Studio favorites & carousel settings
    if (dom.chkRandomFavStart) {
      dom.chkRandomFavStart.checked = Boolean(s.random_fav_on_start);
    }
    if (dom.selCarouselInterval) {
      const secVal = String(Number(s.carousel_interval_sec) || 0);
      const hasOpt = Array.from(dom.selCarouselInterval.options).some(
        (o) => o.value === secVal
      );
      if (!hasOpt && Number(secVal) > 0) {
        const customOpt = document.createElement("option");
        customOpt.value = secVal;
        customOpt.textContent = `每 ${secVal} 秒`;
        dom.selCarouselInterval.appendChild(customOpt);
      }
      dom.selCarouselInterval.value = secVal;
    }

    // Tray & Game Auto-Link switches (Settings modal + right Control Drawer)
    if (dom.chkCloseToTray) dom.chkCloseToTray.checked = Boolean(s.close_to_tray);
    if (dom.chkDockCloseTray) dom.chkDockCloseTray.checked = Boolean(s.close_to_tray);
    if (dom.chkAutoCompanionGame) {
      dom.chkAutoCompanionGame.checked = Boolean(s.auto_companion_on_game);
    }
    if (dom.chkDockAutoCompanion) {
      dom.chkDockAutoCompanion.checked = Boolean(s.auto_companion_on_game);
    }

    // Settings switches
    dom.chkSidebarDefaultOpen.checked = Boolean(s.sidebar_default_open);
    dom.chkDisableImgui.checked = s.disable_imgui;
    dom.chkNoTrainer.checked = s.no_battle_trainer;
    dom.chkAutoHud.checked = s.auto_open_hud;
    dom.chkAutoRail.checked = s.auto_open_rail;
    dom.chkAutoWebgm.checked = s.auto_open_web_gm;
    dom.chkKeepServer.checked = s.keep_server;

    updateVoiceUiState();
    renderFavoriteUi();
    renderBgmControls();
  }

  function renderCacheSizeBadge() {
    dom.cacheSizeBadge.textContent = formatBytes(appState.ak_cache_bytes);
  }

  function renderCatalogCounts() {
    const dynCount = appState.catalog.dynchars.length;
    const artCount = appState.catalog.chararts.length;
    const bgCount = appState.catalog.home_bgs.length;
    dom.tabCountOperators.textContent = String(dynCount || artCount || 0);
    dom.tabCountScenes.textContent = String(bgCount || 0);
    dom.countSpineBadge.textContent = String(dynCount);
    dom.countCharartBadge.textContent = String(artCount);
  }

  function renderCatalogOnboardingState() {
    const hasClient = hasOfficialVisualAccess();
    dom.studioClientOnboard.classList.toggle("is-hidden", hasClient);
    dom.opCatalogControls.classList.toggle("is-hidden", !hasClient);
    dom.scenesClientOnboard.classList.toggle("is-hidden", hasClient);
    dom.sceneCatalogControls.classList.toggle("is-hidden", !hasClient);
  }

  function setStudioTab(tabName) {
    activeStudioTab =
      tabName === "scenes" || tabName === "custom" ? tabName : "operators";
    dom.tabBtnOperators.classList.toggle("is-active", activeStudioTab === "operators");
    dom.tabBtnOperators.setAttribute("aria-selected", String(activeStudioTab === "operators"));
    dom.tabBtnScenes.classList.toggle("is-active", activeStudioTab === "scenes");
    dom.tabBtnScenes.setAttribute("aria-selected", String(activeStudioTab === "scenes"));
    dom.tabBtnCustom.classList.toggle("is-active", activeStudioTab === "custom");
    dom.tabBtnCustom.setAttribute("aria-selected", String(activeStudioTab === "custom"));

    dom.studioPaneOperators.classList.toggle("is-hidden", activeStudioTab !== "operators");
    dom.studioPaneScenes.classList.toggle("is-hidden", activeStudioTab !== "scenes");
    dom.studioPaneCustom.classList.toggle("is-hidden", activeStudioTab !== "custom");
  }

  function setOpSubtab(sub) {
    activeOpSubtab = sub === "charart" ? "charart" : "spine";
    opRenderLimit = 60;
    dom.btnSubtabSpine.classList.toggle("is-active", activeOpSubtab === "spine");
    dom.btnSubtabSpine.setAttribute("aria-selected", String(activeOpSubtab === "spine"));
    dom.btnSubtabCharart.classList.toggle("is-active", activeOpSubtab === "charart");
    dom.btnSubtabCharart.setAttribute("aria-selected", String(activeOpSubtab === "charart"));
    renderCharartVariantBar();
    renderOperatorCatalog();
  }

  function renderCharartVariantBar() {
    const s = appState.settings;
    if (activeOpSubtab !== "charart" || s.visual_mode !== "ak_static") {
      dom.charartVariantBar.classList.add("is-hidden");
      return;
    }
    const cached = charartCache.get(s.ak_charart_id);
    const variants =
      cached && cached.manifest && Array.isArray(cached.manifest.variants)
        ? cached.manifest.variants
        : [];
    if (variants.length <= 1) {
      dom.charartVariantBar.classList.add("is-hidden");
      return;
    }

    dom.charartVariantBar.classList.remove("is-hidden");
    const op = appState.catalog.chararts.find((c) => c.id === s.ak_charart_id);
    dom.charartVariantTitle.textContent = `${(op && op.name) || s.ak_charart_id} · 立绘形态 (${variants.length})`;
    dom.charartVariantsList.innerHTML = "";
    const activeKey = s.ak_charart_variant || cached.manifest.default_variant || variants[0].key;

    variants.forEach((v) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `variant-chip-btn${v.key === activeKey ? " is-active" : ""}`;
      btn.textContent = v.label || v.key;
      btn.addEventListener("click", () => {
        appState.settings.ak_charart_variant = v.key;
        persistSettings(true);
        renderCharartVariantBar();
        renderVisualStage();
      });
      dom.charartVariantsList.appendChild(btn);
    });
  }

  function renderOperatorCatalog() {
    const grid = dom.operatorCatalogGrid;
    grid.innerHTML = "";

    const q = opSearchQuery.trim().toLowerCase();
    const isSpineTab = activeOpSubtab === "spine";
    const sourceList = isSpineTab ? appState.catalog.dynchars : appState.catalog.chararts;

    renderFavoriteUi();

    if (appState.catalog.loading) {
      dom.opSearchMeta.textContent = "正在扫描本地客户端干员资源...";
      dom.btnOpLoadMore.classList.add("is-hidden");
      return;
    }

    const filtered = sourceList.filter((item) => {
      if (opFavFilterOnly && !isCatalogItemFavorited(item, isSpineTab)) {
        return false;
      }
      if (!q) return true;
      const hay = `${item.name || ""} ${item.appellation || ""} ${item.skin_name || ""} ${item.label || ""} ${item.id || ""} ${item.char_id || ""}`.toLowerCase();
      return hay.includes(q);
    });

    // Pin default 医疗升变阿米娅 first in Spine tab
    if (isSpineTab) {
      filtered.sort((a, b) => {
        const aDef = a.is_default || a.id === DEFAULT_DYNCHAR_ID ? 1 : 0;
        const bDef = b.is_default || b.id === DEFAULT_DYNCHAR_ID ? 1 : 0;
        if (aDef !== bDef) return bDef - aDef;
        return 0;
      });
    }

    dom.opSearchMeta.textContent =
      q || opFavFilterOnly
        ? `${opFavFilterOnly ? "★ 收藏筛选 · " : ""}匹配 ${filtered.length} / ${sourceList.length} 项`
        : isSpineTab
          ? `共 ${sourceList.length} 套官方动态 Spine 立绘 · 点击即刻预览`
          : `共 ${sourceList.length} 位全干员静态高清立绘 · 支持形态切换`;

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "gallery-empty";
      empty.textContent = opFavFilterOnly
        ? q
          ? `收藏夹中未找到包含「${opSearchQuery}」的干员`
          : "当前分类暂无收藏看板，点击卡片右上角 ★ 或左下角 ★ 即可加入收藏"
        : q
          ? `未找到包含「${opSearchQuery}」的干员`
          : "暂无可用干员资源";
      grid.appendChild(empty);
      dom.btnOpLoadMore.classList.add("is-hidden");
      return;
    }

    const visibleSlice = filtered.slice(0, opRenderLimit);
    const frag = document.createDocumentFragment();

    visibleSlice.forEach((item) => {
      const isCurrent = isSpineTab
        ? appState.settings.visual_mode === "ak_spine" && appState.settings.ak_dynchar_id === item.id
        : appState.settings.visual_mode === "ak_static" && appState.settings.ak_charart_id === item.id;
      const isDefault = isSpineTab && (item.is_default || item.id === DEFAULT_DYNCHAR_ID);
      const isLoading = isSpineTab
        ? appState.loadingDyncharId === item.id
        : appState.loadingCharartId === item.id;
      const isFav = isCatalogItemFavorited(item, isSpineTab);

      const card = document.createElement("div");
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      card.className = `op-card${isCurrent ? " is-active" : ""}${isDefault ? " is-default-pin" : ""}`;

      const top = document.createElement("div");
      top.className = "op-card-top";

      const nameEl = document.createElement("span");
      nameEl.className = "op-card-name";
      nameEl.textContent = item.name || item.id;
      top.appendChild(nameEl);

      const topRight = document.createElement("div");
      topRight.className = "op-card-top-right";

      if (isLoading) {
        const sp = document.createElement("span");
        sp.className = "card-inline-spinner";
        topRight.appendChild(sp);
      } else if (isCurrent) {
        const b = document.createElement("span");
        b.className = "op-card-badge is-current";
        b.textContent = "当前";
        topRight.appendChild(b);
      } else if (isDefault) {
        const b = document.createElement("span");
        b.className = "op-card-badge is-default";
        b.textContent = "默认";
        topRight.appendChild(b);
      }

      const favBtn = document.createElement("button");
      favBtn.type = "button";
      favBtn.className = `op-card-fav-btn${isFav ? " is-favorited" : ""}`;
      favBtn.setAttribute("aria-pressed", String(isFav));
      favBtn.title = isFav ? "取消收藏此看板" : "收藏此看板";
      favBtn.textContent = "★";
      favBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        toggleCatalogItemFavorite(item, isSpineTab);
      });
      favBtn.addEventListener("keydown", (e) => {
        e.stopPropagation();
      });
      topRight.appendChild(favBtn);
      top.appendChild(topRight);

      const skinEl = document.createElement("div");
      skinEl.className = "op-card-skin";
      skinEl.textContent = isSpineTab
        ? item.skin_name || item.appellation || "动态立绘"
        : item.appellation || "静态高清立绘";

      const idEl = document.createElement("div");
      idEl.className = "op-card-id";
      idEl.textContent = item.id;

      card.append(top, skinEl, idEl);
      const activateCard = () => {
        if (isSpineTab) {
          selectOfficialDynchar(item.id);
        } else {
          selectOfficialCharart(item.id);
        }
      };
      card.addEventListener("click", activateCard);
      card.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          activateCard();
        }
      });

      frag.appendChild(card);
    });

    grid.appendChild(frag);
    const hasMore = filtered.length > visibleSlice.length;
    dom.btnOpLoadMore.classList.toggle("is-hidden", !hasMore);
    if (hasMore) {
      dom.btnOpLoadMore.textContent = `显示更多 (${visibleSlice.length} / ${filtered.length})`;
    }
  }

  function renderSceneCatalog() {
    const grid = dom.sceneCatalogGrid;
    grid.innerHTML = "";

    const q = sceneSearchQuery.trim().toLowerCase();
    const list = appState.catalog.home_bgs || [];

    if (appState.catalog.loading) {
      dom.sceneSearchMeta.textContent = "正在扫描官方泰拉场景...";
      return;
    }

    const filtered = list.filter((item) => {
      if (!q) return true;
      const hay = `${item.name || ""} ${item.desc || ""} ${item.id || ""}`.toLowerCase();
      return hay.includes(q);
    });

    filtered.sort((a, b) => {
      const aDef = a.is_default || a.id === DEFAULT_HOMEBG_ID ? 1 : 0;
      const bDef = b.is_default || b.id === DEFAULT_HOMEBG_ID ? 1 : 0;
      if (aDef !== bDef) return bDef - aDef;
      return 0;
    });

    dom.sceneSearchMeta.textContent = q
      ? `匹配 ${filtered.length} / ${list.length} 套官方场景`
      : `共 ${list.length} 套泰拉官方大厅场景 · 一键自动适配玻璃质感`;

    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "gallery-empty";
      empty.textContent = q ? `未找到包含「${sceneSearchQuery}」的场景` : "暂无可用官方场景";
      grid.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    filtered.forEach((item) => {
      const isCurrent =
        !appState.settings.custom_bg_url &&
        appState.settings.visual_mode !== "builtin" &&
        appState.settings.ak_homebg_id === item.id;
      const isLoading = appState.loadingHomebgId === item.id;
      const cached = homebgCache.get(item.id);
      const tone = inferSceneTone(item, cached ? cached.manifest : null);

      const card = document.createElement("button");
      card.type = "button";
      card.className = `scene-card${isCurrent ? " is-active" : ""}`;

      const info = document.createElement("div");
      info.className = "scene-card-info";

      const nameEl = document.createElement("div");
      nameEl.className = "scene-card-name";
      nameEl.textContent = item.name || item.id;

      const idEl = document.createElement("div");
      idEl.className = "scene-card-id";
      idEl.textContent = item.desc ? `${item.id} · ${item.desc}` : item.id;

      info.append(nameEl, idEl);

      const badges = document.createElement("div");
      badges.className = "scene-card-badges";

      if (isLoading) {
        const sp = document.createElement("span");
        sp.className = "card-inline-spinner";
        badges.appendChild(sp);
      } else if (isCurrent) {
        const cur = document.createElement("span");
        cur.className = "op-card-badge is-current";
        cur.textContent = "当前";
        badges.appendChild(cur);
      }

      const toneBadge = document.createElement("span");
      toneBadge.className = `scene-tone-badge ${tone === "dark" ? "is-dark" : "is-light"}`;
      toneBadge.textContent = tone === "dark" ? "暮夜" : "明昼";
      badges.appendChild(toneBadge);

      card.append(info, badges);
      card.addEventListener("click", () => selectOfficialHomebg(item.id));
      frag.appendChild(card);
    });

    grid.appendChild(frag);
  }

  function selectOfficialDynchar(id) {
    if (!id) return;
    stopVoicePlayback();
    voicePlayer.activeClip = null;
    voicePlayer.cursor = 0;

    // Allow manual retry when the user explicitly selects an operator
    const cachedDyn = dyncharCache.get(id);
    if (cachedDyn) {
      const k = getSpineLoadKey(cachedDyn);
      if (k) failedSpineLoadKeys.delete(k);
    }

    appState.settings.visual_mode = "ak_spine";
    appState.settings.ak_dynchar_id = id;
    appState.settings.custom_hero_url = "";
    appState.settings.hide_hero = false;
    persistSettings(true);
    renderControlsFromSettings();
    renderOperatorCatalog();
    renderVisualStage();

    if (dyncharCache.has(id)) {
      mountCachedSpine(id);
      const cid = getActiveOperatorCharId();
      if (cid) ensureVoiceLoaded(cid, appState.settings.voice_lang, false);
    } else {
      requestExtractDynchar(id, false);
    }

    if (!appState.settings.custom_bg_url && appState.settings.ak_homebg_id && !homebgCache.has(appState.settings.ak_homebg_id)) {
      requestExtractHomebg(appState.settings.ak_homebg_id, false);
    }
  }

  function selectOfficialCharart(id) {
    if (!id) return;
    stopVoicePlayback();
    voicePlayer.activeClip = null;
    voicePlayer.cursor = 0;

    appState.settings.visual_mode = "ak_static";
    appState.settings.ak_charart_id = id;
    appState.settings.ak_charart_variant = "";
    appState.settings.custom_hero_url = "";
    appState.settings.hide_hero = false;
    persistSettings(true);
    renderControlsFromSettings();
    renderOperatorCatalog();
    renderVisualStage();

    if (charartCache.has(id)) {
      renderCharartVariantBar();
      renderVisualStage();
    } else {
      requestExtractCharart(id, false);
    }
    ensureVoiceLoaded(id, appState.settings.voice_lang, false);
  }

  function selectOfficialHomebg(id) {
    if (!id) return;
    appState.settings.ak_homebg_id = id;
    appState.settings.custom_bg_url = "";
    appState.settings.custom_bg_kind = "";
    if (appState.settings.visual_mode === "builtin") {
      appState.settings.visual_mode = hasOfficialVisualAccess() ? "ak_spine" : "custom";
    }
    persistSettings(true);
    renderSceneCatalog();
    renderVisualStage();
    ensureOfficialVisualsLoaded();
  }

  function renderEnvAndStatus() {
    const clientShort = shortClientLabel(
      appState.client_type,
      appState.exe_path,
      appState.exe_exists
    );
    const clientMini = clientShort.replace("客户端", "");
    dom.envClientVal.textContent = clientMini;
    setDotClass(dom.dotClient, appState.exe_exists ? "is-ok" : "is-warn");

    const dllBuilt = appState.dll_boot_ok && appState.dll_mod_ok;
    const dllReady = dllBuilt && appState.dll_patched_in_game;
    dom.envDllVal.textContent = dllReady ? "已就绪" : dllBuilt ? "需同步" : "待编译";
    setDotClass(dom.dotDll, dllReady ? "is-ok" : "is-warn");

    const srvOnline = appState.server_running || appState.admin_running;
    dom.envServerVal.textContent = srvOnline ? ":8443/44" : "待机";
    setDotClass(dom.dotServer, srvOnline ? "is-ok" : "is-idle");

    dom.envBridgeVal.textContent = appState.bridge_running ? "已连接" : "待机";
    setDotClass(dom.dotBridge, appState.bridge_running ? "is-ok" : "is-idle");

    dom.settingsExePath.textContent = appState.exe_path || "尚未选择 Arknights.exe";
    dom.settingsExePath.title = appState.exe_path || "";
    dom.settingsClientBadge.textContent = clientShort;

    syncDockLiveDot();

    if (!appState.active_task) {
      if (!appState.exe_exists) {
        setDotClass(dom.statusDot, "is-warn");
        setDotClass(dom.topbarStatusDot, "is-warn");
        dom.statusLabel.textContent = "待配置 · 选择 Arknights.exe";
      } else if (appState.game_running) {
        setDotClass(dom.statusDot, "is-ok");
        setDotClass(dom.topbarStatusDot, "is-ok");
        dom.statusLabel.textContent = `运行中 · ${clientMini}`;
      } else if (!dllReady) {
        setDotClass(dom.statusDot, "is-warn");
        setDotClass(dom.topbarStatusDot, "is-warn");
        dom.statusLabel.textContent = `就绪 · ${clientMini} · 需同步 DLL`;
      } else {
        setDotClass(dom.statusDot, "is-ok");
        setDotClass(dom.topbarStatusDot, "is-ok");
        dom.statusLabel.textContent = `就绪 · ${clientMini}${srvOnline ? " · 服务在线" : ""}`;
      }
    }
  }

  function syncDockLiveDot() {
    if (!dom.dockLiveDot) return;
    const isBusy = Boolean(appState.active_task);
    const isLive = Boolean(
      appState.server_running || appState.admin_running || appState.game_running
    );
    dom.dockLiveDot.classList.toggle("is-busy", isBusy);
    dom.dockLiveDot.classList.toggle("is-live", !isBusy && isLive);
  }

  function renderCompanionButtons() {
    dom.btnQuickHud.classList.toggle("is-active", Boolean(appState.companion.hud_visible));
    dom.btnQuickRail.classList.toggle("is-active", Boolean(appState.companion.rail_visible));
  }

  function renderTaskProgress() {
    const t = appState.active_task;
    syncDockLiveDot();
    if (t) {
      const pct = clampNum(t.percent, 0, 100, 0);
      setDotClass(dom.statusDot, "is-busy");
      setDotClass(dom.topbarStatusDot, "is-busy");
      dom.statusLabel.textContent = t.label || `正在执行 ${ACTION_LABELS[t.task] || t.task}...`;
      dom.progressTrackWrap.classList.remove("is-idle");
      dom.progressFill.style.width = `${pct}%`;
      dom.progressPct.textContent = `${Math.round(pct)}%`;

      dom.btnLaunch.disabled = true;
      dom.btnLaunch.classList.add("is-busy");
      dom.ctaMainLabel.textContent =
        t.task === "launch" ? "启动中..." : `${ACTION_LABELS[t.task] || "执行中"}...`;
      dom.ctaSubLabel.textContent = t.label || "后台无黑窗执行中";
      dom.ctaBadge.textContent = `${Math.round(pct)}%`;
    } else {
      dom.progressTrackWrap.classList.add("is-idle");
      dom.progressFill.style.width = "0%";
      dom.progressPct.textContent = "0%";

      dom.btnLaunch.disabled = false;
      dom.btnLaunch.classList.remove("is-busy");
      dom.ctaMainLabel.textContent = appState.game_running ? "重新唤起" : "启动游戏";
      const meta = MODE_META[appState.settings.mode] || MODE_META.Native;
      dom.ctaSubLabel.textContent = meta.ctaSub;
      dom.ctaBadge.textContent = "START";
    }
  }

  function renderSlots() {
    const sel = dom.slotSelect;
    sel.innerHTML = "";
    dom.slotPlayerBadge.textContent = appState.player_id || "默认档案";

    if (!appState.slots || appState.slots.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "暂无已保存的存档槽位";
      sel.appendChild(opt);
      dom.btnActivateSlot.disabled = true;
      return;
    }

    dom.btnActivateSlot.disabled = false;
    let selectedId = appState.active_slot_id;
    appState.slots.forEach((slot) => {
      const opt = document.createElement("option");
      opt.value = slot.slot_id;
      const chars =
        typeof slot.char_count === "number" && slot.char_count > 0
          ? ` · ${slot.char_count}干员`
          : "";
      const activeMark = slot.active || slot.slot_id === appState.active_slot_id ? " ★" : "";
      opt.textContent = `${slot.name || slot.slot_id}${chars}${activeMark}`;
      if (slot.active && !selectedId) {
        selectedId = slot.slot_id;
      }
      sel.appendChild(opt);
    });

    if (selectedId) {
      sel.value = selectedId;
    }
  }

  function buildThemeCards() {
    dom.themeCardsGrid.innerHTML = "";
    THEMES.list.forEach((theme) => {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "theme-card";
      card.dataset.themeId = theme.id;

      const preview = document.createElement("div");
      preview.className = "theme-card-preview";
      preview.style.background = theme.previewGradient;

      const bgImg = document.createElement("img");
      bgImg.className = "theme-card-bg";
      bgImg.alt = "";
      bgImg.onload = () => bgImg.classList.add("is-loaded");
      bgImg.onerror = () => bgImg.remove();
      bgImg.src = theme.bgPath;

      const heroImg = document.createElement("img");
      heroImg.className = "theme-card-hero";
      heroImg.alt = "";
      heroImg.onload = () => heroImg.classList.add("is-loaded");
      heroImg.onerror = () => heroImg.remove();
      heroImg.src = theme.heroPath;

      const badge = document.createElement("span");
      badge.className = "theme-card-badge";
      badge.textContent = theme.badge;

      const check = document.createElement("span");
      check.className = "theme-card-check";
      check.textContent = "✓";

      preview.append(bgImg, heroImg, badge, check);

      const meta = document.createElement("div");
      meta.className = "theme-card-meta";

      const name = document.createElement("div");
      name.className = "theme-card-name";
      name.textContent = theme.name;

      const sub = document.createElement("div");
      sub.className = "theme-card-sub";
      sub.textContent = theme.enName;

      meta.append(name, sub);
      card.append(preview, meta);

      card.addEventListener("click", () => selectTheme(theme.id));
      dom.themeCardsGrid.appendChild(card);
    });
  }

  function renderMediaGalleries() {
    dom.customMediaGrid.innerHTML = "";
    if (!appState.custom_media || appState.custom_media.length === 0) {
      dom.customMediaBlock.classList.add("is-hidden");
    } else {
      dom.customMediaBlock.classList.remove("is-hidden");
      appState.custom_media.forEach((item) => {
        const isVid = item.kind === "video" || isVideoPath(item.url);
        const card = document.createElement("div");
        card.className = "media-thumb-card";
        if (
          appState.settings.custom_bg_url === item.url ||
          appState.settings.custom_hero_url === item.url
        ) {
          card.classList.add("is-selected");
        }

        const prev = document.createElement("div");
        prev.className = "media-thumb-preview";

        if (isVid) {
          const v = document.createElement("video");
          v.src = item.url;
          v.muted = true;
          v.preload = "metadata";
          prev.appendChild(v);
        } else {
          const img = document.createElement("img");
          img.src = item.url;
          img.alt = "";
          prev.appendChild(img);
        }

        const chip = document.createElement("span");
        chip.className = "media-kind-chip";
        chip.textContent = isVid ? "MP4" : "IMG";
        prev.appendChild(chip);

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "media-del-btn";
        delBtn.title = "删除此素材";
        delBtn.textContent = "×";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          sendIpc({ type: "delete_custom_media", filename: item.filename });
        });
        prev.appendChild(delBtn);

        const foot = document.createElement("div");
        foot.className = "media-thumb-foot";

        const nameEl = document.createElement("div");
        nameEl.className = "media-thumb-name";
        nameEl.textContent = item.filename;
        nameEl.title = item.filename;

        const actions = document.createElement("div");
        actions.className = "media-thumb-actions";

        const bgBtn = document.createElement("button");
        bgBtn.type = "button";
        bgBtn.className = "mini-apply-btn";
        bgBtn.textContent = "设壁纸";
        bgBtn.addEventListener("click", () => {
          appState.settings.custom_bg_url = item.url;
          appState.settings.custom_bg_kind = isVid ? "video" : "image";
          persistSettings(true);
          renderVisualStage();
          renderMediaGalleries();
          showToast(`已应用壁纸: ${item.filename}`, "ok");
        });
        actions.appendChild(bgBtn);

        if (!isVid) {
          const heroBtn = document.createElement("button");
          heroBtn.type = "button";
          heroBtn.className = "mini-apply-btn";
          heroBtn.textContent = "设立绘";
          heroBtn.addEventListener("click", () => {
            appState.settings.custom_hero_url = item.url;
            appState.settings.visual_mode = "custom";
            appState.settings.hide_hero = false;
            persistSettings(true);
            renderVisualStage();
            renderControlsFromSettings();
            renderMediaGalleries();
            showToast(`已应用看板立绘: ${item.filename}`, "ok");
          });
          actions.appendChild(heroBtn);
        }

        foot.append(nameEl, actions);
        card.append(prev, foot);
        dom.customMediaGrid.appendChild(card);
      });
    }

    dom.illustGalleryGrid.innerHTML = "";
    if (!appState.illust_gallery || appState.illust_gallery.length === 0) {
      const empty = document.createElement("div");
      empty.className = "gallery-empty";
      empty.textContent = "暂无自定义干员立绘，放入 assets/custom_illusts/ 即可一键设为看板娘";
      dom.illustGalleryGrid.appendChild(empty);
      return;
    }

    appState.illust_gallery.forEach((item) => {
      const card = document.createElement("div");
      card.className = "media-thumb-card";
      if (
        appState.settings.visual_mode === "custom" &&
        appState.settings.custom_hero_url === item.url
      ) {
        card.classList.add("is-selected");
      }

      const prev = document.createElement("div");
      prev.className = "media-thumb-preview is-illust";

      const img = document.createElement("img");
      img.src = item.url;
      img.alt = "";
      img.onerror = () => {
        img.style.opacity = "0.2";
      };
      prev.appendChild(img);

      const foot = document.createElement("div");
      foot.className = "media-thumb-foot";

      const nameEl = document.createElement("div");
      nameEl.className = "media-thumb-name";
      nameEl.textContent = item.char_hint || item.filename;
      nameEl.title = item.filename;

      const actions = document.createElement("div");
      actions.className = "media-thumb-actions";

      const useBtn = document.createElement("button");
      useBtn.type = "button";
      useBtn.className = "mini-apply-btn";
      useBtn.textContent = "设为看板娘";
      useBtn.addEventListener("click", () => {
        appState.settings.custom_hero_url = item.url;
        appState.settings.visual_mode = "custom";
        appState.settings.hide_hero = false;
        persistSettings(true);
        renderVisualStage();
        renderControlsFromSettings();
        renderMediaGalleries();
        showToast(`已切换看板娘: ${item.char_hint || item.filename}`, "ok");
      });

      actions.appendChild(useBtn);
      foot.append(nameEl, actions);
      card.append(prev, foot);
      dom.illustGalleryGrid.appendChild(card);
    });
  }

  /* ==========================================================================
   * Live Log Drawer & Toasts
   * ========================================================================== */
  function appendLog(task, line, level) {
    const lvl = level === "ok" || level === "warn" || level === "error" ? level : "info";
    appState.logs.push({
      time: formatTimeNow(),
      task: String(task || "sys"),
      line: String(line || ""),
      level: lvl
    });
    if (appState.logs.length > 400) {
      appState.logs.shift();
    }
    dom.logCountBadge.textContent = String(appState.logs.length);
    dom.logTaskBadge.textContent = ACTION_LABELS[task] || task || "运行中";
    renderLogList();
  }

  function renderLogList() {
    const list = dom.logList;
    if (appState.logs.length === 0) {
      list.innerHTML =
        '<div class="log-empty">暂无任务日志 — 启动游戏或执行维护工具时将实时流式输出，全程无黑窗弹窗</div>';
      return;
    }

    const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
    const frag = document.createDocumentFragment();
    list.innerHTML = "";

    appState.logs.forEach((entry) => {
      const row = document.createElement("div");
      row.className = `log-line lvl-${entry.level}`;

      const time = document.createElement("span");
      time.className = "log-time";
      time.textContent = entry.time;

      const tag = document.createElement("span");
      tag.className = "log-tag";
      tag.textContent = entry.level.toUpperCase();

      const msg = document.createElement("span");
      msg.className = "log-msg";
      msg.textContent = entry.line;

      row.append(time, tag, msg);
      frag.appendChild(row);
    });

    list.appendChild(frag);
    if (nearBottom) {
      list.scrollTop = list.scrollHeight;
    }
  }

  function setLogDrawerOpen(open) {
    logOpen = Boolean(open);
    dom.logDrawer.classList.toggle("is-hidden", !logOpen);
    dom.btnToggleLog.classList.toggle("is-open", logOpen);
    dom.btnToggleLog.setAttribute("aria-expanded", String(logOpen));
    if (logOpen) {
      renderLogList();
      dom.logList.scrollTop = dom.logList.scrollHeight;
    }
  }

  function setActivePanel(panelName, forceOpen) {
    const next = !forceOpen && panelName === activePanel ? "" : panelName;
    if (next && pureMode) {
      setPureMode(false);
    }
    activePanel = next;
    dom.viewport.classList.toggle("panel-open", Boolean(activePanel));
    dom.viewport.setAttribute("data-panel", activePanel);

    const isDock = activePanel === "dock";
    const isStudio = activePanel === "studio";
    const isSettings = activePanel === "settings";

    dom.commandDeck.classList.toggle("is-open", isDock);
    dom.commandDeck.setAttribute("aria-hidden", String(!isDock));
    dom.studioPanel.classList.toggle("is-open", isStudio);
    dom.studioPanel.setAttribute("aria-hidden", String(!isStudio));
    dom.settingsPanel.classList.toggle("is-open", isSettings);
    dom.settingsPanel.setAttribute("aria-hidden", String(!isSettings));
    dom.panelScrim.classList.toggle("is-hidden", !activePanel);

    dom.btnToggleDock.classList.toggle("is-active", isDock);
    dom.btnToggleDock.setAttribute("aria-expanded", String(isDock));
    dom.btnOpenStudio.classList.toggle("is-active", isStudio);
  }

  function syncPureModeAccessibility() {
    if (!dom.viewport) return;
    const hiddenGroups = dom.viewport.querySelectorAll(
      ".topbar, .stage-bottom-bar, .stage-launch-cluster, .log-drawer, .slide-drawer, .panel-scrim, .drop-choice-bar"
    );
    hiddenGroups.forEach((el) => {
      el.inert = pureMode;
      if (pureMode) {
        el.setAttribute("inert", "");
      } else {
        el.removeAttribute("inert");
      }
    });
    if (dom.btnExitPure) {
      dom.btnExitPure.inert = !pureMode;
      if (pureMode) {
        dom.btnExitPure.removeAttribute("inert");
        dom.btnExitPure.removeAttribute("aria-hidden");
      } else {
        dom.btnExitPure.setAttribute("inert", "");
        dom.btnExitPure.setAttribute("aria-hidden", "true");
      }
    }
  }

  function setPureMode(enabled) {
    const next = Boolean(enabled);
    if (next === pureMode) return;
    pureMode = next;
    if (pureMode) {
      pureModePreviousFocus =
        document.activeElement && document.activeElement !== document.body
          ? document.activeElement
          : null;
      if (activePanel) setActivePanel("");
      if (logOpen) setLogDrawerOpen(false);
    }
    dom.viewport.classList.toggle("pure-mode", pureMode);
    if (dom.btnPureMode) {
      dom.btnPureMode.classList.toggle("is-active", pureMode);
    }
    syncPureModeAccessibility();

    if (pureMode) {
      if (dom.btnExitPure && typeof dom.btnExitPure.focus === "function") {
        dom.btnExitPure.focus({ preventScroll: true });
      }
    } else {
      const target =
        pureModePreviousFocus &&
        document.contains(pureModePreviousFocus) &&
        typeof pureModePreviousFocus.focus === "function"
          ? pureModePreviousFocus
          : dom.btnPureMode;
      pureModePreviousFocus = null;
      if (target && typeof target.focus === "function") {
        target.focus({ preventScroll: true });
      }
    }
  }

  function isTypingElement(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName.toUpperCase();
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || Boolean(el.isContentEditable);
  }

  function showToast(text, kind, durationMs) {
    const pill = document.createElement("div");
    pill.className = `toast-pill ${kind ? "is-" + kind : ""}`;

    const dot = document.createElement("span");
    dot.className = "toast-dot";

    const span = document.createElement("span");
    span.textContent = text;

    pill.append(dot, span);
    dom.toastStack.appendChild(pill);

    while (dom.toastStack.children.length > 3) {
      dom.toastStack.removeChild(dom.toastStack.firstChild);
    }

    const ttl = typeof durationMs === "number" && durationMs > 0 ? durationMs : 3200;
    global.setTimeout(() => {
      if (pill.parentNode) {
        pill.parentNode.removeChild(pill);
      }
    }, ttl);
  }

  function setDotClass(el, cls) {
    el.classList.remove("is-ok", "is-warn", "is-err", "is-idle", "is-busy");
    el.classList.add(cls);
  }

  /* ==========================================================================
   * User Actions
   * ========================================================================== */
  function selectTheme(themeId, silentToast) {
    if (!THEMES.map[themeId]) return;
    stopVoicePlayback();
    appState.settings.visual_mode = "builtin";
    appState.settings.theme = themeId;
    appState.settings.custom_bg_url = "";
    appState.settings.custom_bg_kind = "";
    appState.settings.custom_hero_url = "";
    appState.settings.hide_hero = false;
    quoteIndex = 0;
    persistSettings(true);
    renderVisualStage();
    renderControlsFromSettings();
    renderMediaGalleries();
    renderOperatorCatalog();
    renderSceneCatalog();
    if (!silentToast) {
      showToast(`已切换原创主题：${THEMES.get(themeId).name}`, "ok");
    }
  }

  function triggerRestoreConfirm() {
    if (!restoreConfirming) {
      restoreConfirming = true;
      dom.btnQuickRestore.classList.add("is-confirming");
      dom.restoreBtnLabel.textContent = "再次点击确认还原";
      restoreConfirmTimer = global.setTimeout(() => {
        resetRestoreConfirm();
      }, 4200);
      return;
    }
    resetRestoreConfirm();
    setLogDrawerOpen(true);
    appendLog("restore_pc", "开始还原客户端原版备份...", "warn");
    sendIpc({ type: "run_action", action: "restore_pc" });
  }

  function resetRestoreConfirm() {
    restoreConfirming = false;
    if (restoreConfirmTimer) {
      global.clearTimeout(restoreConfirmTimer);
      restoreConfirmTimer = 0;
    }
    dom.btnQuickRestore.classList.remove("is-confirming");
    dom.restoreBtnLabel.textContent = "还原原版备份";
  }

  /* ==========================================================================
   * Version Tracking & Client Symbol Sentinel
   * ========================================================================== */
  function formatWinVersion(val) {
    if (!val) return "";
    if (typeof val === "string") return val.trim();
    if (typeof val === "object") {
      const inner = val.version && typeof val.version === "object" ? val.version : val;
      const cv = inner.clientVersion || inner.client_version || "";
      const rv = inner.resVersion || inner.res_version || "";
      if (cv) return String(cv).trim();
      if (rv) return String(rv).trim().slice(0, 14);
    }
    return "";
  }

  function formatDataVersionShort(raw) {
    const s = String(raw || "").trim();
    if (!s || s === "unknown") return "";
    const m = s.match(/VersionControl\s*[:=]\s*([^\s|,]+)/i);
    if (m && m[1]) return m[1].trim();
    const first = s.split(/[|\r\n]/)[0].trim();
    return first.replace(/^VersionControl\s*[:=]\s*/i, "").trim().slice(0, 24);
  }

  function countDiffField(numVal, collVal) {
    if (typeof numVal === "number" && Number.isFinite(numVal)) return numVal;
    if (Array.isArray(collVal)) return collVal.length;
    if (collVal && typeof collVal === "object") return Object.keys(collVal).length;
    return 0;
  }

  function computeSymbolHookStats(data) {
    const summary = data && data.summary && typeof data.summary === "object" ? data.summary : {};
    if (
      typeof summary.hooks_passed === "number" &&
      typeof summary.hooks_total === "number" &&
      summary.hooks_total > 0
    ) {
      return { passed: summary.hooks_passed, total: summary.hooks_total };
    }
    let hookPassed = 0;
    let hookTotal = 0;
    const groups = data && data.groups && typeof data.groups === "object" ? data.groups : {};
    Object.keys(groups).forEach((gname) => {
      const g = groups[gname];
      if (!g || !Array.isArray(g.items)) return;
      g.items.forEach((item) => {
        if (!item || typeof item !== "object") return;
        if (String(item.role || "").toLowerCase() === "hook") {
          hookTotal += 1;
          if (item.ok) hookPassed += 1;
        }
      });
    });
    return { passed: hookPassed, total: hookTotal };
  }

  function detectLegacyImports(data) {
    const found = [];
    const seen = new Set();
    const pushEntry = (source, name) => {
      const cleanName = String(name || "").trim();
      if (!cleanName) return;
      const key = `${source}|${cleanName.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      found.push({ source: String(source || "patch"), name: cleanName });
    };

    if (!data || typeof data !== "object") return found;

    if (Array.isArray(data.legacy_imports)) {
      data.legacy_imports.forEach((item) => {
        if (typeof item === "string") {
          pushEntry("patch", item);
        } else if (item && typeof item === "object") {
          pushEntry(item.file || item.dll || "patch", item.import || item.name || "");
        }
      });
    }

    const pi = data.patch_info && typeof data.patch_info === "object" ? data.patch_info : null;
    if (pi) {
      if (Array.isArray(pi.legacy_imports)) {
        pi.legacy_imports.forEach((name) => pushEntry("patch", name));
      }
      Object.keys(pi).forEach((dllName) => {
        const info = pi[dllName];
        if (!info || typeof info !== "object") return;
        if (Array.isArray(info.legacy_imports)) {
          info.legacy_imports.forEach((name) => pushEntry(dllName, name));
        }
        const scanList = []
          .concat(Array.isArray(info.highlighted_imports) ? info.highlighted_imports : [])
          .concat(Array.isArray(info.imports) ? info.imports : []);
        scanList.forEach((name) => {
          if (/florida/i.test(String(name || ""))) {
            pushEntry(dllName, name);
          }
        });
      });
    }
    return found;
  }

  function triggerCheckVersionStatus() {
    const st = appState.sentinel;
    if (st.checkingVersion || st.syncingGamedata) return;
    st.checkingVersion = true;
    st.versionReqId = sendSentinelIpc("check_version_status");
    appendLog("check_version_status", "正在检测本地数据表与官服最新版本...", "info");
    renderSentinelCard();
  }

  function triggerSyncGamedata() {
    const st = appState.sentinel;
    if (st.syncingGamedata) return;
    st.syncingGamedata = true;
    st.syncReqId = sendSentinelIpc("sync_gamedata");
    setLogDrawerOpen(true);
    appendLog("sync_gamedata", "开始同步最新社区数据表并更新官服版本号...", "info");
    renderSentinelCard();
  }

  function triggerVerifyClientSymbols() {
    const st = appState.sentinel;
    if (st.verifyingSymbols) return;
    if (!appState.exe_exists && HAS_NATIVE_IPC) {
      showToast("请先选择 Arknights.exe 客户端路径", "warn");
      sendIpc({ type: "pick_exe_file" });
      return;
    }
    st.verifyingSymbols = true;
    st.symbolReqId = sendSentinelIpc("verify_client_symbols");
    appendLog("verify_client_symbols", "正在扫描客户端 DLL 导出与 IL2CPP global-metadata.dat...", "info");
    renderSentinelCard();
  }

  function handleVersionStatusResult(msg) {
    const st = appState.sentinel;
    const reqId = msg.req_id || msg.reqId || "";
    if (reqId && st.versionReqId && reqId !== st.versionReqId) return;
    st.checkingVersion = false;
    st.versionReqId = "";

    const ok = msg.ok !== false;
    const data = msg.data && typeof msg.data === "object" ? msg.data : {};
    const error = msg.error || msg.message || data.error || "";

    if (!ok) {
      if (msg.busy) {
        showToast(error || "正在检查版本状态，请稍候", "warn");
        renderSentinelCard();
        return;
      }
      st.versionState = {
        ok: false,
        data,
        error: error || "版本检测失败",
        diffSummary: "",
        clientVersionChanged: false
      };
      appendLog("check_version_status", `版本检测失败: ${st.versionState.error}`, "error");
      showToast(`版本检测失败: ${st.versionState.error}`, "err", 4200);
      renderSentinelCard();
      return;
    }

    const isStale = Boolean(
      data.stale || data.version_stale || data.excel_stale || data.client_version_changed
    );
    const clientVerChanged = Boolean(data.client_version_changed);
    const prevDiff =
      st.versionState && st.versionState.ok && !isStale ? st.versionState.diffSummary : "";

    st.versionState = {
      ok: true,
      data,
      error: "",
      diffSummary: prevDiff,
      clientVersionChanged: clientVerChanged
    };

    const localWin = formatWinVersion(data.local_windows);
    const dataVer = formatDataVersionShort(
      data.local_data_version_short || data.local_data_version || data.data_version
    );
    const verTag = [localWin ? `Win ${localWin}` : "", dataVer ? `表 ${dataVer}` : ""]
      .filter(Boolean)
      .join(" · ");

    if (clientVerChanged) {
      appendLog(
        "check_version_status",
        `发现客户端大版本变更 (${verTag || "本地"})，建议同步数据表后执行符号体检`,
        "warn"
      );
      showToast("发现官服客户端大版本变更，建议同步数据表并点击「符号体检」", "warn", 5200);
    } else if (isStale) {
      appendLog(
        "check_version_status",
        `发现数据表或版本号更新 (${verTag || "本地"})${data.summary ? " · " + data.summary : ""}`,
        "warn"
      );
      showToast("发现数据表或官服版本更新，可点击「同步数据表」", "warn", 4200);
    } else {
      appendLog(
        "check_version_status",
        `版本检测通过 (${verTag || "已同步"})${data.summary ? " · " + data.summary : ""}`,
        "ok"
      );
      showToast(verTag ? `版本已同步 (${verTag})` : "本地数据表与官服版本已同步", "ok");
    }

    renderSentinelCard();
  }

  function handleSyncGamedataResult(msg) {
    const st = appState.sentinel;
    const reqId = msg.req_id || msg.reqId || "";
    if (reqId && st.syncReqId && reqId !== st.syncReqId) return;
    st.syncingGamedata = false;
    st.syncReqId = "";
    st.lastSyncDoneReqId = reqId;
    st.lastSyncDoneAt = Date.now();

    if (appState.active_task && appState.active_task.task === "sync_gamedata") {
      appState.active_task = null;
      renderTaskProgress();
    }

    const ok = msg.ok !== false;
    const data = msg.data && typeof msg.data === "object" ? msg.data : {};
    const error = msg.error || msg.message || data.error || "";

    if (!ok) {
      const errText = error || "数据表同步失败";
      if (msg.busy) {
        appendLog("sync_gamedata", errText, "warn");
        showToast(errText, "warn", 3800);
        renderSentinelCard();
        return;
      }
      st.versionState = Object.assign({}, st.versionState || {}, {
        ok: false,
        error: errText
      });
      appendLog("sync_gamedata", `同步数据表失败: ${errText}`, "error");
      showToast(`同步数据表失败: ${errText}`, "err", 4800);
      setLogDrawerOpen(true);
      renderSentinelCard();
      return;
    }

    const diff = data.diff && typeof data.diff === "object" ? data.diff : {};
    const addedChars = countDiffField(diff.added_chars_count, diff.added_chars);
    const addedSpecial = countDiffField(diff.added_special_ops_count, diff.added_special_ops);
    const addedSkins = countDiffField(diff.added_skins_count, diff.added_skins);
    const addedRl = countDiffField(diff.added_rlv2_themes_count, diff.added_rlv2_themes);
    const clientVerChanged = Boolean(diff.client_version_changed || data.client_version_changed);

    const diffParts = [];
    if (addedChars > 0) diffParts.push(`新增干员 +${addedChars}`);
    if (addedSpecial > 0) diffParts.push(`特殊干员 +${addedSpecial}`);
    if (addedSkins > 0) diffParts.push(`皮肤 +${addedSkins}`);
    if (addedRl > 0) diffParts.push(`肉鸽主题 +${addedRl}`);
    const diffSummary =
      diffParts.length > 0 ? diffParts.join(" · ") : "数据表已同步至最新（无新增条目）";

    const prevData =
      st.versionState && st.versionState.data && typeof st.versionState.data === "object"
        ? st.versionState.data
        : {};
    const mergedData = Object.assign({}, prevData, data, {
      local_data_version_short:
        data.local_data_version_short ||
        formatDataVersionShort(diff.new_data_version || data.data_version) ||
        prevData.local_data_version_short ||
        "",
      local_windows:
        data.local_windows ||
        diff.new_windows_version ||
        data.windows_version ||
        prevData.local_windows,
      stale: false,
      version_stale: false,
      excel_stale: false,
      client_version_changed: clientVerChanged
    });

    st.versionState = {
      ok: true,
      data: mergedData,
      error: "",
      diffSummary,
      clientVersionChanged: clientVerChanged
    };

    appendLog("sync_gamedata", `数据表同步完成: ${diffSummary}`, "ok");
    showToast(`数据表同步完成 · ${diffSummary}`, "ok", 4600);

    if (clientVerChanged) {
      appendLog(
        "sync_gamedata",
        "检测到客户端大版本变更，建议立即点击「符号体检」校验 IL2CPP 与 Hook 兼容性",
        "warn"
      );
      showToast("客户端大版本已变更，请点击「符号体检」复核 DLL 与 IL2CPP 符号！", "warn", 6200);
    }

    renderSentinelCard();
    global.setTimeout(() => sendIpc({ type: "get_state" }), 450);
  }

  function handleVerifySymbolsResult(msg) {
    const st = appState.sentinel;
    const reqId = msg.req_id || msg.reqId || "";
    if (reqId && st.symbolReqId && reqId !== st.symbolReqId) return;
    st.verifyingSymbols = false;
    st.symbolReqId = "";

    const ipcOk = msg.ok !== false;
    const data = msg.data && typeof msg.data === "object" ? msg.data : {};
    const error = msg.error || msg.message || data.error || "";
    const hasSummary = Boolean(data.summary && typeof data.summary === "object");

    if (!ipcOk && !hasSummary) {
      const errText = error || "客户端符号体检失败";
      if (msg.busy) {
        showToast(errText, "warn");
        renderSentinelCard();
        return;
      }
      st.symbolState = {
        ok: false,
        data,
        error: errText,
        legacyImports: []
      };
      appendLog("verify_client_symbols", `符号体检失败: ${errText}`, "error");
      showToast(`符号体检失败: ${errText}`, "err", 4600);
      renderSentinelCard();
      return;
    }

    const summary = data.summary || {};
    const passed = Number(summary.passed) || 0;
    const total = Number(summary.total) || 0;
    const requiredMissed = Number(summary.required_missed) || 0;
    const missed =
      typeof summary.missed === "number" ? summary.missed : Math.max(0, total - passed);
    const hookStats = computeSymbolHookStats(data);
    const legacyImports = detectLegacyImports(data);
    const reportOk = data.ok !== undefined ? Boolean(data.ok) : requiredMissed === 0;

    st.symbolState = {
      ok: reportOk && ipcOk,
      data,
      error: ipcOk ? "" : error,
      legacyImports
    };

    if (requiredMissed > 0 || !reportOk || legacyImports.length > 0) {
      st.detailsExpanded = true;
    } else if (missed === 0) {
      st.detailsExpanded = false;
    }

    const hookText =
      hookStats.total > 0 ? ` · ${hookStats.passed}/${hookStats.total} Hook` : "";
    if (requiredMissed > 0 || !reportOk) {
      appendLog(
        "verify_client_symbols",
        `符号体检告警: ${passed}/${total} 符号${hookText}，缺失必需项 ${requiredMissed}`,
        "error"
      );
      showToast(`符号体检发现 ${requiredMissed || missed} 项缺失，请展开明细查看`, "err", 5200);
    } else if (legacyImports.length > 0) {
      const names = legacyImports.map((x) => `${x.source}:${x.name}`).join(", ");
      appendLog(
        "verify_client_symbols",
        `符号通过 (${passed}/${total})，但检测到残留旧版导入: ${names}`,
        "warn"
      );
      showToast("检测到残留旧版 florida 导入，建议先「还原原版备份」再重新注入", "warn", 5600);
    } else {
      appendLog(
        "verify_client_symbols",
        `符号体检通过: ${passed}/${total} 符号${hookText} 全部就绪`,
        "ok"
      );
      showToast(`符号体检通过 · ${passed}/${total} 符号${hookText} 就绪`, "ok");
    }

    renderSentinelCard();
  }

  function setStatusPillClass(el, cls) {
    if (!el) return;
    el.classList.remove("is-idle", "is-ok", "is-warn", "is-err", "is-busy");
    el.classList.add(cls);
  }

  function formatSymbolCandidate(cand) {
    if (typeof cand === "string") {
      const text = cand.trim();
      return text ? { text, title: text } : null;
    }
    if (!cand || typeof cand !== "object") return null;

    let base = String(
      cand.label ||
        cand.signature ||
        cand.full_name ||
        cand.target ||
        (cand.type_name && cand.method_name
          ? `${cand.type_name}::${cand.method_name}`
          : "") ||
        cand.method_name ||
        cand.method ||
        cand.name ||
        ""
    ).trim();

    const argcVal =
      typeof cand.argc === "number"
        ? cand.argc
        : typeof cand.param_count === "number"
          ? cand.param_count
          : null;
    if (base && argcVal !== null && !base.includes("(")) {
      base = `${base}(${argcVal})`;
    }

    const extraParts = [];
    const rawScore =
      typeof cand.score === "number"
        ? cand.score
        : typeof cand.similarity === "number"
          ? cand.similarity
          : null;
    if (rawScore !== null && Number.isFinite(rawScore)) {
      const pct = rawScore <= 1 ? `${Math.round(rawScore * 100)}%` : String(rawScore);
      extraParts.push(pct);
    }
    if (cand.rva) extraParts.push(String(cand.rva));
    if (cand.reason || cand.note) extraParts.push(String(cand.reason || cand.note));

    if (!base) return null;
    const text =
      extraParts.length > 0 && rawScore !== null
        ? `${base} (${rawScore <= 1 ? Math.round(rawScore * 100) + "%" : rawScore})`
        : base;
    const title = extraParts.length > 0 ? `${base} [${extraParts.join(" · ")}]` : base;
    return { text, title };
  }

  function renderSentinelDetails(symState) {
    if (!dom.sentinelDetailsWrap || !dom.sentinelDetailsBody) return;
    const st = appState.sentinel;
    const data = symState && symState.data && typeof symState.data === "object" ? symState.data : null;
    const groups = data && data.groups && typeof data.groups === "object" ? data.groups : null;
    const groupNames = groups ? Object.keys(groups) : [];
    const legacyImports = symState && Array.isArray(symState.legacyImports) ? symState.legacyImports : [];

    if (groupNames.length === 0 && legacyImports.length === 0) {
      dom.sentinelDetailsWrap.classList.add("is-hidden");
      dom.sentinelDetailsBody.textContent = "";
      return;
    }

    const missedItems = [];
    groupNames.forEach((gname) => {
      const g = groups[gname];
      if (!g || !Array.isArray(g.items)) return;
      g.items.forEach((item) => {
        if (item && item.ok === false) {
          missedItems.push({
            group: gname,
            target: String(item.target || ""),
            detail: String(item.detail || ""),
            required: item.required !== false,
            candidates: Array.isArray(item.candidates) ? item.candidates : []
          });
        }
      });
    });

    dom.sentinelDetailsWrap.classList.remove("is-hidden");
    const expanded = Boolean(st.detailsExpanded);
    dom.btnToggleSentinelDetails.setAttribute("aria-expanded", String(expanded));
    dom.sentinelDetailsBody.classList.toggle("is-hidden", !expanded);

    const summaryParts = [];
    if (groupNames.length > 0) summaryParts.push(`${groupNames.length} 个分组`);
    if (missedItems.length > 0) summaryParts.push(`${missedItems.length} 项缺失`);
    if (legacyImports.length > 0) summaryParts.push(`${legacyImports.length} 项旧导入`);
    dom.sentinelDetailsSummary.textContent =
      summaryParts.length > 0
        ? `符号明细 (${summaryParts.join(" · ")})`
        : "查看符号分组与缺失明细";

    const body = dom.sentinelDetailsBody;
    body.textContent = "";

    if (groupNames.length > 0) {
      const chipsWrap = document.createElement("div");
      chipsWrap.className = "sentinel-groups-chips";
      groupNames.forEach((gname) => {
        const g = groups[gname] || {};
        const gp = Number(g.passed) || 0;
        const gt = Number(g.total) || 0;
        const gReqMiss = Number(g.required_missed) || 0;
        const gMiss = Number(g.missed) || 0;
        const chip = document.createElement("span");
        chip.className =
          "sentinel-group-chip " +
          (gReqMiss > 0 ? "is-err" : gMiss > 0 ? "is-warn" : "is-ok");
        chip.textContent = `${gname} ${gp}/${gt}`;
        chip.title = `${gname}: ${gp}/${gt} 通过${gReqMiss > 0 ? `，必需缺失 ${gReqMiss}` : ""}`;
        chipsWrap.appendChild(chip);
      });
      body.appendChild(chipsWrap);
    }

    if (legacyImports.length > 0 || missedItems.length > 0) {
      const list = document.createElement("div");
      list.className = "sentinel-miss-list";

      legacyImports.forEach((entry) => {
        const row = document.createElement("div");
        row.className = "sentinel-miss-item";

        const head = document.createElement("div");
        head.className = "sentinel-miss-head";

        const tag = document.createElement("span");
        tag.className = "sentinel-miss-tag is-warn";
        tag.textContent = "残留";

        const target = document.createElement("span");
        target.className = "sentinel-miss-target";
        target.textContent = `${entry.source} → ${entry.name}`;

        head.append(tag, target);

        const detail = document.createElement("div");
        detail.className = "sentinel-miss-detail";
        detail.textContent = "检测到已废弃的旧版导入，请先还原原版备份后重新注入";

        row.append(head, detail);
        list.appendChild(row);
      });

      missedItems.forEach((item) => {
        const row = document.createElement("div");
        row.className = "sentinel-miss-item";

        const head = document.createElement("div");
        head.className = "sentinel-miss-head";

        const tag = document.createElement("span");
        tag.className = `sentinel-miss-tag ${item.required ? "is-err" : "is-warn"}`;
        tag.textContent = item.required ? "必需" : "可选";

        const target = document.createElement("span");
        target.className = "sentinel-miss-target";
        target.textContent = `${item.group} · ${item.target}`;

        head.append(tag, target);
        row.appendChild(head);

        if (item.detail) {
          const detail = document.createElement("div");
          detail.className = "sentinel-miss-detail";
          detail.textContent = item.detail;
          row.appendChild(detail);
        }

        if (Array.isArray(item.candidates) && item.candidates.length > 0) {
          const formattedCands = item.candidates
            .map(formatSymbolCandidate)
            .filter(Boolean);
          if (formattedCands.length > 0) {
            const candRow = document.createElement("div");
            candRow.className = "sentinel-miss-candidates";

            const candLabel = document.createElement("span");
            candLabel.className = "sentinel-cand-label";
            candLabel.textContent = "候选替换: ";
            candRow.appendChild(candLabel);

            const candList = document.createElement("div");
            candList.className = "sentinel-cand-list";
            formattedCands.forEach((cand) => {
              const pill = document.createElement("span");
              pill.className = "sentinel-cand-pill";
              pill.textContent = cand.text;
              if (cand.title) pill.title = cand.title;
              candList.appendChild(pill);
            });
            candRow.appendChild(candList);
            row.appendChild(candRow);
          }
        }
        list.appendChild(row);
      });

      body.appendChild(list);
    }
  }

  function renderSentinelCard() {
    if (!dom.sentinelCard) return;
    const st = appState.sentinel;
    const ver = st.versionState;
    const sym = st.symbolState;

    // 1. Action buttons busy states
    dom.btnCheckVersion.disabled = st.checkingVersion || st.syncingGamedata;
    dom.btnCheckVersion.classList.toggle("is-loading", st.checkingVersion);
    dom.btnSyncGamedata.disabled = st.syncingGamedata;
    dom.btnSyncGamedata.classList.toggle("is-loading", st.syncingGamedata);
    dom.btnVerifySymbols.disabled = st.verifyingSymbols;
    dom.btnVerifySymbols.classList.toggle("is-loading", st.verifyingSymbols);

    // 2. Row 1: Gamedata & Official Version
    let verLevel = "idle";
    if (st.syncingGamedata) {
      verLevel = "busy";
      setDotClass(dom.sentinelVerDot, "is-busy");
      setStatusPillClass(dom.sentinelVerBadge, "is-busy");
      dom.sentinelVerBadge.textContent = "同步中";
      dom.sentinelVerMain.textContent = "正在同步社区数据表并更新官服版本...";
      dom.sentinelVerSub.classList.add("is-hidden");
    } else if (st.checkingVersion) {
      verLevel = "busy";
      setDotClass(dom.sentinelVerDot, "is-busy");
      setStatusPillClass(dom.sentinelVerBadge, "is-busy");
      dom.sentinelVerBadge.textContent = "检测中";
      dom.sentinelVerMain.textContent = "正在拉取官服与数据表镜像版本...";
      dom.sentinelVerSub.classList.add("is-hidden");
    } else if (!ver) {
      setDotClass(dom.sentinelVerDot, "is-idle");
      setStatusPillClass(dom.sentinelVerBadge, "is-idle");
      dom.sentinelVerBadge.textContent = "未检测";
      dom.sentinelVerMain.textContent = "点击「检测版本」对比本地与官服状态";
      dom.sentinelVerSub.textContent = "";
      dom.sentinelVerSub.classList.add("is-hidden");
    } else if (!ver.ok) {
      verLevel = "err";
      setDotClass(dom.sentinelVerDot, "is-err");
      setStatusPillClass(dom.sentinelVerBadge, "is-err");
      dom.sentinelVerBadge.textContent = "失败";
      dom.sentinelVerMain.textContent = ver.error || "版本检测失败";
      dom.sentinelVerSub.textContent = "";
      dom.sentinelVerSub.classList.add("is-hidden");
    } else {
      const d = ver.data || {};
      const localWin = formatWinVersion(d.local_windows);
      const liveWin = formatWinVersion(d.live_windows);
      const liveBWin = formatWinVersion(d.live_b_windows);
      const dataVer = formatDataVersionShort(
        d.local_data_version_short || d.local_data_version || d.data_version
      );
      const isStale = Boolean(
        d.stale || d.version_stale || d.excel_stale || d.client_version_changed
      );
      const hasLive = Boolean(
        liveWin ||
          liveBWin ||
          (d.mirrors && typeof d.mirrors === "object" && Object.keys(d.mirrors).length > 0)
      );

      const mainParts = [];
      if (localWin && liveWin && localWin !== liveWin) {
        mainParts.push(`Win ${localWin} → ${liveWin}`);
      } else if (localWin) {
        mainParts.push(`Win ${localWin}`);
      } else if (liveWin) {
        mainParts.push(`官服 Win ${liveWin}`);
      }
      if (dataVer) mainParts.push(`表 ${dataVer}`);
      dom.sentinelVerMain.textContent =
        mainParts.length > 0 ? mainParts.join(" · ") : "本地数据表已就绪";
      dom.sentinelVerMain.title = dom.sentinelVerMain.textContent;

      const subParts = [];
      if (ver.diffSummary) {
        subParts.push(ver.diffSummary);
      } else {
        if (d.client_version_changed) subParts.push("客户端大版本变更");
        else if (d.version_stale) subParts.push("官服版本号待更新");
        if (d.excel_stale) subParts.push("上游数据表有更新");
        if (liveBWin && liveWin && liveBWin !== liveWin) {
          subParts.push(`B服 Win ${liveBWin}`);
        }
        if (typeof d.excel_count === "number" && d.excel_count > 0) {
          subParts.push(`${d.excel_count} 张数据表`);
        }
        if (subParts.length === 0 && d.summary) {
          subParts.push(String(d.summary));
        }
      }

      if (subParts.length > 0) {
        dom.sentinelVerSub.textContent = subParts.join(" · ");
        dom.sentinelVerSub.classList.remove("is-hidden");
      } else {
        dom.sentinelVerSub.textContent = "";
        dom.sentinelVerSub.classList.add("is-hidden");
      }

      if (isStale) {
        verLevel = "warn";
        setDotClass(dom.sentinelVerDot, "is-warn");
        setStatusPillClass(dom.sentinelVerBadge, "is-warn");
        dom.sentinelVerBadge.textContent = "有新版本";
      } else if (hasLive || ver.diffSummary) {
        verLevel = "ok";
        setDotClass(dom.sentinelVerDot, "is-ok");
        setStatusPillClass(dom.sentinelVerBadge, "is-ok");
        dom.sentinelVerBadge.textContent = "已同步";
      } else {
        verLevel = "ok";
        setDotClass(dom.sentinelVerDot, "is-ok");
        setStatusPillClass(dom.sentinelVerBadge, "is-idle");
        dom.sentinelVerBadge.textContent = "本地就绪";
      }
    }

    // 3. Row 2: Client Symbol Verification
    let symLevel = "idle";
    let symReqMissed = 0;
    let legacyList = [];

    if (st.verifyingSymbols) {
      symLevel = "busy";
      setDotClass(dom.sentinelSymDot, "is-busy");
      setStatusPillClass(dom.sentinelSymBadge, "is-busy");
      dom.sentinelSymBadge.textContent = "扫描中";
      dom.sentinelSymMain.textContent = "正在扫描 GameAssembly 与 global-metadata...";
      dom.sentinelSymSub.classList.add("is-hidden");
    } else if (!sym) {
      setDotClass(dom.sentinelSymDot, "is-idle");
      setStatusPillClass(dom.sentinelSymBadge, "is-idle");
      dom.sentinelSymBadge.textContent = "未体检";
      dom.sentinelSymMain.textContent = "点击「符号体检」校验导出与 IL2CPP 符号";
      dom.sentinelSymSub.textContent = "";
      dom.sentinelSymSub.classList.add("is-hidden");
    } else if (!sym.ok && !(sym.data && sym.data.summary)) {
      symLevel = "err";
      setDotClass(dom.sentinelSymDot, "is-err");
      setStatusPillClass(dom.sentinelSymBadge, "is-err");
      dom.sentinelSymBadge.textContent = "失败";
      dom.sentinelSymMain.textContent = sym.error || "客户端符号体检失败";
      dom.sentinelSymSub.textContent = "";
      dom.sentinelSymSub.classList.add("is-hidden");
    } else {
      const d = sym.data || {};
      const summary = d.summary || {};
      const meta = d.metadata || {};
      const passed = Number(summary.passed) || 0;
      const total = Number(summary.total) || 0;
      const missed =
        typeof summary.missed === "number" ? summary.missed : Math.max(0, total - passed);
      symReqMissed = Number(summary.required_missed) || 0;
      legacyList = Array.isArray(sym.legacyImports) ? sym.legacyImports : [];
      const hookStats = computeSymbolHookStats(d);

      const symMainParts = [`${passed}/${total} 符号`];
      if (hookStats.total > 0) {
        const hookSuffix =
          hookStats.passed === hookStats.total && symReqMissed === 0 ? " Hook 就绪" : " Hook";
        symMainParts.push(`${hookStats.passed}/${hookStats.total}${hookSuffix}`);
      } else if (symReqMissed === 0 && total > 0) {
        symMainParts[0] = `${passed}/${total} 符号就绪`;
      }
      dom.sentinelSymMain.textContent = symMainParts.join(" · ");
      dom.sentinelSymMain.title = dom.sentinelSymMain.textContent;

      const symSubParts = [];
      if (meta.version !== undefined && meta.version !== null) {
        symSubParts.push(`IL2CPP v${meta.version}`);
      } else if (meta.error) {
        symSubParts.push(`Metadata 异常: ${meta.error}`);
      }
      if (typeof meta.type_count === "number" && meta.type_count > 0) {
        symSubParts.push(`${meta.type_count} 类`);
      }
      if (missed > 0 && symReqMissed === 0) {
        symSubParts.push(`可选缺失 ${missed}`);
      }
      if (symSubParts.length > 0) {
        dom.sentinelSymSub.textContent = symSubParts.join(" · ");
        dom.sentinelSymSub.classList.remove("is-hidden");
      } else {
        dom.sentinelSymSub.textContent = "";
        dom.sentinelSymSub.classList.add("is-hidden");
      }

      if (symReqMissed > 0 || !sym.ok) {
        symLevel = "err";
        setDotClass(dom.sentinelSymDot, "is-err");
        setStatusPillClass(dom.sentinelSymBadge, "is-err");
        dom.sentinelSymBadge.textContent =
          symReqMissed > 0 ? `缺失 ${symReqMissed} 项` : "未通过";
      } else if (legacyList.length > 0) {
        symLevel = "warn";
        setDotClass(dom.sentinelSymDot, "is-warn");
        setStatusPillClass(dom.sentinelSymBadge, "is-warn");
        dom.sentinelSymBadge.textContent = "旧导入告警";
      } else {
        symLevel = "ok";
        setDotClass(dom.sentinelSymDot, "is-ok");
        setStatusPillClass(dom.sentinelSymBadge, "is-ok");
        dom.sentinelSymBadge.textContent = missed > 0 ? `就绪(-${missed})` : "全部就绪";
      }
    }

    // 4. Combined Alert Box (required_missed / legacy florida import / client_version_changed)
    const alerts = [];
    let alertSevere = false;
    if (symReqMissed > 0) {
      alertSevere = true;
      alerts.push(`缺失 ${symReqMissed} 个必需符号，请更新符号适配或重编 Native DLL`);
    } else if (sym && !sym.ok && sym.data && sym.data.summary) {
      alertSevere = true;
      const metaErr = sym.data.metadata && sym.data.metadata.error ? String(sym.data.metadata.error) : "";
      alerts.push(sym.error || metaErr || "客户端符号体检未通过，请展开明细排查");
    }
    if (legacyList.length > 0) {
      const legacyNames = legacyList.map((x) => `${x.source}(${x.name})`).join("、");
      alerts.push(`检测到旧版 florida 残留导入: ${legacyNames}，建议还原原版备份后重新注入`);
    }
    if (ver && ver.ok && ver.clientVersionChanged && !sym) {
      alerts.push("官服客户端大版本已变更，请点击「符号体检」复核兼容性");
    }

    if (alerts.length > 0) {
      dom.sentinelAlertText.textContent = `⚠ ${alerts.join("；")}`;
      dom.sentinelAlertBox.classList.toggle("is-err", alertSevere);
      dom.sentinelAlertBox.classList.remove("is-hidden");
    } else {
      dom.sentinelAlertText.textContent = "";
      dom.sentinelAlertBox.classList.add("is-hidden");
      dom.sentinelAlertBox.classList.remove("is-err");
    }

    // 5. Expandable Symbol Group & Missing Breakdown
    renderSentinelDetails(sym);

    // 6. Top-Right Card Status Pill
    if (st.syncingGamedata) {
      setStatusPillClass(dom.sentinelStatusPill, "is-busy");
      dom.sentinelStatusPill.textContent = "同步中...";
    } else if (st.checkingVersion) {
      setStatusPillClass(dom.sentinelStatusPill, "is-busy");
      dom.sentinelStatusPill.textContent = "检测中...";
    } else if (st.verifyingSymbols) {
      setStatusPillClass(dom.sentinelStatusPill, "is-busy");
      dom.sentinelStatusPill.textContent = "体检中...";
    } else if (symLevel === "err") {
      setStatusPillClass(dom.sentinelStatusPill, "is-err");
      dom.sentinelStatusPill.textContent = "符号异常";
    } else if (verLevel === "err") {
      setStatusPillClass(dom.sentinelStatusPill, "is-err");
      dom.sentinelStatusPill.textContent = "检测失败";
    } else if (verLevel === "warn") {
      setStatusPillClass(dom.sentinelStatusPill, "is-warn");
      dom.sentinelStatusPill.textContent = "发现更新";
    } else if (symLevel === "warn") {
      setStatusPillClass(dom.sentinelStatusPill, "is-warn");
      dom.sentinelStatusPill.textContent = "旧注入告警";
    } else if (verLevel === "ok") {
      setStatusPillClass(dom.sentinelStatusPill, "is-ok");
      dom.sentinelStatusPill.textContent = "已同步";
    } else if (symLevel === "ok") {
      setStatusPillClass(dom.sentinelStatusPill, "is-ok");
      dom.sentinelStatusPill.textContent = "符号就绪";
    } else {
      setStatusPillClass(dom.sentinelStatusPill, "is-idle");
      dom.sentinelStatusPill.textContent = "未检测";
    }
  }

  /* ==========================================================================
   * 3D Mouse-Follow Parallax Loop (Drives Static Cutout + Spine Stage + Particles)
   * ========================================================================== */
  function setupParallax() {
    let targetX = 0;
    let targetY = 0;
    let curX = 0;
    let curY = 0;

    dom.viewport.addEventListener("mousemove", (e) => {
      if (!appState.settings.parallax_enabled || appState.settings.hide_hero) {
        targetX = 0;
        targetY = 0;
        return;
      }
      const rect = dom.viewport.getBoundingClientRect();
      const nx = ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
      const ny = ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
      targetX = clampNum(nx, -1, 1, 0);
      targetY = clampNum(ny, -1, 1, 0);
    });

    dom.viewport.addEventListener("mouseleave", () => {
      targetX = 0;
      targetY = 0;
    });

    function stepParallax() {
      if (!document.hidden) {
        const enabled =
          appState.settings.parallax_enabled && !appState.settings.hide_hero && !isHeroDragging;
        if (!isHeroDragging) {
          const tx = enabled ? targetX : 0;
          const ty = enabled ? targetY : 0;
          curX += (tx - curX) * 0.085;
          curY += (ty - curY) * 0.085;

          if (!dom.viewport.classList.contains("is-spine-active")) {
            if (Math.abs(curX) > 0.0005 || Math.abs(curY) > 0.0005) {
              const moveX = (-curX * 13).toFixed(2);
              const moveY = (-curY * 8).toFixed(2);
              const rotY = (curX * 3.0).toFixed(2);
              const rotX = (-curY * 1.6).toFixed(2);
              dom.heroParallaxBox.style.transform = `perspective(960px) translate3d(${moveX}px, ${moveY}px, 0) rotateY(${rotY}deg) rotateX(${rotX}deg)`;
            } else {
              dom.heroParallaxBox.style.transform = "none";
            }
          }

          if (spineStage) {
            spineStage.setParallax(tx, ty);
          }
          if (particleEngine) {
            particleEngine.setPointerOffset(curX, curY);
          }
        }
      }
      global.requestAnimationFrame(stepParallax);
    }

    global.requestAnimationFrame(stepParallax);
  }

  /* ==========================================================================
   * HTML5 Drag-and-Drop Support (Browser Preview & Complements Native Drop)
   * ========================================================================== */
  function setupDragAndDrop() {
    let dragDepth = 0;

    document.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      dragDepth += 1;
      dom.dropOverlay.classList.remove("is-hidden");
    });

    document.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });

    document.addEventListener("dragleave", (e) => {
      if (dragDepth <= 0) return;
      e.preventDefault();
      dragDepth -= 1;
      if (dragDepth <= 0) {
        dragDepth = 0;
        dom.dropOverlay.classList.add("is-hidden");
      }
    });

    document.addEventListener("drop", (e) => {
      e.preventDefault();
      dragDepth = 0;
      dom.dropOverlay.classList.add("is-hidden");

      const targetCard =
        e.target && e.target.closest ? e.target.closest(".drop-target-card") : null;
      const chosenTarget = targetCard ? targetCard.dataset.dropTarget : "auto";

      if (HAS_NATIVE_IPC) return;

      const files =
        e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
      if (files.length === 0) return;
      const file = files[0];
      const name = file.name || "dropped_media";
      if (isAudioPath(name)) {
        const blobUrl = URL.createObjectURL(file);
        localBlobUrls.add(blobUrl);
        handleBgmImported({
          ok: true,
          filename: name,
          url: blobUrl,
          track: `custom:${name}`
        });
        return;
      }
      if (!/\.(png|jpg|jpeg|webp|gif|mp4|webm)$/i.test(name)) {
        showToast("仅支持 PNG/JPG/WebP/GIF/MP4/WebM 视觉素材或 MP3/OGG/WAV/FLAC/M4A 音乐", "warn");
        return;
      }
      const blobUrl = URL.createObjectURL(file);
      localBlobUrls.add(blobUrl);
      const isVid = isVideoPath(name);
      const target =
        isVid || /\.gif$/i.test(name) || chosenTarget === "bg"
          ? "bg"
          : chosenTarget === "hero"
            ? "hero"
            : /\.(png|webp)$/i.test(name)
              ? "hero"
              : "bg";

      handleMediaImported({
        filename: name,
        url: blobUrl,
        kind: isVid ? "video" : "image",
        target
      });
    });

    const cards = dom.dropOverlay.querySelectorAll(".drop-target-card");
    cards.forEach((card) => {
      card.addEventListener("dragenter", () => card.classList.add("is-over"));
      card.addEventListener("dragleave", () => card.classList.remove("is-over"));
      card.addEventListener("drop", () => card.classList.remove("is-over"));
    });
  }

  /* ==========================================================================
   * Bind All UI Event Listeners
   * ========================================================================== */
  function bindEvents() {
    // Window Dragging on Topbar
    dom.topbarDrag.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest("button, input, select, a, label, .topbar-controls")) return;
      sendIpc({ type: "window_drag" });
    });

    dom.btnWinMin.addEventListener("click", () => sendIpc({ type: "window_minimize" }));
    dom.btnWinClose.addEventListener("click", (e) => {
      const forceQuit = Boolean(appState.settings.close_to_tray && e && e.shiftKey);
      sendIpc({
        type: "win_close",
        cmd: "win_close",
        force_quit: forceQuit
      });
    });

    const triggerQuitApp = () => {
      sendIpc({ type: "quit_app", cmd: "quit_app" });
    };
    dom.btnQuitApp.addEventListener("click", triggerQuitApp);
    dom.btnDockQuit.addEventListener("click", triggerQuitApp);

    // Topbar Quick BGM Toggle (Left-click play/pause; Right-click opens Control Drawer BGM card)
    dom.btnTopbarBgm.addEventListener("click", () => {
      appState.settings.bgm_enabled = !appState.settings.bgm_enabled;
      persistSettings(true);
      syncBgmPlayback();
      if (appState.settings.bgm_enabled && shouldMuteBgmForGame()) {
        showToast("已开启氛围电台（游戏运行中自动静音，退出游戏后恢复）", "info");
      }
    });
    dom.btnTopbarBgm.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      setActivePanel("dock", true);
    });

    dom.btnOpenStudio.addEventListener("click", () => setActivePanel("studio"));
    dom.btnToggleDock.addEventListener("click", () => setActivePanel("dock"));
    dom.btnCloseDock.addEventListener("click", () => setActivePanel(""));
    dom.btnOpenSettings.addEventListener("click", () => setActivePanel("settings", true));
    dom.btnCloseStudio.addEventListener("click", () => setActivePanel(""));
    dom.btnCloseSettings.addEventListener("click", () => setActivePanel(""));
    dom.panelScrim.addEventListener("click", () => setActivePanel(""));

    // Tier 3 Pure Mode toggle & exit
    dom.btnPureMode.addEventListener("click", () => setPureMode(!pureMode));
    dom.btnExitPure.addEventListener("click", () => setPureMode(false));

    // Global Keyboard Shortcuts: Esc (exit Pure/Drawer/Log), H (Pure Mode), R (Reset Hero Transform)
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (pureMode) {
          setPureMode(false);
        } else if (activePanel) {
          setActivePanel("");
        } else if (logOpen) {
          setLogDrawerOpen(false);
        } else if (!dom.dropChoiceBar.classList.contains("is-hidden")) {
          dom.dropChoiceBar.classList.add("is-hidden");
          pendingDropPath = "";
          pendingDropToken = "";
        }
        return;
      }

      if (e.ctrlKey || e.metaKey || e.altKey || isTypingElement(e.target)) return;
      if (e.key === "h" || e.key === "H") {
        e.preventDefault();
        setPureMode(!pureMode);
      } else if (e.key === "r" || e.key === "R") {
        if (!appState.settings.hide_hero) {
          e.preventDefault();
          resetHeroTransform();
        }
      }
    });

    // Zero-config unlock banner buttons
    dom.btnUnlockPickExe.addEventListener("click", () => sendIpc({ type: "pick_exe_file" }));
    dom.btnUnlockDismiss.addEventListener("click", () => {
      unlockBannerDismissed = true;
      dom.clientUnlockBanner.classList.add("is-hidden");
    });

    // Operator Nameplate, Favorites, Random Switch & Voice Controls
    dom.btnFavCurrent.addEventListener("click", toggleCurrentHeroFavorite);
    dom.btnRandomHero.addEventListener("click", () => {
      switchToRandomOperator({ silent: false });
    });
    dom.btnStudioRandomOp.addEventListener("click", () => {
      switchToRandomOperator({ silent: false });
    });
    dom.btnPlayVoice.addEventListener("click", () => playOperatorVoice("talk", false));
    dom.quotePill.addEventListener("click", () => playOperatorVoice("talk", false));

    dom.btnVoiceLang.addEventListener("click", () => {
      const langs =
        appState.catalog.voice_langs && appState.catalog.voice_langs.length > 0
          ? appState.catalog.voice_langs
          : ["cn", "jp"];
      const idx = langs.indexOf(appState.settings.voice_lang);
      const next = langs[(idx + 1) % langs.length];
      appState.settings.voice_lang = next;
      stopVoicePlayback();
      voicePlayer.activeClip = null;
      voicePlayer.cursor = 0;
      persistSettings(true);
      updateVoiceUiState();
      const cid = getActiveOperatorCharId();
      if (cid) ensureVoiceLoaded(cid, next, "greeting");
      showToast(`语音语言已切换：${next === "jp" ? "日语" : "中文"}`, "info");
    });

    dom.btnVoiceMute.addEventListener("click", () => {
      appState.settings.voice_enabled = !appState.settings.voice_enabled;
      if (!appState.settings.voice_enabled) {
        stopVoicePlayback();
      }
      persistSettings(true);
      updateVoiceUiState();
      showToast(appState.settings.voice_enabled ? "已开启干员语音" : "已静音干员语音", "info");
    });

    dom.btnSwitchOperator.addEventListener("click", () => {
      setStudioTab("operators");
      setActivePanel("studio", true);
    });

    // 1-Click Built-in Theme Dots
    dom.themeDotsPill.addEventListener("click", (e) => {
      const btn = e.target.closest(".theme-dot-btn");
      if (!btn || !btn.dataset.themeId) return;
      selectTheme(btn.dataset.themeId);
    });

    // Log Drawer Toggle (status pill + right control drawer shortcut)
    dom.btnToggleLog.addEventListener("click", () => setLogDrawerOpen(!logOpen));
    dom.btnDockLog.addEventListener("click", () => {
      setLogDrawerOpen(!logOpen);
    });
    dom.btnCloseLog.addEventListener("click", () => setLogDrawerOpen(false));
    dom.btnClearLog.addEventListener("click", () => {
      appState.logs = [];
      dom.logCountBadge.textContent = "0";
      renderLogList();
    });

    // Mode Segmented Switch (Drawer & Bottom-Right Inline Mini-Pill)
    const switchToPrivateMode = () => {
      appState.settings.mode = "Native";
      persistSettings(true);
      renderControlsFromSettings();
    };
    const switchToStandaloneMode = () => {
      appState.settings.mode = "Standalone";
      persistSettings(true);
      renderControlsFromSettings();
    };
    dom.btnModeNative.addEventListener("click", switchToPrivateMode);
    dom.btnMiniModeNative.addEventListener("click", switchToPrivateMode);
    dom.btnModeStandalone.addEventListener("click", switchToStandaloneMode);
    dom.btnMiniModeStandalone.addEventListener("click", switchToStandaloneMode);

    // Version Tracking & Symbol Sentinel Card
    dom.btnCheckVersion.addEventListener("click", triggerCheckVersionStatus);
    dom.btnSyncGamedata.addEventListener("click", triggerSyncGamedata);
    dom.btnVerifySymbols.addEventListener("click", triggerVerifyClientSymbols);
    dom.btnToggleSentinelDetails.addEventListener("click", () => {
      appState.sentinel.detailsExpanded = !appState.sentinel.detailsExpanded;
      renderSentinelDetails(appState.sentinel.symbolState);
    });

    // Environment Status Pills
    dom.btnRefreshState.addEventListener("click", () => {
      sendIpc({ type: "get_state" });
      showToast("正在重新检测本地环境...", "info");
    });
    dom.pillClient.addEventListener("click", () => sendIpc({ type: "pick_exe_file" }));
    dom.pillDll.addEventListener("click", () => {
      if (!appState.dll_patched_in_game || !appState.dll_boot_ok || !appState.dll_mod_ok) {
        setLogDrawerOpen(true);
        appendLog("setup_pc", "正在同步客户端 DLL 注入...", "info");
        sendIpc({ type: "run_action", action: "setup_pc" });
      } else {
        showToast("Native DLL 注入状态正常，可直接启动游戏", "ok");
      }
    });
    dom.pillServer.addEventListener("click", () => {
      if (appState.server_running || appState.admin_running) {
        sendIpc({ type: "run_action", action: "open_web_gm" });
      } else {
        showToast("本地服务端将在「私服完整模式」启动游戏时自动拉起", "info");
      }
    });
    dom.pillBridge.addEventListener("click", () => sendIpc({ type: "toggle_hud" }));

    // Save Slots
    dom.btnRefreshSlots.addEventListener("click", () => {
      sendIpc({ type: "list_slots" });
      showToast("正在刷新存档槽位列表...", "info");
    });
    dom.btnActivateSlot.addEventListener("click", () => {
      const slotId = dom.slotSelect.value;
      if (!slotId) return;
      dom.btnActivateSlot.disabled = true;
      dom.btnActivateSlot.textContent = "切换中";
      sendIpc({
        type: "activate_slot",
        slot_id: slotId,
        player_id: appState.player_id || undefined
      });
    });

    // Ambient BGM Radio Card Controls
    dom.btnBgmToggle.addEventListener("click", () => {
      appState.settings.bgm_enabled = !appState.settings.bgm_enabled;
      persistSettings(true);
      syncBgmPlayback();
      if (appState.settings.bgm_enabled && shouldMuteBgmForGame()) {
        showToast("已开启氛围电台（当前游戏运行中自动静音，退出游戏后平滑恢复）", "info");
      }
    });
    dom.selBgmTrack.addEventListener("change", () => {
      const nextTrack = dom.selBgmTrack.value;
      if (!nextTrack) return;
      if (nextTrack.startsWith("ak:")) {
        bgmState.failedAkBgmIds.delete(nextTrack.slice(3));
      }
      appState.settings.bgm_track = nextTrack;
      appState.settings.bgm_enabled = true;
      persistSettings(true);
      renderBgmControls();
      syncBgmPlayback();
    });
    dom.rangeBgmVol.addEventListener("input", () => {
      const nextVol = clampNum(Number(dom.rangeBgmVol.value) / 100, 0, 1, 0.4);
      appState.settings.bgm_volume = Math.round(nextVol * 100) / 100;
      dom.valBgmVol.textContent = `${Math.round(nextVol * 100)}%`;
      applyLiveBgmVolume(nextVol);
      persistSettings(false);
    });
    dom.chkMuteBgmIngame.addEventListener("change", () => {
      appState.settings.mute_bgm_in_game = dom.chkMuteBgmIngame.checked;
      persistSettings(true);
      syncBgmPlayback();
    });
    dom.btnBgmImport.addEventListener("click", () => {
      sendIpc({ type: "pick_bgm_file", cmd: "pick_bgm_file" });
    });
    dom.btnBgmDelete.addEventListener("click", requestDeleteCustomBgm);

    // Quick Action Grid
    dom.btnQuickWebgm.addEventListener("click", () => {
      sendIpc({ type: "run_action", action: "open_web_gm" });
    });
    dom.btnQuickHud.addEventListener("click", () => sendIpc({ type: "toggle_hud" }));
    dom.btnQuickRail.addEventListener("click", () => sendIpc({ type: "toggle_rail" }));
    dom.btnQuickRestore.addEventListener("click", triggerRestoreConfirm);

    // Flagship Launch Game Button
    dom.btnLaunch.addEventListener("click", () => {
      if (appState.active_task) return;
      if (!appState.exe_exists && HAS_NATIVE_IPC) {
        showToast("请先选择 Arknights.exe 客户端路径", "warn");
        sendIpc({ type: "pick_exe_file" });
        return;
      }
      const s = appState.settings;
      appState.active_task = {
        task: "launch",
        percent: 8,
        label: `正在准备启动 (${s.mode})...`
      };
      renderTaskProgress();
      appendLog("launch", `发起启动指令 · 模式=${s.mode}`, "info");
      sendIpc({
        type: "launch_game",
        mode: s.mode,
        options: {
          disable_imgui: s.disable_imgui,
          no_battle_trainer: s.no_battle_trainer,
          no_admin: s.no_admin,
          keep_server: s.keep_server,
          auto_open_hud: s.auto_open_hud,
          auto_open_rail: s.auto_open_rail,
          auto_open_web_gm: s.auto_open_web_gm
        }
      });
    });

    // Studio 3-Tab Navigation
    dom.tabBtnOperators.addEventListener("click", () => setStudioTab("operators"));
    dom.tabBtnScenes.addEventListener("click", () => setStudioTab("scenes"));
    dom.tabBtnCustom.addEventListener("click", () => setStudioTab("custom"));

    // Studio Tab 1: Official Operators, Favorites Filter & Carousel Controls
    dom.btnStudioPickExe.addEventListener("click", () => sendIpc({ type: "pick_exe_file" }));
    dom.btnScenesPickExe.addEventListener("click", () => sendIpc({ type: "pick_exe_file" }));
    dom.btnSubtabSpine.addEventListener("click", () => setOpSubtab("spine"));
    dom.btnSubtabCharart.addEventListener("click", () => setOpSubtab("charart"));

    dom.btnOpFilterAll.addEventListener("click", () => {
      if (!opFavFilterOnly) return;
      opFavFilterOnly = false;
      opRenderLimit = 60;
      renderOperatorCatalog();
    });
    dom.btnOpFilterFav.addEventListener("click", () => {
      opFavFilterOnly = !opFavFilterOnly;
      opRenderLimit = 60;
      renderOperatorCatalog();
    });
    dom.chkRandomFavStart.addEventListener("change", () => {
      appState.settings.random_fav_on_start = dom.chkRandomFavStart.checked;
      persistSettings(true);
    });
    dom.selCarouselInterval.addEventListener("change", () => {
      const sec = clampNum(
        Math.round(Number(dom.selCarouselInterval.value) || 0),
        0,
        86400,
        0
      );
      appState.settings.carousel_interval_sec = sec;
      persistSettings(true);
      syncCarouselTimer();
      showToast(
        sec > 0 ? `已开启看板自动轮播（每 ${Math.round(sec / 60) || sec} ${sec >= 60 ? "分钟" : "秒"}）` : "已关闭看板自动轮播",
        "info"
      );
    });

    dom.inputOpSearch.addEventListener("input", () => {
      opSearchQuery = dom.inputOpSearch.value || "";
      opRenderLimit = 60;
      dom.btnClearOpSearch.classList.toggle("is-hidden", !opSearchQuery);
      renderOperatorCatalog();
    });
    dom.btnClearOpSearch.addEventListener("click", () => {
      opSearchQuery = "";
      dom.inputOpSearch.value = "";
      dom.btnClearOpSearch.classList.add("is-hidden");
      renderOperatorCatalog();
    });
    dom.btnRefreshCatalog.addEventListener("click", () => {
      appState.catalog.loaded = false;
      requestOfficialCatalog();
      showToast("正在重新扫描本地客户端资源...", "info");
    });
    dom.btnOpLoadMore.addEventListener("click", () => {
      opRenderLimit += 80;
      renderOperatorCatalog();
    });

    // Studio Tab 2: Official Scenes & Adaptive Glass Tone
    dom.glassToneSegmented.addEventListener("click", (e) => {
      const btn = e.target.closest(".glass-tone-btn");
      if (!btn || !btn.dataset.glassTone) return;
      previewHints.glassOverride = "";
      appState.settings.glass_tone = btn.dataset.glassTone;
      persistSettings(true);
      renderControlsFromSettings();
      renderVisualStage();
    });

    dom.inputSceneSearch.addEventListener("input", () => {
      sceneSearchQuery = dom.inputSceneSearch.value || "";
      dom.btnClearSceneSearch.classList.toggle("is-hidden", !sceneSearchQuery);
      renderSceneCatalog();
    });
    dom.btnClearSceneSearch.addEventListener("click", () => {
      sceneSearchQuery = "";
      dom.inputSceneSearch.value = "";
      dom.btnClearSceneSearch.classList.add("is-hidden");
      renderSceneCatalog();
    });

    // Studio Tab 3: Custom Media Pickers & Resets
    dom.btnPickHero.addEventListener("click", () =>
      sendIpc({ type: "pick_media_file", target: "hero" })
    );
    dom.btnPickBg.addEventListener("click", () =>
      sendIpc({ type: "pick_media_file", target: "bg" })
    );
    dom.btnResetHero.addEventListener("click", () => {
      appState.settings.custom_hero_url = "";
      appState.settings.hide_hero = false;
      if (hasOfficialVisualAccess()) {
        appState.settings.visual_mode = "ak_spine";
        appState.settings.ak_dynchar_id =
          appState.catalog.default_dynchar_id || DEFAULT_DYNCHAR_ID;
      } else {
        appState.settings.visual_mode = "builtin";
      }
      persistSettings(true);
      renderVisualStage();
      renderControlsFromSettings();
      renderMediaGalleries();
      renderOperatorCatalog();
      if (hasOfficialVisualAccess()) ensureOfficialVisualsLoaded();
      showToast("已恢复默认看板立绘", "info");
    });
    dom.btnResetBg.addEventListener("click", () => {
      appState.settings.custom_bg_url = "";
      appState.settings.custom_bg_kind = "";
      if (hasOfficialVisualAccess() && appState.settings.visual_mode !== "builtin") {
        appState.settings.ak_homebg_id =
          appState.catalog.default_homebg_id || DEFAULT_HOMEBG_ID;
      }
      persistSettings(true);
      renderVisualStage();
      renderMediaGalleries();
      renderSceneCatalog();
      if (hasOfficialVisualAccess()) ensureOfficialVisualsLoaded();
      showToast("已恢复默认背景壁纸", "info");
    });
    dom.btnOpenIllustDir.addEventListener("click", () => {
      sendIpc({ type: "run_action", action: "open_folder", folder: "custom_illusts" });
    });

    // Studio Sliders (instant 60fps preview + debounced save)
    dom.rangeHeroX.addEventListener("input", () => {
      appState.settings.hero_transform.x = Number(dom.rangeHeroX.value);
      dom.valHeroX.textContent = `${appState.settings.hero_transform.x}px`;
      applyHeroTransform();
      persistSettings(false);
    });
    dom.rangeHeroY.addEventListener("input", () => {
      appState.settings.hero_transform.y = Number(dom.rangeHeroY.value);
      dom.valHeroY.textContent = `${appState.settings.hero_transform.y}px`;
      applyHeroTransform();
      persistSettings(false);
    });
    dom.rangeHeroScale.addEventListener("input", () => {
      appState.settings.hero_transform.scale = Number(dom.rangeHeroScale.value) / 100;
      dom.valHeroScale.textContent = `${appState.settings.hero_transform.scale.toFixed(2)}x`;
      applyHeroTransform();
      persistSettings(false);
    });
    dom.rangeSpineSpeed.addEventListener("input", () => {
      appState.settings.spine_anim_speed = Number(dom.rangeSpineSpeed.value) / 100;
      dom.valSpineSpeed.textContent = `${appState.settings.spine_anim_speed.toFixed(2)}x`;
      if (spineStage) spineStage.setSpeed(appState.settings.spine_anim_speed);
      persistSettings(false);
    });
    dom.rangeVoiceVol.addEventListener("input", () => {
      appState.settings.voice_volume = Number(dom.rangeVoiceVol.value) / 100;
      dom.valVoiceVol.textContent = `${Math.round(appState.settings.voice_volume * 100)}%`;
      if (voicePlayer.audio) {
        voicePlayer.audio.volume = appState.settings.voice_volume;
      }
      persistSettings(false);
    });
    dom.rangeBgBlur.addEventListener("input", () => {
      appState.settings.bg_blur = Number(dom.rangeBgBlur.value);
      dom.valBgBlur.textContent = `${appState.settings.bg_blur}px`;
      const f = `blur(${appState.settings.bg_blur}px) brightness(${appState.settings.bg_brightness}%)`;
      dom.backdropImg.style.filter = f;
      dom.backdropVideo.style.filter = f;
      persistSettings(false);
    });
    dom.rangeBgBright.addEventListener("input", () => {
      appState.settings.bg_brightness = Number(dom.rangeBgBright.value);
      dom.valBgBright.textContent = `${appState.settings.bg_brightness}%`;
      const f = `blur(${appState.settings.bg_blur}px) brightness(${appState.settings.bg_brightness}%)`;
      dom.backdropImg.style.filter = f;
      dom.backdropVideo.style.filter = f;
      persistSettings(false);
    });
    dom.btnResetTransform.addEventListener("click", () => {
      appState.settings.hero_transform = { x: 0, y: 0, scale: 1, flip_x: false };
      appState.settings.spine_anim_speed = 1.0;
      appState.settings.bg_blur = 0;
      appState.settings.bg_brightness = 100;
      persistSettings(true);
      renderVisualStage();
      renderControlsFromSettings();
      showToast("已重置立绘位置、动画倍速与画面滤镜", "info");
    });

    // Studio Visual FX Toggles
    dom.chkFlipX.addEventListener("change", () => {
      appState.settings.hero_transform.flip_x = dom.chkFlipX.checked;
      applyHeroTransform();
      persistSettings(true);
    });
    dom.chkParallax.addEventListener("change", () => {
      appState.settings.parallax_enabled = dom.chkParallax.checked;
      persistSettings(true);
    });
    dom.chkParticles.addEventListener("change", () => {
      appState.settings.particles_enabled = dom.chkParticles.checked;
      persistSettings(true);
      renderVisualStage();
    });
    dom.chkHideHero.addEventListener("change", () => {
      appState.settings.hide_hero = dom.chkHideHero.checked;
      persistSettings(true);
      renderVisualStage();
      if (!appState.settings.hide_hero && isOfficialTerraActive()) {
        ensureOfficialVisualsLoaded();
      }
    });

    // Settings Panel Controls
    dom.btnPickExe.addEventListener("click", () => sendIpc({ type: "pick_exe_file" }));
    dom.btnShowConsole.addEventListener("click", () => sendIpc({ type: "show_console" }));
    dom.btnOpenCacheDir.addEventListener("click", () => {
      sendIpc({ type: "run_action", action: "open_folder", folder: "asset_cache" });
    });
    dom.btnClearCache.addEventListener("click", () => {
      sendIpc({ type: "ak_clear_cache" });
    });

    // Synced System Tray & Game Auto-Link Toggles (Settings modal <-> Control Drawer)
    const applyCloseToTray = (checked) => {
      appState.settings.close_to_tray = Boolean(checked);
      if (dom.chkCloseToTray) dom.chkCloseToTray.checked = appState.settings.close_to_tray;
      if (dom.chkDockCloseTray) dom.chkDockCloseTray.checked = appState.settings.close_to_tray;
      persistSettings(true);
    };
    dom.chkCloseToTray.addEventListener("change", () =>
      applyCloseToTray(dom.chkCloseToTray.checked)
    );
    dom.chkDockCloseTray.addEventListener("change", () =>
      applyCloseToTray(dom.chkDockCloseTray.checked)
    );

    const applyAutoCompanionGame = (checked) => {
      appState.settings.auto_companion_on_game = Boolean(checked);
      if (dom.chkAutoCompanionGame) {
        dom.chkAutoCompanionGame.checked = appState.settings.auto_companion_on_game;
      }
      if (dom.chkDockAutoCompanion) {
        dom.chkDockAutoCompanion.checked = appState.settings.auto_companion_on_game;
      }
      persistSettings(true);
    };
    dom.chkAutoCompanionGame.addEventListener("change", () =>
      applyAutoCompanionGame(dom.chkAutoCompanionGame.checked)
    );
    dom.chkDockAutoCompanion.addEventListener("change", () =>
      applyAutoCompanionGame(dom.chkDockAutoCompanion.checked)
    );

    const settingBindMap = [
      [dom.chkSidebarDefaultOpen, "sidebar_default_open"],
      [dom.chkDisableImgui, "disable_imgui"],
      [dom.chkNoTrainer, "no_battle_trainer"],
      [dom.chkAutoHud, "auto_open_hud"],
      [dom.chkAutoRail, "auto_open_rail"],
      [dom.chkAutoWebgm, "auto_open_web_gm"],
      [dom.chkKeepServer, "keep_server"]
    ];
    settingBindMap.forEach(([inputEl, key]) => {
      inputEl.addEventListener("change", () => {
        appState.settings[key] = inputEl.checked;
        persistSettings(true);
      });
    });

    // Maintenance Action Buttons
    dom.settingsPanel.addEventListener("click", (e) => {
      const btn = e.target.closest(".maint-btn");
      if (!btn || !btn.dataset.action) return;
      const action = btn.dataset.action;
      const folder = btn.dataset.folder;
      if (action === "open_folder") {
        sendIpc({ type: "run_action", action, folder });
        return;
      }
      setActivePanel("");
      setLogDrawerOpen(true);
      appendLog(action, `启动维护任务: ${ACTION_LABELS[action] || action}`, "info");
      sendIpc({ type: "run_action", action });
    });

    // Native File-Dropped Quick Choice Banner
    dom.btnDropAsHero.addEventListener("click", () => {
      if (pendingDropPath) {
        const payload = { type: "import_dropped_file", path: pendingDropPath, target: "hero" };
        if (pendingDropToken) payload.drop_token = pendingDropToken;
        sendIpc(payload);
      }
      pendingDropPath = "";
      pendingDropToken = "";
      dom.dropChoiceBar.classList.add("is-hidden");
    });
    dom.btnDropAsBg.addEventListener("click", () => {
      if (pendingDropPath) {
        const payload = { type: "import_dropped_file", path: pendingDropPath, target: "bg" };
        if (pendingDropToken) payload.drop_token = pendingDropToken;
        sendIpc(payload);
      }
      pendingDropPath = "";
      pendingDropToken = "";
      dom.dropChoiceBar.classList.add("is-hidden");
    });
    dom.btnDropCancel.addEventListener("click", () => {
      pendingDropPath = "";
      pendingDropToken = "";
      dom.dropChoiceBar.classList.add("is-hidden");
    });

    // Inbound IPC Event
    global.addEventListener("ak-launcher-msg", onLauncherMessage);

    // Resize canvases cleanly
    global.addEventListener("resize", () => {
      updatePreviewBodyClass();
      if (particleEngine) particleEngine.resize();
      if (spineStage) spineStage.resize();
    });
  }

  function updatePreviewBodyClass() {
    const isDesktopTab = global.innerWidth > 1136 || global.innerHeight > 656;
    document.body.classList.toggle(
      "browser-preview-stage",
      !HAS_NATIVE_IPC && (previewHints.previewStage || isDesktopTab)
    );
  }

  function applyQueryPreviewHints() {
    if (HAS_NATIVE_IPC) return;
    try {
      const params = new URLSearchParams(global.location.search || "");
      if (params.get("preview") === "1") {
        previewHints.previewStage = true;
        updatePreviewBodyClass();
      }

      const glass = params.get("glass");
      if (glass === "light" || glass === "dark") {
        previewHints.glassOverride = glass;
        mockStore.settings.glass_tone = glass;
        appState.settings.glass_tone = glass;
      }

      if (params.get("no_client") === "1") {
        previewHints.noClient = true;
        mockStore.exe_path = "";
        mockStore.exe_exists = false;
        mockStore.ak_client_assets_ready = false;
        mockStore.settings.visual_mode = "builtin";
      }

      const spineBaseRaw = params.get("spine_base");
      const spineBase = spineBaseRaw ? sanitizeLocalMediaUrl(spineBaseRaw) : "";
      if (spineBase) {
        previewHints.spineBase = spineBase;
        mockStore.ak_client_assets_ready = true;
        mockStore.settings.visual_mode = "ak_spine";
        appState.settings.visual_mode = "ak_spine";
      }

      const homebgUrlRaw = params.get("homebg_url");
      const homebgUrl = homebgUrlRaw ? sanitizeLocalMediaUrl(homebgUrlRaw) : "";
      if (homebgUrl) {
        previewHints.homebgUrl = homebgUrl;
        mockStore.ak_client_assets_ready = true;
        if (!params.get("theme")) {
          mockStore.settings.visual_mode = spineBase ? "ak_spine" : "ak_static";
          appState.settings.visual_mode = mockStore.settings.visual_mode;
        }
      }

      const voiceBaseRaw = params.get("voice_base");
      const voiceBase = voiceBaseRaw ? sanitizeLocalMediaUrl(voiceBaseRaw) : "";
      if (voiceBase) {
        previewHints.voiceBase = voiceBase;
      }

      const theme = params.get("theme");
      if (theme && THEMES.map[theme]) {
        mockStore.settings.theme = theme;
        appState.settings.theme = theme;
        if (!spineBase) {
          mockStore.settings.visual_mode = "builtin";
          appState.settings.visual_mode = "builtin";
        }
      }

      const tabRaw = params.get("tab");
      const tab = tabRaw === "official" ? "operators" : tabRaw;
      if (tab === "operators" || tab === "scenes" || tab === "custom") {
        setStudioTab(tab);
      }

      const panel = params.get("panel");
      if (panel === "studio" || panel === "settings" || panel === "dock") {
        previewHints.panelParam = panel;
        setActivePanel(panel, true);
      }

      if (params.get("pure") === "1") {
        previewHints.pureParam = true;
        setPureMode(true);
      }

      if (params.get("mock_candidates") === "1") {
        previewHints.mockCandidates = true;
      }

      if (params.get("logs") === "1") {
        appendLog("launch", "已检测到 Bilibili PC 客户端 (Arknights.exe)", "info");
        appendLog("launch", "ak_bootstrap.dll & ak_mod.dll 校验通过 (SHA-256 匹配)", "ok");
        appendLog("launch", "本地服务端 :8443 与 Web GM :8444 监听就绪", "ok");
        setLogDrawerOpen(true);
      }
    } catch (_) {
      // ignore invalid query strings
    }
  }

  /* ==========================================================================
   * Bootstrap
   * ========================================================================== */
  function cacheDom() {
    const ids = [
      "launcher-viewport",
      "backdrop-gradient",
      "backdrop-img",
      "backdrop-video",
      "particles-canvas",
      "hero-popout-layer",
      "spineCanvas",
      "hero-parallax-box",
      "hero-user-box",
      "hero-img",
      "hero-fallback-aura",
      "fallback-theme-en",
      "hero-poke-zone",
      "stage-fx-layer",
      "stage-loading-pill",
      "stage-loading-text",
      "stage-transform-hud",
      "stage-transform-hud-text",
      "topbar-drag",
      "topbar-status-dot",
      "btn-open-studio",
      "btn-toggle-dock",
      "dock-live-dot",
      "btn-topbar-bgm",
      "btn-pure-mode",
      "btn-open-settings",
      "btn-win-min",
      "btn-win-close",
      "client-unlock-banner",
      "btn-unlock-pick-exe",
      "btn-unlock-dismiss",
      "op-mode-badge",
      "op-name",
      "op-skin-badge",
      "btn-fav-current",
      "btn-random-hero",
      "btn-play-voice",
      "voice-btn-label",
      "btn-voice-lang",
      "btn-voice-mute",
      "icon-vol-on",
      "icon-vol-off",
      "btn-switch-operator",
      "quote-pill",
      "quote-theme-tag",
      "quote-text",
      "theme-dots-pill",
      "status-dot",
      "status-label",
      "progress-track-wrap",
      "progress-fill",
      "progress-pct",
      "btn-toggle-log",
      "log-count-badge",
      "stage-launch-cluster",
      "btn-mini-mode-native",
      "btn-mini-mode-standalone",
      "log-drawer",
      "log-task-badge",
      "btn-clear-log",
      "btn-close-log",
      "log-list",
      "command-deck",
      "btn-close-dock",
      "btn-mode-native",
      "btn-mode-standalone",
      "mode-desc",
      "btn-refresh-state",
      "pill-client",
      "dot-client",
      "env-client-val",
      "pill-dll",
      "dot-dll",
      "env-dll-val",
      "pill-server",
      "dot-server",
      "env-server-val",
      "pill-bridge",
      "dot-bridge",
      "env-bridge-val",
      "sentinel-card",
      "sentinel-status-pill",
      "sentinel-ver-dot",
      "sentinel-ver-badge",
      "sentinel-ver-main",
      "sentinel-ver-sub",
      "sentinel-sym-dot",
      "sentinel-sym-badge",
      "sentinel-sym-main",
      "sentinel-sym-sub",
      "sentinel-alert-box",
      "sentinel-alert-text",
      "sentinel-details-wrap",
      "btn-toggle-sentinel-details",
      "sentinel-details-chevron",
      "sentinel-details-summary",
      "sentinel-details-body",
      "btn-check-version",
      "btn-sync-gamedata",
      "btn-verify-symbols",
      "slot-player-badge",
      "btn-refresh-slots",
      "slot-select",
      "btn-activate-slot",
      "bgm-card",
      "bgm-status-badge",
      "btn-bgm-import",
      "btn-bgm-delete",
      "btn-bgm-toggle",
      "icon-bgm-play",
      "icon-bgm-pause",
      "sel-bgm-track",
      "range-bgm-vol",
      "val-bgm-vol",
      "chk-mute-bgm-ingame",
      "btn-quick-webgm",
      "btn-quick-hud",
      "btn-quick-rail",
      "btn-quick-restore",
      "restore-btn-label",
      "btn-dock-log",
      "chk-dock-close-tray",
      "chk-dock-auto-companion",
      "btn-dock-quit",
      "btn-launch",
      "cta-main-label",
      "cta-sub-label",
      "cta-badge",
      "panel-scrim",
      "studio-panel",
      "btn-close-studio",
      "tab-btn-operators",
      "tab-count-operators",
      "tab-btn-scenes",
      "tab-count-scenes",
      "tab-btn-custom",
      "chk-random-fav-start",
      "sel-carousel-interval",
      "studio-pane-operators",
      "studio-client-onboard",
      "btn-studio-pick-exe",
      "op-catalog-controls",
      "btn-subtab-spine",
      "count-spine-badge",
      "btn-subtab-charart",
      "count-charart-badge",
      "btn-op-filter-all",
      "btn-op-filter-fav",
      "btn-studio-random-op",
      "input-op-search",
      "btn-clear-op-search",
      "op-search-meta",
      "btn-refresh-catalog",
      "charart-variant-bar",
      "charart-variant-title",
      "charart-variants-list",
      "operator-catalog-grid",
      "btn-op-load-more",
      "studio-pane-scenes",
      "glass-tone-segmented",
      "scenes-client-onboard",
      "btn-scenes-pick-exe",
      "scene-catalog-controls",
      "input-scene-search",
      "btn-clear-scene-search",
      "scene-search-meta",
      "scene-catalog-grid",
      "studio-pane-custom",
      "theme-cards-grid",
      "btn-pick-hero",
      "btn-pick-bg",
      "btn-reset-hero",
      "btn-reset-bg",
      "custom-media-block",
      "custom-media-grid",
      "btn-open-illust-dir",
      "illust-gallery-grid",
      "btn-reset-transform",
      "range-hero-x",
      "val-hero-x",
      "range-hero-y",
      "val-hero-y",
      "range-hero-scale",
      "val-hero-scale",
      "range-spine-speed",
      "val-spine-speed",
      "range-voice-vol",
      "val-voice-vol",
      "range-bg-blur",
      "val-bg-blur",
      "range-bg-bright",
      "val-bg-bright",
      "chk-flip-x",
      "chk-parallax",
      "chk-particles",
      "chk-hide-hero",
      "settings-panel",
      "btn-close-settings",
      "settings-client-badge",
      "settings-exe-path",
      "btn-pick-exe",
      "cache-size-badge",
      "btn-open-cache-dir",
      "btn-clear-cache",
      "chk-close-to-tray",
      "chk-auto-companion-game",
      "btn-quit-app",
      "chk-sidebar-default-open",
      "chk-disable-imgui",
      "chk-no-trainer",
      "chk-auto-hud",
      "chk-auto-rail",
      "chk-auto-webgm",
      "chk-keep-server",
      "btn-show-console",
      "drop-overlay",
      "drop-choice-bar",
      "drop-choice-name",
      "btn-drop-as-hero",
      "btn-drop-as-bg",
      "btn-drop-cancel",
      "btn-exit-pure",
      "toast-stack"
    ];

    ids.forEach((id) => {
      const camel = id.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      dom[camel] = $(id);
    });
    dom.viewport = dom.launcherViewport;
  }

  function start() {
    cacheDom();
    updatePreviewBodyClass();
    buildThemeCards();
    setupVoiceAudio();
    setupBgmAudio();

    if (PARTICLES && dom.particlesCanvas) {
      particleEngine = new PARTICLES.LauncherParticles(dom.particlesCanvas);
    }
    if (SPINE_MOD && dom.spineCanvas) {
      try {
        spineStage = new SPINE_MOD.SpineStage(dom.spineCanvas);
      } catch (err) {
        spineStage = null;
        appendLog("spine", `Spine WebGL 初始化失败: ${String(err)}`, "warn");
      }
    }

    bindEvents();
    setupHeroStageGestures();
    setupParallax();
    setupDragAndDrop();
    applyQueryPreviewHints();
    syncPureModeAccessibility();
    renderAll();
    renderLogList();

    sendIpc({ type: "get_state" });
    sendIpc({ type: "list_slots" });
    sendIpc({ type: "list_bgm_tracks", cmd: "list_bgm_tracks" });

    if (HAS_NATIVE_IPC) {
      global.setInterval(() => {
        if (!appState.active_task) {
          sendIpc({ type: "get_state" });
        }
      }, 8000);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})(window);
