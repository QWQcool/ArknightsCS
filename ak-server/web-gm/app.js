/* ArknightsCS Web GM SPA — 100% Offline, Vanilla JS */
(function () {
  "use strict";

  const state = {
    playerId: "",
    status: null,
    rlv2: null,
    trainer: null,
    specialOps: null,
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
    studioActiveStoryId: "",
    studioSelectedSceneIdx: 0,
    studioChars: [],
    studioChar: null,
    studioIllustList: [],
    studioLevels: [],
    studioLevel: null,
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

  const TRAINER_TOGGLES = [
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

  const SPECIAL_OP_GROUP_TITLES = {
    elite_6star: "6★ 精英干员（肉鸽限定）",
    elite_5star: "5★ 精英干员",
    special_npc: "特殊 NPC / 联动干员",
    reserve: "3★ / 4★ 预备干员",
  };

  function $(id) {
    return document.getElementById(id);
  }

  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function toast(msg, kind = "ok") {
    const container = $("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${kind}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  async function api(path, opts = {}) {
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
      const detail = data.detail || data.error || `HTTP ${resp.status}`;
      throw new Error(detail);
    }
    return data;
  }

  function qp(params) {
    const sp = new URLSearchParams();
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
    });
    const s = sp.toString();
    return s ? `?${s}` : "";
  }

  function fmtTime(ts) {
    if (!ts) return "--";
    const d = new Date(ts * 1000);
    return d.toLocaleString("zh-CN", { hour12: false });
  }

  // -------------------------------------------------------------------------
  // Tab Switching
  // -------------------------------------------------------------------------
  function initTabs() {
    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
        document.querySelectorAll(".tab-panel").forEach((p) => {
          p.classList.toggle("active", p.id === `tab-${target}`);
        });
        if (target === "relics") {
          loadPresets();
          searchCatalog();
        } else if (target === "snapshots") {
          loadSnapshots();
        } else if (target === "special-ops" && !state.specialOps) {
          loadSpecialOps();
        } else if (target === "trainer") {
          loadTrainer();
          loadImportBackups();
        } else if (target === "rlv2-build") {
          loadRlv2Endings();
        } else if (target === "gacha-sandbox") {
          loadGachaPools();
          loadSandboxState();
          loadSandboxSnapshots();
        } else if (target === "slots-illusts") {
          loadSlots();
          loadIllustsState();
        } else if (target === "mod-sandbox") {
          loadModSandboxAll();
        } else if (target === "studio") {
          loadStudioAll();
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // Status, Config & Player Picker
  // -------------------------------------------------------------------------
  async function loadStatus() {
    const data = await api("/api/admin/status");
    state.status = data;

    $("pill-game-port").textContent = `GAME :${data.game_port}`;
    $("pill-admin-port").textContent = `ADMIN :${data.admin_port}`;
    $("pill-trainer-cnt").textContent = `修改器 ${data.trainer_enabled_count} 项`;
    $("ov-trainer-cnt").textContent = `${data.trainer_enabled_count} 项开启`;

    const sel = $("player-select");
    const players = data.players && data.players.length ? data.players : [data.default_player || "default"];
    if (!state.playerId || !players.includes(state.playerId)) {
      state.playerId = data.default_player || players[0];
    }
    sel.innerHTML = players
      .map((p) => `<option value="${esc(p)}" ${p === state.playerId ? "selected" : ""}>${esc(p)}</option>`)
      .join("");

    const cfg = data.config || {};
    $("cfg-auto-sl").checked = Boolean(cfg.auto_sl);
    $("cfg-special-ops").checked = cfg.include_special_ops_in_box !== false;
    $("cfg-faketime").value = cfg.faketime != null ? cfg.faketime : -1;
    $("cfg-crisis-season").value = cfg.crisis_v2_season || "";
    $("cfg-tower-season").value = cfg.tower_season || "";
    syncSeasonDropdowns();
    updateAutoSlBadge(Boolean(cfg.auto_sl));
  }

  function normalizeSeasonItems(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((it) => {
        if (typeof it === "string") return { id: it, label: it };
        if (it && typeof it === "object") {
          const id = it.id || it.season_id || it.value || "";
          const name = it.name || it.label || it.title || "";
          return { id, label: name && name !== id ? `${name} (${id})` : id };
        }
        return null;
      })
      .filter((x) => x && x.id);
  }

  function syncSeasonDropdowns() {
    const crisisSel = $("cfg-crisis-season-select");
    const towerSel = $("cfg-tower-season-select");
    const crisisVal = $("cfg-crisis-season").value.trim();
    const towerVal = $("cfg-tower-season").value.trim();
    if (crisisSel) {
      crisisSel.value = [...crisisSel.options].some((o) => o.value === crisisVal) ? crisisVal : "";
    }
    if (towerSel) {
      towerSel.value = [...towerSel.options].some((o) => o.value === towerVal) ? towerVal : "";
    }
  }

  async function loadSeasons() {
    try {
      const data = await api("/api/admin/seasons");
      state.seasons = data;
      const crisisList = normalizeSeasonItems(data.crisis_v2_seasons || data.crisis_v2 || data.crisis || []);
      const towerList = normalizeSeasonItems(data.tower_seasons || data.tower || []);

      const crisisSel = $("cfg-crisis-season-select");
      const towerSel = $("cfg-tower-season-select");
      if (crisisSel) {
        crisisSel.innerHTML =
          '<option value="">(选择赛季...)</option>' +
          crisisList.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join("");
      }
      if (towerSel) {
        towerSel.innerHTML =
          '<option value="">(留空自动最新)</option>' +
          towerList.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join("");
      }
      syncSeasonDropdowns();
    } catch (e) {
      // Non-fatal if seasons list endpoint is unavailable during partial rollout
    }
  }

  async function quickUnlockStages() {
    try {
      const res = await api("/api/admin/player/unlock-stages", {
        method: "POST",
        body: { player_id: state.playerId, prefix: "" },
      });
      const cnt = res.unlocked_count ?? res.count ?? res.stages_unlocked ?? "";
      toast(cnt !== "" ? `已全关卡三星解锁（共 ${cnt} 关）` : "已执行全关卡三星解锁", "ok");
    } catch (e) {
      toast(`解锁关卡失败: ${e.message}`, "err");
    }
  }

  async function quickMaxCurrencies() {
    try {
      await api("/api/admin/player/currencies", {
        method: "POST",
        body: {
          player_id: state.playerId,
          diamond_shard: 999999,
          gacha_ticket: 999,
          ten_gacha_ticket: 99,
          android_diamond: 9999,
          gold: 99999999,
        },
      });
      toast("已发放无限抽卡与养成货币", "ok");
    } catch (e) {
      toast(`发放货币失败: ${e.message}`, "err");
    }
  }

  function updateAutoSlBadge(enabled) {
    const badge = $("sl-auto-status");
    badge.textContent = `自动 SL: ${enabled ? "开" : "关"}`;
    badge.className = enabled ? "tag tag-emerald" : "tag";
  }

  async function saveConfig() {
    try {
      const payload = {
        auto_sl: $("cfg-auto-sl").checked,
        include_special_ops_in_box: $("cfg-special-ops").checked,
        faketime: parseInt($("cfg-faketime").value, 10) || -1,
        crisis_v2_season: $("cfg-crisis-season").value.trim(),
        tower_season: $("cfg-tower-season").value.trim() || null,
      };
      const res = await api("/api/admin/config", { method: "POST", body: payload });
      updateAutoSlBadge(Boolean(res.config.auto_sl));
      syncSeasonDropdowns();
      toast("全局配置已保存并热重载", "ok");
    } catch (e) {
      toast(`保存配置失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Roguelike State & Builder
  // -------------------------------------------------------------------------
  async function loadRlv2State() {
    const data = await api(`/api/admin/rlv2/state${qp({ player_id: state.playerId })}`);
    state.rlv2 = data;
    renderRlv2State(data);
  }

  function renderRlv2State(r) {
    const active = Boolean(r && r.active);
    $("rlv2-inactive-banner").classList.toggle("hidden", active);

    $("ov-run-theme").textContent = active ? `${r.theme_name} (${r.theme})` : "未开局";
    $("ov-run-meta").textContent = active
      ? `模式 ${r.mode} · 难度 N${r.modeGrade} · 状态 ${r.state}`
      : `玩家 ${r.player_id} 当前无进行中肉鸽`;
    $("ov-gold").textContent = r.gold || 0;
    $("ov-hope").textContent = r.hope || 0;
    $("ov-hp-meta").textContent = `生命 ${r.hp_current || 0}/${r.hp_max || 0} · 护盾 ${r.shield || 0}`;
    $("ov-relics").textContent = (r.relics || []).length;
    $("ov-chars").textContent = (r.troop_chars || []).length;
    $("ov-zone-meta").textContent = `层数 Z${r.zone || 0} · 编制 ${r.capacity || 0} · 等级 Lv.${r.level || 1}`;

    $("build-theme-badge").textContent = active ? `${r.theme} / N${r.modeGrade}` : "NO RUN";

    if (active) {
      $("prop-gold").value = r.gold;
      $("prop-hope").value = r.hope;
      $("prop-hp-cur").value = r.hp_current;
      $("prop-hp-max").value = r.hp_max;
      $("prop-shield").value = r.shield;
      $("prop-capacity").value = r.capacity;
      $("prop-level").value = r.level;
      $("prop-exp").value = r.exp;
      $("prop-grade").value = r.modeGrade;

      const ms = r.module_summary || {};
      $("mod-dice").value = ms.dice != null ? ms.dice : "";
      $("mod-sanity").value = ms.sanity != null ? ms.sanity : "";
      $("mod-anti-inter").value = ms.anti_interference != null ? ms.anti_interference : "";
      $("mod-chaos").value = ms.chaos != null ? ms.chaos : "";
      $("mod-fragment").value = ms.fragment_count != null ? ms.fragment_count : "";
      $("mod-inspiration").value = ms.inspiration != null ? ms.inspiration : "";
      $("mod-copper").value = ms.copper_refresh != null ? ms.copper_refresh : "";
      $("mod-ap").value = ms.action_point != null ? ms.action_point : "";
      $("mod-summary-raw").textContent = `当前模块摘要: ${JSON.stringify(ms)}`;

      if (r.theme && state.relicTheme !== r.theme) {
        state.relicTheme = r.theme;
        $("relic-theme-select").value = r.theme;
      }
    } else {
      $("mod-summary-raw").textContent = "当前模块摘要: --";
    }

    renderSquadTable(r.troop_chars || []);
    renderOwnedRelics(r.relics || []);
    const activeTheme = (r && r.theme) || state.relicTheme || "rogue_5";
    if (activeTheme !== state.endingsTheme) {
      const buildPanel = $("tab-rlv2-build");
      if (buildPanel && buildPanel.classList.contains("active")) {
        loadRlv2Endings(activeTheme);
      }
    }
  }

  function renderSquadTable(chars) {
    const tbody = $("rlv2-squad-tbody");
    if (!chars.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">当前肉鸽小队为空</td></tr>';
      return;
    }
    tbody.innerHTML = chars
      .map(
        (c) => `
      <tr>
        <td class="mono">${esc(c.inst_id)}</td>
        <td><strong>${esc(c.name)}</strong> <span class="muted mono">${esc(c.char_id)}</span></td>
        <td>${esc(c.profession_cn || c.profession)}</td>
        <td class="mono">精${c.evolve} Lv.${c.level}</td>
        <td><span class="tag ${c.type === "FREE" ? "tag-emerald" : ""}">${esc(c.type)}</span></td>
        <td>
          <button class="btn btn-rose btn-sm" data-remove-inst="${esc(c.inst_id)}">移出</button>
        </td>
      </tr>`
      )
      .join("");

    tbody.querySelectorAll("[data-remove-inst]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api("/api/admin/rlv2/troop", {
            method: "POST",
            body: { player_id: state.playerId, action: "remove_char", inst_id: btn.dataset.removeInst },
          });
          renderRlv2State(res.state);
          toast(`已移出干员 #${btn.dataset.removeInst}`, "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });
  }

  async function applyProperties(overrideBody) {
    try {
      const body = overrideBody || {
        player_id: state.playerId,
        gold: parseInt($("prop-gold").value, 10),
        hope: parseInt($("prop-hope").value, 10),
        hp_current: parseInt($("prop-hp-cur").value, 10),
        hp_max: parseInt($("prop-hp-max").value, 10),
        shield: parseInt($("prop-shield").value, 10),
        capacity: parseInt($("prop-capacity").value, 10),
        level: parseInt($("prop-level").value, 10),
        exp: parseInt($("prop-exp").value, 10),
        mode_grade: parseInt($("prop-grade").value, 10),
      };
      // Drop NaN fields
      Object.keys(body).forEach((k) => {
        if (typeof body[k] === "number" && Number.isNaN(body[k])) delete body[k];
      });
      body.player_id = state.playerId;
      const updated = await api("/api/admin/rlv2/property", { method: "POST", body });
      state.rlv2 = updated;
      renderRlv2State(updated);
      toast("肉鸽属性已更新", "ok");
    } catch (e) {
      toast(`修改失败: ${e.message}`, "err");
    }
  }

  async function applyModuleProperties() {
    const body = { player_id: state.playerId };
    const map = [
      ["dice", "mod-dice"],
      ["sanity", "mod-sanity"],
      ["anti_interference", "mod-anti-inter"],
      ["chaos", "mod-chaos"],
      ["fragment_count", "mod-fragment"],
      ["inspiration", "mod-inspiration"],
      ["copper_refresh", "mod-copper"],
      ["action_point", "mod-ap"],
    ];
    map.forEach(([key, elId]) => {
      const v = $(elId).value.trim();
      if (v !== "") body[key] = parseInt(v, 10);
    });
    if (Object.keys(body).length <= 1) {
      toast("请至少填写一项主题机制数值", "err");
      return;
    }
    await applyProperties(body);
  }

  async function maxAllSquad() {
    try {
      const res = await api("/api/admin/rlv2/troop", {
        method: "POST",
        body: { player_id: state.playerId, action: "max_all" },
      });
      renderRlv2State(res.state);
      toast(`已升级 ${res.upgraded} 名干员至精二满级专三满模组`, "ok");
    } catch (e) {
      toast(e.message, "err");
    }
  }

  async function grantTickets() {
    try {
      const res = await api("/api/admin/rlv2/tickets", {
        method: "POST",
        body: {
          player_id: state.playerId,
          action: "grant",
          profession: $("ticket-prof").value,
          count: parseInt($("ticket-count").value, 10) || 1,
          sp: $("ticket-sp").checked,
          free: $("ticket-free").checked,
          push_pending: $("ticket-pending").checked,
        },
      });
      renderRlv2State(res.state);
      toast(`已发放 ${res.granted_ticket_ids.length} 张招募券 (${res.ticket_item_id})`, "ok");
    } catch (e) {
      toast(e.message, "err");
    }
  }

  async function freeShopRefresh() {
    try {
      const res = await api("/api/admin/rlv2/tickets", {
        method: "POST",
        body: { player_id: state.playerId, action: "free_shop_refresh", discount: 0.0 },
      });
      renderRlv2State(res.state);
      toast(`商店已刷新（${res.goods_count} 件商品，0 锭特惠）`, "ok");
    } catch (e) {
      toast(e.message, "err");
    }
  }

  async function loadRlv2Endings(themeOverride) {
    const theme = themeOverride || (state.rlv2 && state.rlv2.theme) || state.relicTheme || "rogue_5";
    const badge = $("rlv2-endings-theme");
    const grid = $("rlv2-endings-grid");
    if (!grid) return;
    if (badge) badge.textContent = theme;
    try {
      const data = await api(`/api/admin/rlv2/endings${qp({ theme })}`);
      state.endingsTheme = theme;
      const endings = data.endings || data.items || [];
      if (!endings.length) {
        grid.innerHTML = '<div class="empty-cell">当前主题暂无可锁定的隐藏结局</div>';
        return;
      }
      grid.innerHTML = endings
        .map((ed) => {
          const eid = ed.ending_id || ed.id || "";
          const triggers = ed.trigger_relics || ed.relic_ids || ed.relics || [];
          const triggerChips = triggers
            .map((t) => {
              const label = typeof t === "string" ? t : (t.name || t.id || "");
              return `<span class="chip">${esc(label)}</span>`;
            })
            .join("");
          return `
          <div class="ending-card">
            <div>
              <div class="item-title">
                <h3>${esc(ed.name || eid)}</h3>
                <span class="tag mono">${esc(eid)}</span>
              </div>
              <p class="preset-desc">${esc(ed.desc || ed.usage || "")}</p>
              ${triggerChips ? `<div class="chip-list">${triggerChips}</div>` : ""}
            </div>
            <button class="btn btn-amber btn-sm" data-lock-ending="${esc(eid)}">锁定此结局</button>
          </div>`;
        })
        .join("");

      grid.querySelectorAll("[data-lock-ending]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const grantTriggers = Boolean($("ending-grant-triggers") && $("ending-grant-triggers").checked);
            const res = await api("/api/admin/rlv2/ending", {
              method: "POST",
              body: {
                player_id: state.playerId,
                ending_id: btn.dataset.lockEnding,
                grant_trigger_relics: grantTriggers,
              },
            });
            if (res.state) {
              renderRlv2State(res.state);
            } else {
              await loadRlv2State();
            }
            toast(`已锁定结局: ${btn.dataset.lockEnding}`, "ok");
          } catch (e) {
            toast(`锁定结局失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      grid.innerHTML = `<div class="empty-cell">加载结局失败: ${esc(e.message)}</div>`;
    }
  }

  // -------------------------------------------------------------------------
  // Relics, Presets & Catalog
  // -------------------------------------------------------------------------
  async function loadPresets() {
    const theme = $("relic-theme-select").value;
    try {
      const data = await api(`/api/admin/rlv2/presets${qp({ theme })}`);
      const grid = $("preset-grid");
      grid.innerHTML = (data.presets || [])
        .map(
          (p) => `
        <div class="preset-card">
          <div>
            <h3>${esc(p.name)}</h3>
            <p class="preset-desc">${esc(p.desc)}</p>
            <div class="chip-list">
              ${(p.relics || []).map((r) => `<span class="chip" title="${esc(r.usage)}">${esc(r.name)}</span>`).join("")}
            </div>
          </div>
          <button class="btn btn-amber btn-sm" data-apply-preset="${esc(p.id)}">一键装备 (${p.relic_ids.length} 件)</button>
        </div>`
        )
        .join("");

      grid.querySelectorAll("[data-apply-preset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api("/api/admin/rlv2/relics", {
              method: "POST",
              body: { player_id: state.playerId, action: "apply_preset", preset_id: btn.dataset.applyPreset },
            });
            renderRlv2State(res.state);
            toast(`套装已装备，新增 ${res.added.length} 件藏品`, "ok");
          } catch (e) {
            toast(e.message, "err");
          }
        });
      });
    } catch (e) {
      toast(`加载套装失败: ${e.message}`, "err");
    }
    loadCustomPresets();
  }

  async function loadCustomPresets() {
    const theme = $("relic-theme-select").value;
    const grid = $("custom-preset-grid");
    const cnt = $("custom-presets-cnt");
    if (!grid) return;
    try {
      const data = await api(`/api/admin/rlv2/custom-presets${qp({ theme })}`);
      const presets = data.presets || data.items || [];
      if (cnt) cnt.textContent = `${presets.length} 套`;
      if (!presets.length) {
        grid.innerHTML = '<div class="empty-cell">当前主题暂无自定义藏品预设</div>';
        return;
      }
      grid.innerHTML = presets
        .map((p) => {
          const pid = p.id || p.preset_id || "";
          const rids = p.relic_ids || [];
          const chips = (p.relics || rids)
            .slice(0, 12)
            .map((r) => `<span class="chip">${esc(typeof r === "string" ? r : (r.name || r.id))}</span>`)
            .join("");
          return `
          <div class="preset-card">
            <div>
              <div class="item-title">
                <h3>${esc(p.name || pid)}</h3>
                <span class="tag">${esc(p.theme || theme)}</span>
              </div>
              <p class="preset-desc">${esc(p.desc || `${rids.length} 件藏品`)}</p>
              <div class="chip-list">${chips}</div>
            </div>
            <div class="inline-group">
              <button class="btn btn-cyan btn-sm" data-apply-custom-preset="${esc(pid)}">应用</button>
              <button class="btn btn-rose btn-sm" data-del-custom-preset="${esc(pid)}">删除</button>
            </div>
          </div>`;
        })
        .join("");

      grid.querySelectorAll("[data-apply-custom-preset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api(
              `/api/admin/rlv2/custom-presets/${encodeURIComponent(btn.dataset.applyCustomPreset)}/apply`,
              { method: "POST", body: { player_id: state.playerId } }
            );
            if (res.state) {
              renderRlv2State(res.state);
            } else {
              await loadRlv2State();
            }
            const addedLen = Array.isArray(res.added) ? res.added.length : null;
            toast(addedLen !== null ? `已应用自定义预设，新增 ${addedLen} 件藏品` : "已应用自定义预设", "ok");
          } catch (e) {
            toast(`应用预设失败: ${e.message}`, "err");
          }
        });
      });

      grid.querySelectorAll("[data-del-custom-preset]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api(
              `/api/admin/rlv2/custom-presets/${encodeURIComponent(btn.dataset.delCustomPreset)}`,
              { method: "DELETE" }
            );
            toast("自定义预设已删除", "ok");
            loadCustomPresets();
          } catch (e) {
            toast(`删除预设失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      grid.innerHTML = `<div class="empty-cell">加载自定义预设失败: ${esc(e.message)}</div>`;
    }
  }

  async function saveCurrentAsCustomPreset() {
    const name = $("custom-preset-name").value.trim();
    const desc = $("custom-preset-desc").value.trim();
    const theme = $("relic-theme-select").value;
    if (!name) {
      toast("请输入自定义预设名称", "err");
      return;
    }
    const owned = (state.rlv2 && state.rlv2.relics) || [];
    const seen = new Set();
    const relicIds = [];
    owned.forEach((r) => {
      if (r && r.id && !seen.has(r.id)) {
        seen.add(r.id);
        relicIds.push(r.id);
      }
    });
    if (!relicIds.length) {
      toast("当前对局尚未持有任何藏品", "err");
      return;
    }
    try {
      await api("/api/admin/rlv2/custom-presets", {
        method: "POST",
        body: { name, theme, relic_ids: relicIds, desc },
      });
      $("custom-preset-name").value = "";
      $("custom-preset-desc").value = "";
      toast(`已保存自定义预设 "${name}"（${relicIds.length} 件）`, "ok");
      loadCustomPresets();
    } catch (e) {
      toast(`保存预设失败: ${e.message}`, "err");
    }
  }

  async function searchCatalog() {
    const theme = $("relic-theme-select").value;
    const q = $("catalog-search-input").value.trim();
    const kind = $("catalog-kind-select").value;
    try {
      const data = await api(`/api/admin/rlv2/catalog${qp({ theme, q, kind, limit: 80 })}`);
      $("catalog-total-tag").textContent = `${data.total} 条匹配（显示 ${data.items.length}）`;
      const list = $("catalog-list");
      if (!data.items.length) {
        list.innerHTML = '<div class="empty-cell">未找到匹配的藏品或道具</div>';
        return;
      }
      list.innerHTML = data.items
        .map(
          (it) => `
        <div class="item-row">
          <div class="item-row-main">
            <div class="item-title">
              <span>${esc(it.name || it.id)}</span>
              <span class="tag">${esc(it.type)}</span>
              <span class="muted mono" style="font-size:11px">${esc(it.id)}</span>
            </div>
            <div class="item-sub">${esc(it.usage || it.desc || "")}</div>
          </div>
          <button class="btn btn-cyan btn-sm" data-add-relic="${esc(it.id)}">+ 添加</button>
        </div>`
        )
        .join("");

      list.querySelectorAll("[data-add-relic]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api("/api/admin/rlv2/relics", {
              method: "POST",
              body: { player_id: state.playerId, action: "add", relic_id: btn.dataset.addRelic, count: 1 },
            });
            renderRlv2State(res.state);
            toast(`已添加藏品 ${btn.dataset.addRelic}`, "ok");
          } catch (e) {
            toast(e.message, "err");
          }
        });
      });
    } catch (e) {
      toast(`搜索失败: ${e.message}`, "err");
    }
  }

  function renderOwnedRelics(relics) {
    $("owned-relics-cnt").textContent = `${relics.length} 件`;
    const list = $("owned-relics-list");
    if (!relics.length) {
      list.innerHTML = '<div class="empty-cell">当前对局尚未持有藏品</div>';
      return;
    }
    list.innerHTML = relics
      .map(
        (r) => `
      <div class="item-row">
        <div class="item-row-main">
          <div class="item-title">
            <span>${esc(r.name)}</span>
            <span class="tag tag-amber mono">x${r.layer}</span>
            <span class="muted mono" style="font-size:11px">${esc(r.index)}</span>
          </div>
          <div class="item-sub">${esc(r.usage || r.id)}</div>
        </div>
        <div class="inline-group">
          <button class="btn btn-ghost btn-sm" data-layer-relic="${esc(r.id)}" data-cur-layer="${r.layer}">设层数</button>
          <button class="btn btn-rose btn-sm" data-del-relic="${esc(r.index)}">移除</button>
        </div>
      </div>`
      )
      .join("");

    list.querySelectorAll("[data-del-relic]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api("/api/admin/rlv2/relics", {
            method: "POST",
            body: { player_id: state.playerId, action: "remove", relic_id: btn.dataset.delRelic },
          });
          renderRlv2State(res.state);
          toast(`已移除藏品 ${btn.dataset.delRelic}`, "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });

    list.querySelectorAll("[data-layer-relic]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const raw = window.prompt("输入藏品叠加层数 / 数量:", btn.dataset.curLayer || "10");
        if (!raw) return;
        const layer = parseInt(raw, 10);
        if (Number.isNaN(layer) || layer < 1) return;
        try {
          const res = await api("/api/admin/rlv2/relics", {
            method: "POST",
            body: { player_id: state.playerId, action: "set_layer", relic_id: btn.dataset.layerRelic, layer },
          });
          renderRlv2State(res.state);
          toast(`已设置藏品层数为 ${layer}`, "ok");
        } catch (e) {
          toast(e.message, "err");
        }
      });
    });
  }

  // -------------------------------------------------------------------------
  // SL Snapshots
  // -------------------------------------------------------------------------
  async function loadSnapshots() {
    try {
      const data = await api(`/api/admin/rlv2/snapshots${qp({ player_id: state.playerId })}`);
      const list = $("snap-list");
      const snaps = data.snapshots || [];
      if (!snaps.length) {
        list.innerHTML = '<div class="empty-cell">暂无快照，点击上方按钮保存当前肉鸽进度</div>';
        return;
      }
      list.innerHTML = snaps
        .map(
          (s) => `
        <div class="snap-card ${s.auto ? "auto" : ""}">
          <div>
            <div class="item-title">
              <strong>${esc(s.name)}</strong>
              <span class="tag ${s.auto ? "tag-amber" : "tag-emerald"}">${s.auto ? "AUTO" : "MANUAL"}</span>
              <span class="tag">${esc(s.theme)} · Z${s.zone}</span>
            </div>
            <div class="snap-meta mono">
              <span>源石锭 ${s.gold}</span>
              <span>希望 ${s.hope}</span>
              <span>生命 ${s.hp_current}/${s.hp_max}</span>
              <span>藏品 ${s.relic_count}</span>
              <span>干员 ${s.char_count}</span>
              <span>${fmtTime(s.created_at)}</span>
            </div>
          </div>
          <div class="inline-group">
            <button class="btn btn-cyan btn-sm" data-restore-snap="${esc(s.id)}">恢复进度 (SL)</button>
            <button class="btn btn-rose btn-sm" data-delete-snap="${esc(s.id)}">删除</button>
          </div>
        </div>`
        )
        .join("");

      list.querySelectorAll("[data-restore-snap]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api(
              `/api/admin/rlv2/snapshots/${encodeURIComponent(btn.dataset.restoreSnap)}/restore`,
              { method: "POST", body: { player_id: state.playerId } }
            );
            renderRlv2State(res.state);
            toast(`已恢复快照: ${res.restored.name}`, "ok");
          } catch (e) {
            toast(`恢复失败: ${e.message}`, "err");
          }
        });
      });

      list.querySelectorAll("[data-delete-snap]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api(
              `/api/admin/rlv2/snapshots/${encodeURIComponent(btn.dataset.deleteSnap)}${qp({ player_id: state.playerId })}`,
              { method: "DELETE" }
            );
            toast("快照已删除", "ok");
            loadSnapshots();
          } catch (e) {
            toast(`删除失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      toast(`加载快照失败: ${e.message}`, "err");
    }
  }

  async function createSnapshot(customName) {
    try {
      const name = customName !== undefined ? customName : $("snap-name-input").value.trim();
      const res = await api("/api/admin/rlv2/snapshots", {
        method: "POST",
        body: { player_id: state.playerId, name },
      });
      $("snap-name-input").value = "";
      toast(`已保存快照: ${res.snapshot.name}`, "ok");
      loadSnapshots();
    } catch (e) {
      toast(`保存快照失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Special Operators (30 isNotObtainable)
  // -------------------------------------------------------------------------
  async function loadSpecialOps() {
    try {
      const data = await api("/api/admin/special-ops");
      state.specialOps = data;
      $("special-ops-total").textContent = `共 ${data.total} 名`;
      const root = $("special-ops-groups");
      const order = ["elite_6star", "elite_5star", "special_npc", "reserve"];
      root.innerHTML = order
        .map((gKey) => {
          const ops = (data.groups && data.groups[gKey]) || [];
          return `
          <div class="ops-section">
            <h3 class="ops-section-title">${esc(SPECIAL_OP_GROUP_TITLES[gKey] || gKey)} <span class="tag">${ops.length}</span></h3>
            <div class="ops-grid">
              ${ops
                .map(
                  (op) => `
                <div class="op-card">
                  <div>
                    <div class="op-head">
                      <span class="op-name">${esc(op.name)}</span>
                      <span class="op-stars">${"★".repeat(op.stars)}</span>
                    </div>
                    <div class="item-sub mono">${esc(op.char_id)} · ${esc(op.profession_cn)} · ${op.skills_count}技能</div>
                    ${op.has_missing_e2_art ? '<div style="margin-top:6px"><span class="tag tag-amber">缺精二立绘（已启用回退）</span></div>' : ""}
                  </div>
                  <button class="btn btn-cyan btn-sm" data-inject-op="${esc(op.char_id)}">免费精二塞入当前肉鸽队</button>
                </div>`
                )
                .join("")}
            </div>
          </div>`;
        })
        .join("");

      root.querySelectorAll("[data-inject-op]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api("/api/admin/rlv2/troop", {
              method: "POST",
              body: { player_id: state.playerId, action: "inject_char", char_id: btn.dataset.injectOp, free: true },
            });
            renderRlv2State(res.state);
            toast(`已注入 ${res.name} (${res.char_id}) 至肉鸽小队 #${res.inst_id}`, "ok");
          } catch (e) {
            toast(`注入失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      toast(`加载特殊干员失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Battle Trainer & Player Box / Save I/O
  // -------------------------------------------------------------------------
  function buildTrainerToggles() {
    const grid = $("trainer-toggle-grid");
    grid.innerHTML = TRAINER_TOGGLES.map(
      (t) => `
      <label class="switch-row">
        <div>
          <div class="switch-title">${esc(t.label)}</div>
          <div class="switch-desc">${esc(t.desc)}</div>
        </div>
        <input type="checkbox" class="toggle-input" data-trainer-key="${esc(t.key)}" />
      </label>`
    ).join("");

    grid.querySelectorAll("[data-trainer-key]").forEach((inp) => {
      inp.addEventListener("change", async () => {
        await updateTrainer({ [inp.dataset.trainerKey]: inp.checked });
      });
    });
  }

  async function loadTrainer() {
    try {
      const data = await api("/api/admin/trainer/state");
      state.trainer = data;
      renderTrainer(data);
    } catch (e) {
      toast(`读取修改器状态失败: ${e.message}`, "err");
    }
  }

  function renderTrainer(t) {
    if (!t) return;
    $("trainer-meta").textContent = `Revision #${t.revision} · 待消费指令: ${(t.pending_commands || []).length}`;
    $("ov-trainer-rev").textContent = `Revision #${t.revision}`;
    $("tr-damage-mult").value = t.damage_mult;
    $("tr-damage-val").textContent = `${Number(t.damage_mult).toFixed(1)}x`;
    $("tr-speed-mult").value = t.speed_mult;
    $("tr-speed-val").textContent = `${Number(t.speed_mult).toFixed(1)}x`;

    document.querySelectorAll("[data-trainer-key]").forEach((inp) => {
      inp.checked = Boolean(t[inp.dataset.trainerKey]);
    });
  }

  async function updateTrainer(patch, okMsg) {
    try {
      const data = await api("/api/admin/trainer/state", { method: "POST", body: patch });
      state.trainer = data;
      renderTrainer(data);
      const st = await api("/api/admin/status");
      $("pill-trainer-cnt").textContent = `修改器 ${st.trainer_enabled_count} 项`;
      $("ov-trainer-cnt").textContent = `${st.trainer_enabled_count} 项开启`;
      if (okMsg) toast(okMsg, "ok");
    } catch (e) {
      toast(`更新修改器失败: ${e.message}`, "err");
    }
  }

  async function searchBoxChars() {
    const q = $("box-search-input").value.trim();
    try {
      const data = await api(`/api/admin/player/chars${qp({ player_id: state.playerId, q, limit: 40 })}`);
      const list = $("box-chars-list");
      if (!data.chars.length) {
        list.innerHTML = '<div class="empty-cell">未找到匹配干员</div>';
        return;
      }
      list.innerHTML = data.chars
        .map(
          (c) => `
        <div class="item-row">
          <div class="item-row-main">
            <div class="item-title">
              <strong>${esc(c.name)}</strong>
              <span class="tag">${esc(c.profession_cn)}</span>
              <span class="muted mono" style="font-size:11px">${esc(c.char_id)}</span>
            </div>
            <div class="item-sub mono">精${c.evolvePhase} Lv.${c.level} · 潜能${c.potentialRank + 1} · 技能Lv.${c.mainSkillLvl}</div>
          </div>
          <div class="inline-group">
            <button class="btn btn-emerald btn-sm" data-box-max="${esc(c.char_id)}">满练</button>
            <button class="btn btn-ghost btn-sm" data-box-edit="${esc(c.char_id)}" data-cur-lv="${c.level}" data-cur-ev="${c.evolvePhase}">编辑</button>
          </div>
        </div>`
        )
        .join("");

      list.querySelectorAll("[data-box-max]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api("/api/admin/player/char", {
              method: "POST",
              body: { player_id: state.playerId, char_id: btn.dataset.boxMax, max_all: true },
            });
            toast(`已拉满 ${btn.dataset.boxMax}`, "ok");
            searchBoxChars();
          } catch (e) {
            toast(e.message, "err");
          }
        });
      });

      list.querySelectorAll("[data-box-edit]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const ev = window.prompt("精英化阶段 (0/1/2):", btn.dataset.curEv);
          if (ev === null) return;
          const lv = window.prompt("等级 (1-90):", btn.dataset.curLv);
          if (lv === null) return;
          const spec = window.prompt("全部技能专精等级 (0-3):", "3");
          if (spec === null) return;
          try {
            await api("/api/admin/player/char", {
              method: "POST",
              body: {
                player_id: state.playerId,
                char_id: btn.dataset.boxEdit,
                evolvePhase: parseInt(ev, 10),
                level: parseInt(lv, 10),
                specializeLevel: parseInt(spec, 10),
              },
            });
            toast(`已修改 ${btn.dataset.boxEdit}`, "ok");
            searchBoxChars();
          } catch (e) {
            toast(e.message, "err");
          }
        });
      });
    } catch (e) {
      toast(e.message, "err");
    }
  }

  async function exportSave() {
    try {
      const data = await api(`/api/admin/player/export${qp({ player_id: state.playerId })}`);
      const text = JSON.stringify(data, null, 2);
      $("save-json-textarea").value = text;
      const blob = new Blob([text], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `arknightscs_${state.playerId || "save"}_${Math.floor(Date.now() / 1000)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast("存档已导出", "ok");
    } catch (e) {
      toast(`导出失败: ${e.message}`, "err");
    }
  }

  function getImportSections() {
    const sections = {};
    document.querySelectorAll("[data-import-sec]").forEach((el) => {
      sections[el.dataset.importSec] = !!el.checked;
    });
    return sections;
  }

  function renderImportPreview(prev) {
    const box = $("import-preview-box");
    if (!box) return;
    box.classList.remove("hidden");
    const chanMap = { bilibili: "B服", official: "官服", private: "私服存档", unknown: "未标注" };
    const warnHtml = (prev.warnings && prev.warnings.length)
      ? `<div style="margin-top:6px;color:#fbbf24;">告警 (${prev.warnings.length}): ${esc(prev.warnings.slice(0, 5).join(" | "))}</div>`
      : "";
    box.innerHTML =
      `<div><b>格式</b>: <code>${esc(prev.format)}</code> · <b>渠道</b>: ${esc(chanMap[prev.channel] || prev.channel)} · <b>推荐模式</b>: <code>${esc(prev.recommended_mode)}</code></div>` +
      `<div><b>博士</b>: ${esc(prev.nickname || "-")} (Lv.${esc(prev.level ?? "-")} · UID ${esc(prev.uid || "-")}) · <b>干员</b>: ${esc(prev.char_count)} · <b>皮肤</b>: ${esc(prev.skin_count)} · <b>编队</b>: ${esc(prev.squad_count)} · <b>关卡</b>: ${esc(prev.stage_count)} · <b>肉鸽</b>: ${prev.has_rlv2 ? "有" : "无"}</div>` +
      warnHtml;
  }

  async function previewImportFromText(rawText) {
    try {
      const parsed = JSON.parse(rawText);
      const mode = $("import-mode-select") ? $("import-mode-select").value : "strict";
      const prev = await api("/api/admin/player/import/preview", {
        method: "POST",
        body: { data: parsed, mode, sections: getImportSections() },
      });
      renderImportPreview(prev);
      toast(`解析成功: ${prev.format} (${prev.char_count} 名干员)`, "ok");
    } catch (e) {
      toast(`预览失败: ${e.message}`, "err");
    }
  }

  async function loadImportBackups() {
    const sel = $("import-backup-select");
    if (!sel) return;
    try {
      const targetPid = ($("import-target-player") && $("import-target-player").value.trim()) || state.playerId;
      const data = await api(`/api/admin/player/import/backups${qp({ player_id: targetPid })}`);
      const list = data.backups || [];
      if (!list.length) {
        sel.innerHTML = `<option value="">(暂无导入备份)</option>`;
        return;
      }
      sel.innerHTML = list
        .map((b) => `<option value="${esc(b.id)}">${esc(b.id)} · ${esc(fmtTime(b.created_at))} · ${esc(b.reason)}</option>`)
        .join("");
    } catch (e) {
      sel.innerHTML = `<option value="">(读取备份失败)</option>`;
    }
  }

  async function restoreSelectedBackup() {
    const sel = $("import-backup-select");
    const bakId = sel ? sel.value : "";
    if (!bakId) {
      toast("请先选择要回滚的备份", "err");
      return;
    }
    const targetPid = ($("import-target-player") && $("import-target-player").value.trim()) || state.playerId;
    try {
      await api(`/api/admin/player/import/backups/${encodeURIComponent(bakId)}/restore${qp({ player_id: targetPid })}`, {
        method: "POST",
      });
      toast(`已回滚至备份 ${bakId}`, "ok");
      await refreshAll();
      await loadImportBackups();
    } catch (e) {
      toast(`回滚失败: ${e.message}`, "err");
    }
  }

  async function importSaveFromText(rawText) {
    try {
      const parsed = JSON.parse(rawText);
      const mode = $("import-mode-select") ? $("import-mode-select").value : "strict";
      const targetPid = ($("import-target-player") && $("import-target-player").value.trim()) || state.playerId;
      const res = await api("/api/admin/player/import", {
        method: "POST",
        body: {
          player_id: state.playerId,
          target_player_id: targetPid || undefined,
          mode,
          sections: getImportSections(),
          create_backup: true,
          data: parsed,
        },
      });
      const warnSuffix = (res.warnings && res.warnings.length) ? `（告警 ${res.warnings.length} 条）` : "";
      toast(`导入成功 [${res.format}/${res.mode}] -> ${res.player_id}${warnSuffix}`, "ok");
      if (targetPid && targetPid !== state.playerId) {
        state.playerId = targetPid;
      }
      await refreshAll();
      await loadImportBackups();
    } catch (e) {
      toast(`导入失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Gacha Simulator & Sandbox V2 / V3
  // -------------------------------------------------------------------------
  function parseIdList(raw) {
    return String(raw || "")
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function normalizeStars(item) {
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

  function renderGachaStats(stats) {
    if (!stats) return;
    $("gacha-stat-pity6").textContent = stats.pity_6 ?? 0;
    $("gacha-stat-total").textContent = stats.total_pulls ?? 0;
    $("gacha-stat-6star").textContent = stats.six_star_count ?? 0;
    $("gacha-stat-5star").textContent = stats.five_star_count ?? 0;
  }

  function selectGachaPool(poolId) {
    state.selectedPoolId = poolId;
    const pool = state.gachaPools.find((p) => (p.pool_id || p.id) === poolId);
    $("gacha-selected-pool-tag").textContent = pool ? (pool.name || poolId) : (poolId || "未选卡池");
    const detail = $("gacha-pool-detail");
    if (pool) {
      const rule = pool.rule_type || pool.ruleType || "--";
      const up6 = (pool.up_6 || pool.up6 || []).join(", ");
      const up5 = (pool.up_5 || pool.up5 || []).join(", ");
      detail.innerHTML =
        `<div><b>已选卡池:</b> ${esc(pool.name || poolId)} <code class="mono">${esc(poolId)}</code> · <span class="tag">${esc(rule)}</span></div>` +
        (up6 ? `<div class="small-meta">6★ UP: <span class="mono accent-gold">${esc(up6)}</span></div>` : "") +
        (up5 ? `<div class="small-meta">5★ UP: <span class="mono accent-amber">${esc(up5)}</span></div>` : "");
    } else {
      detail.textContent = "请先从左侧列表点击选择一个卡池。";
    }
    document.querySelectorAll("#gacha-pool-list .pool-row").forEach((el) => {
      el.classList.toggle("selected", el.dataset.poolId === poolId);
    });
  }

  async function loadGachaPools() {
    const q = $("gacha-search-input") ? $("gacha-search-input").value.trim() : "";
    const ruleType = $("gacha-rule-select") ? $("gacha-rule-select").value : "";
    const list = $("gacha-pool-list");
    if (!list) return;
    try {
      const data = await api(`/api/admin/gacha/pools${qp({ q, rule_type: ruleType, limit: 80 })}`);
      const pools = data.pools || data.items || [];
      state.gachaPools = pools;
      const total = data.total ?? pools.length;
      $("gacha-pool-total").textContent = `(${total} / 显示 ${pools.length})`;
      if (data.stats) renderGachaStats(data.stats);

      if (!pools.length) {
        list.innerHTML = '<div class="empty-cell">未找到匹配的卡池</div>';
        return;
      }

      list.innerHTML = pools
        .map((p) => {
          const pid = p.pool_id || p.id || "";
          const rule = p.rule_type || p.ruleType || "";
          const upPreview = [].concat(p.up_6 || p.up6 || []).slice(0, 3).join(", ");
          const selected = pid === state.selectedPoolId ? "selected" : "";
          return `
          <div class="item-row pool-row ${selected}" data-pool-id="${esc(pid)}">
            <div class="item-row-main">
              <div class="item-title">
                <span>${esc(p.name || pid)}</span>
                ${rule ? `<span class="tag">${esc(rule)}</span>` : ""}
              </div>
              <div class="item-sub mono">${esc(pid)}${upPreview ? ` · UP: ${esc(upPreview)}` : ""}</div>
            </div>
          </div>`;
        })
        .join("");

      list.querySelectorAll(".pool-row").forEach((row) => {
        row.addEventListener("click", () => selectGachaPool(row.dataset.poolId));
      });

      if (!state.selectedPoolId && pools.length) {
        selectGachaPool(pools[0].pool_id || pools[0].id || "");
      } else if (state.selectedPoolId) {
        selectGachaPool(state.selectedPoolId);
      }
    } catch (e) {
      list.innerHTML = `<div class="empty-cell">加载卡池失败: ${esc(e.message)}</div>`;
    }
  }

  async function doGachaPull(count) {
    if (!state.selectedPoolId) {
      toast("请先选择一个卡池", "err");
      return;
    }
    try {
      const payload = {
        player_id: state.playerId,
        pool_id: state.selectedPoolId,
        count,
        custom_up_6: parseIdList($("gacha-custom-up6").value),
        custom_up_5: parseIdList($("gacha-custom-up5").value),
        apply_to_box: $("gacha-apply-to-box").checked,
      };
      const res = await api("/api/admin/gacha/pull", { method: "POST", body: payload });
      if (res.stats) renderGachaStats(res.stats);
      const results = res.results || res.pulls || [];
      const grid = $("gacha-results-grid");
      if (!results.length) {
        grid.innerHTML = '<div class="empty-cell" style="grid-column:1 / -1;">无抽卡结果返回</div>';
        return;
      }
      grid.innerHTML = results
        .map((r) => {
          const stars = Math.max(3, Math.min(6, normalizeStars(r)));
          const isUp = Boolean(r.is_up || r.up);
          const isNew = Boolean(r.is_new || r.new);
          const cid = r.char_id || r.charId || r.id || "";
          const name = r.name || cid;
          const prof = r.profession_cn || r.profession || "";
          return `
          <div class="gacha-card rarity-${stars}">
            <div class="gacha-badges">
              ${isUp ? '<span class="badge-up">UP</span>' : ""}
              ${isNew ? '<span class="badge-new">NEW</span>' : ""}
            </div>
            <div class="op-stars">${"★".repeat(stars)}</div>
            <div class="gacha-name">${esc(name)}</div>
            <div class="item-sub mono">${esc(cid)}${prof ? ` · ${esc(prof)}` : ""}</div>
          </div>`;
        })
        .join("");

      const sixCnt = results.filter((r) => normalizeStars(r) >= 6).length;
      toast(`完成 ${count} 抽${sixCnt ? ` — 恭喜获得 ${sixCnt} 名 6★！` : ""}`, "ok");
    } catch (e) {
      toast(`抽卡失败: ${e.message}`, "err");
    }
  }

  async function resetGachaPity() {
    try {
      const res = await api("/api/admin/gacha/reset-pity", {
        method: "POST",
        body: { player_id: state.playerId },
      });
      if (res.stats) {
        renderGachaStats(res.stats);
      } else {
        $("gacha-stat-pity6").textContent = "0";
      }
      toast("已重置保底水位", "ok");
    } catch (e) {
      toast(`重置保底失败: ${e.message}`, "err");
    }
  }

  function renderSandboxState(sb) {
    if (!sb) return;
    const active = sb.active !== false;
    $("sandbox-status-tag").textContent = active ? (sb.version || sb.mode || "ACTIVE") : "INACTIVE";
    $("sandbox-status-tag").className = active ? "tag tag-emerald mono" : "tag mono";
    $("sb-day").textContent = `${sb.day ?? 0} / ${sb.maxDay ?? sb.max_day ?? 0}`;
    $("sb-ap").textContent = `${sb.ap ?? 0} / ${sb.maxAp ?? sb.max_ap ?? 0}`;
    $("sb-baselv").textContent = sb.baseLv ?? sb.base_lv ?? 0;
    $("sb-mode").textContent = sb.exploreMode ?? sb.explore_mode ?? "--";
    $("sb-counts").textContent = `${sb.material_count ?? 0} / ${sb.craft_count ?? 0} / ${sb.boss_kill_count ?? 0}`;

    const v3 = sb.v3_summary ?? sb.v3 ?? null;
    $("sb-v3-summary").textContent = v3
      ? `V3 摘要: ${typeof v3 === "string" ? v3 : JSON.stringify(v3)}`
      : "V3 摘要: --";

    if (sb.day != null) $("sb-in-day").value = sb.day;
    if (sb.ap != null) $("sb-in-ap").value = sb.ap;
    if (sb.maxAp != null || sb.max_ap != null) $("sb-in-max-ap").value = sb.maxAp ?? sb.max_ap;
    if (sb.baseLv != null || sb.base_lv != null) $("sb-in-base-lv").value = sb.baseLv ?? sb.base_lv;
    if (sb.exploreMode != null || sb.explore_mode != null) $("sb-in-explore-mode").value = sb.exploreMode ?? sb.explore_mode;
  }

  async function loadSandboxState() {
    try {
      const data = await api(`/api/admin/sandbox/state${qp({ player_id: state.playerId })}`);
      renderSandboxState(data);
    } catch (e) {
      $("sandbox-status-tag").textContent = "ERR";
      $("sb-v3-summary").textContent = `加载生息演算失败: ${e.message}`;
    }
  }

  async function mutateSandbox(overrideBody) {
    try {
      let body = overrideBody;
      if (!body) {
        body = { player_id: state.playerId };
        const intFields = [
          ["day", "sb-in-day"],
          ["ap", "sb-in-ap"],
          ["max_ap", "sb-in-max-ap"],
          ["base_lv", "sb-in-base-lv"],
        ];
        intFields.forEach(([k, id]) => {
          const v = $(id).value.trim();
          if (v !== "") {
            const n = parseInt(v, 10);
            if (!Number.isNaN(n)) body[k] = n;
          }
        });
        const modeVal = $("sb-in-explore-mode").value.trim();
        if (modeVal !== "") body.explore_mode = modeVal;
      } else {
        body = { ...body, player_id: state.playerId };
      }
      const res = await api("/api/admin/sandbox/mutate", { method: "POST", body });
      renderSandboxState(res.state || res);
      toast("生息演算状态已更新", "ok");
    } catch (e) {
      toast(`修改生息演算失败: ${e.message}`, "err");
    }
  }

  async function loadSandboxSnapshots() {
    const list = $("sb-snap-list");
    if (!list) return;
    try {
      const data = await api(`/api/admin/sandbox/snapshots${qp({ player_id: state.playerId })}`);
      const snaps = data.snapshots || [];
      if (!snaps.length) {
        list.innerHTML = '<div class="empty-cell">暂无生息演算快照</div>';
        return;
      }
      list.innerHTML = snaps
        .map((s) => {
          const sid = s.id || s.snap_id || "";
          return `
          <div class="snap-card">
            <div>
              <div class="item-title">
                <strong>${esc(s.name || sid)}</strong>
                ${s.day != null ? `<span class="tag mono">Day ${s.day}</span>` : ""}
              </div>
              <div class="snap-meta mono">
                ${s.ap != null ? `<span>AP ${s.ap}</span>` : ""}
                ${s.base_lv != null || s.baseLv != null ? `<span>基地 Lv.${s.base_lv ?? s.baseLv}</span>` : ""}
                <span>${fmtTime(s.created_at)}</span>
              </div>
            </div>
            <div class="inline-group">
              <button class="btn btn-cyan btn-sm" data-sb-restore="${esc(sid)}">恢复</button>
              <button class="btn btn-rose btn-sm" data-sb-delete="${esc(sid)}">删除</button>
            </div>
          </div>`;
        })
        .join("");

      list.querySelectorAll("[data-sb-restore]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            const res = await api(
              `/api/admin/sandbox/snapshots/${encodeURIComponent(btn.dataset.sbRestore)}/restore`,
              { method: "POST", body: { player_id: state.playerId } }
            );
            renderSandboxState(res.state || res);
            toast("已恢复生息演算快照", "ok");
          } catch (e) {
            toast(`恢复快照失败: ${e.message}`, "err");
          }
        });
      });

      list.querySelectorAll("[data-sb-delete]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api(
              `/api/admin/sandbox/snapshots/${encodeURIComponent(btn.dataset.sbDelete)}${qp({ player_id: state.playerId })}`,
              { method: "DELETE" }
            );
            toast("已删除生息演算快照", "ok");
            loadSandboxSnapshots();
          } catch (e) {
            toast(`删除快照失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      list.innerHTML = `<div class="empty-cell">加载快照失败: ${esc(e.message)}</div>`;
    }
  }

  async function createSandboxSnapshot() {
    try {
      const name = $("sb-snap-name").value.trim();
      await api("/api/admin/sandbox/snapshots", {
        method: "POST",
        body: { player_id: state.playerId, name },
      });
      $("sb-snap-name").value = "";
      toast("已保存生息演算快照", "ok");
      loadSandboxSnapshots();
    } catch (e) {
      toast(`保存快照失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Save Slots & Custom Illust Studio
  // -------------------------------------------------------------------------
  async function loadSlots() {
    const list = $("slots-list");
    const cnt = $("slots-cnt-tag");
    if (!list) return;
    try {
      const data = await api(`/api/admin/slots${qp({ player_id: state.playerId })}`);
      const slots = data.slots || [];
      state.slots = slots;
      if (cnt) cnt.textContent = `${slots.length} 个槽位`;
      if (!slots.length) {
        list.innerHTML = '<div class="empty-cell">暂无存档槽位，可保存当前存档或点击上方生成预设档</div>';
        return;
      }
      list.innerHTML = slots
        .map((s) => {
          const sid = s.slot_id || s.id || "";
          return `
          <div class="snap-card ${s.active ? "" : "auto"}">
            <div>
              <div class="item-title">
                <strong>${esc(s.name || sid)}</strong>
                ${s.preset ? `<span class="tag tag-amber">${esc(s.preset)}</span>` : ""}
                ${s.active ? '<span class="tag tag-emerald">ACTIVE</span>' : ""}
                <span class="muted mono" style="font-size:11px">${esc(sid)}</span>
              </div>
              <div class="snap-meta">
                ${s.note ? `<span>${esc(s.note)}</span>` : ""}
                ${s.char_count != null ? `<span class="mono">干员 ${s.char_count}</span>` : ""}
                <span class="mono">${fmtTime(s.created_at)}</span>
              </div>
            </div>
            <div class="inline-group">
              <button class="btn btn-cyan btn-sm" data-slot-activate="${esc(sid)}">激活切换 (自动先备份)</button>
              <button class="btn btn-rose btn-sm" data-slot-delete="${esc(sid)}">删除</button>
            </div>
          </div>`;
        })
        .join("");

      list.querySelectorAll("[data-slot-activate]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api(
              `/api/admin/slots/${encodeURIComponent(btn.dataset.slotActivate)}/activate`,
              { method: "POST", body: { player_id: state.playerId, create_backup: true } }
            );
            toast("已切换存档槽位（原存档已自动备份）", "ok");
            await refreshAll();
            await loadSlots();
          } catch (e) {
            toast(`切换槽位失败: ${e.message}`, "err");
          }
        });
      });

      list.querySelectorAll("[data-slot-delete]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          try {
            await api(
              `/api/admin/slots/${encodeURIComponent(btn.dataset.slotDelete)}${qp({ player_id: state.playerId })}`,
              { method: "DELETE" }
            );
            toast("槽位已删除", "ok");
            loadSlots();
          } catch (e) {
            toast(`删除槽位失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      list.innerHTML = `<div class="empty-cell">加载存档槽位失败: ${esc(e.message)}</div>`;
    }
  }

  async function saveSlot() {
    const name = $("slot-name-input").value.trim();
    const note = $("slot-note-input").value.trim();
    try {
      await api("/api/admin/slots", {
        method: "POST",
        body: { player_id: state.playerId, name: name || "未命名槽位", note },
      });
      $("slot-name-input").value = "";
      $("slot-note-input").value = "";
      toast("当前存档已保存为槽位", "ok");
      loadSlots();
    } catch (e) {
      toast(`保存槽位失败: ${e.message}`, "err");
    }
  }

  async function createPresetSlot(preset) {
    try {
      await api("/api/admin/slots/preset", {
        method: "POST",
        body: { player_id: state.playerId, preset },
      });
      toast(`已生成预设存档槽位: ${preset}`, "ok");
      loadSlots();
    } catch (e) {
      toast(`生成预设槽位失败: ${e.message}`, "err");
    }
  }

  function fmtBytes(bytes) {
    if (!bytes && bytes !== 0) return "--";
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function loadIllustsState() {
    const gallery = $("illust-gallery-grid");
    if (!gallery) return;
    try {
      const data = await api("/api/admin/illusts/state");
      const cfg = data.config || data;
      $("illust-enabled").checked = Boolean(cfg.enabled);
      $("illust-placeholder").checked = Boolean(cfg.missing_use_placeholder_png);

      const files = data.files || data.images || [];
      state.illustFiles = files;
      $("illust-count-tag").textContent = `${files.length} 张`;

      const fileSel = $("illust-file-select");
      const prevFileVal = fileSel.value;
      fileSel.innerHTML =
        '<option value="">(选择 PNG 文件...)</option>' +
        files
          .map((f) => {
            const fn = typeof f === "string" ? f : (f.filename || f.name || "");
            return `<option value="${esc(fn)}">${esc(fn)}</option>`;
          })
          .join("");
      if (prevFileVal && [...fileSel.options].some((o) => o.value === prevFileVal)) {
        fileSel.value = prevFileVal;
      }

      const targets = data.suggested_targets || [];
      const targetSel = $("illust-target-select");
      const prevTargetVal = targetSel.value;
      targetSel.innerHTML =
        '<option value="">(选择推荐目标...)</option>' +
        targets
          .map((t) => {
            if (typeof t === "string") return `<option value="${esc(t)}">${esc(t)}</option>`;
            const tid = t.target_id || t.id || "";
            const label = t.label || t.name ? `${t.label || t.name} (${tid})` : tid;
            return `<option value="${esc(tid)}">${esc(label)}</option>`;
          })
          .join("");
      if (prevTargetVal && [...targetSel.options].some((o) => o.value === prevTargetVal)) {
        targetSel.value = prevTargetVal;
      }

      const overrides = data.overrides || cfg.overrides || {};
      const oEntries = Array.isArray(overrides)
        ? overrides.map((o) => [o.target_id || o.id, o.filename || o.file])
        : Object.entries(overrides);
      const oBody = $("illust-overrides-tbody");
      if (!oEntries.length) {
        oBody.innerHTML = '<tr><td colspan="4" class="empty-cell">暂无覆盖绑定规则</td></tr>';
      } else {
        oBody.innerHTML = oEntries
          .map(
            ([tid, fn]) => `
          <tr>
            <td class="mono">${esc(tid)}</td>
            <td class="mono">${esc(fn)}</td>
            <td><img class="illust-mini-thumb" src="/api/admin/illusts/file/${encodeURIComponent(fn)}" alt="${esc(fn)}" loading="lazy" /></td>
            <td><button class="btn btn-rose btn-sm" data-unbind-target="${esc(tid)}">解绑</button></td>
          </tr>`
          )
          .join("");

        oBody.querySelectorAll("[data-unbind-target]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            try {
              await api("/api/admin/illusts/config", {
                method: "POST",
                body: { remove_override: btn.dataset.unbindTarget, trigger_reload: true },
              });
              toast(`已解绑 ${btn.dataset.unbindTarget}`, "ok");
              loadIllustsState();
            } catch (e) {
              toast(`解绑失败: ${e.message}`, "err");
            }
          });
        });
      }

      if (!files.length) {
        gallery.innerHTML = '<div class="empty-cell" style="grid-column:1 / -1;">暂无自定义 PNG 文件</div>';
        return;
      }
      gallery.innerHTML = files
        .map((f) => {
          const fn = typeof f === "string" ? f : (f.filename || f.name || "");
          const isProtected = fn === "_placeholder.png" || Boolean(f.protected);
          const dims = f.width && f.height ? `${f.width}×${f.height}` : "--";
          const sz = fmtBytes(f.size ?? f.size_bytes);
          return `
          <div class="illust-card">
            <img class="illust-thumb" src="/api/admin/illusts/file/${encodeURIComponent(fn)}" alt="${esc(fn)}" loading="lazy" />
            <div class="item-title">
              <span class="mono" style="font-size:12px;word-break:break-all;">${esc(fn)}</span>
              ${isProtected ? '<span class="tag tag-amber">受保护</span>' : ""}
            </div>
            <div class="item-sub mono">${esc(dims)} · ${esc(sz)}</div>
            <button class="btn btn-rose btn-sm" data-del-illust="${esc(fn)}" ${isProtected ? "disabled" : ""}>删除</button>
          </div>`;
        })
        .join("");

      gallery.querySelectorAll("[data-del-illust]").forEach((btn) => {
        if (btn.disabled) return;
        btn.addEventListener("click", async () => {
          try {
            await api(`/api/admin/illusts/file/${encodeURIComponent(btn.dataset.delIllust)}`, {
              method: "DELETE",
            });
            toast(`已删除 ${btn.dataset.delIllust}`, "ok");
            loadIllustsState();
          } catch (e) {
            toast(`删除立绘失败: ${e.message}`, "err");
          }
        });
      });
    } catch (e) {
      gallery.innerHTML = `<div class="empty-cell" style="grid-column:1 / -1;">加载立绘工坊失败: ${esc(e.message)}</div>`;
    }
  }

  async function updateIllustConfig(patch, msg) {
    try {
      await api("/api/admin/illusts/config", {
        method: "POST",
        body: { ...patch, trigger_reload: true },
      });
      if (msg) toast(msg, "ok");
      loadIllustsState();
    } catch (e) {
      toast(`更新立绘配置失败: ${e.message}`, "err");
    }
  }

  async function uploadIllustPng() {
    const filename = $("illust-filename-input").value.trim();
    if (!filename) {
      toast("请填写目标文件名（例如 touch_e2.png）", "err");
      return;
    }
    if (!state.illustDataBase64) {
      toast("请先选择本地 PNG 文件", "err");
      return;
    }
    try {
      await api("/api/admin/illusts/upload", {
        method: "POST",
        body: { filename, data_base64: state.illustDataBase64 },
      });
      state.illustDataBase64 = "";
      $("illust-preview-wrap").classList.add("hidden");
      $("illust-filename-input").value = "";
      toast(`已上传 ${filename}`, "ok");
      loadIllustsState();
    } catch (e) {
      toast(`上传失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // Tab 9: Operator Mod Sandbox, Battle Replays, Rlv2 Topology & LAN Info
  // -------------------------------------------------------------------------
  const DEFAULT_OPMOD_PARAMS = {
    hp_mult: 1,
    atk_mult: 1,
    def_mult: 1,
    res_add: 0,
    cost_delta: 0,
    block_add: 0,
    atk_speed_add: 0,
    respawn_mult: 1,
    sp_cost_mult: 1,
    init_sp_add: 0,
    note: "",
  };

  function stripScheme(raw) {
    const s = String(raw == null ? "" : raw).trim();
    const idx = s.indexOf("://");
    return idx >= 0 ? s.slice(idx + 3) : s;
  }

  function safeNum(val, fallback) {
    const n = Number(val);
    return Number.isFinite(n) ? n : fallback;
  }

  function fmtNum(val, digits = 0) {
    const n = Number(val);
    if (!Number.isFinite(n)) return "--";
    if (digits === 0) return String(Math.round(n));
    return String(Number(n.toFixed(digits)));
  }

  function fmtOpStars(op) {
    if (!op) return "";
    const stars = Math.max(1, Math.min(6, normalizeStars(op)));
    return `${stars}★`;
  }

  function extractBaseStats(op) {
    const src = (op && (op.base_stats || op.base || op.vanilla_stats || op.stats || op)) || {};
    const bat = safeNum(src.baseAttackTime ?? src.base_attack_time ?? src.attack_interval, 1.0);
    return {
      maxHp: safeNum(src.maxHp ?? src.max_hp, 0),
      atk: safeNum(src.atk, 0),
      def: safeNum(src.def, 0),
      magicResistance: safeNum(src.magicResistance ?? src.magic_resistance ?? src.res, 0),
      cost: safeNum(src.cost, 0),
      blockCnt: safeNum(src.blockCnt ?? src.block_cnt ?? src.block, 0),
      baseAttackTime: bat > 0 ? bat : 1.0,
      respawnTime: safeNum(src.respawnTime ?? src.respawn_time ?? src.respawn, 70),
    };
  }

  function extractSkills(op) {
    const raw = (op && (op.skills || op.skill_list)) || [];
    if (!Array.isArray(raw)) return [];
    return raw.map((sk) => ({
      skillId: sk.skillId || sk.skill_id || sk.id || "--",
      name: sk.name || sk.skill_name || "--",
      spCost: safeNum(sk.spCost ?? sk.sp_cost, 0),
      initSp: safeNum(sk.initSp ?? sk.init_sp, 0),
      duration: sk.duration ?? sk.dur ?? "--",
    }));
  }

  function readModFormValues() {
    return {
      hp_mult: safeNum($("opmod-hp-mult").value, 1),
      atk_mult: safeNum($("opmod-atk-mult").value, 1),
      def_mult: safeNum($("opmod-def-mult").value, 1),
      res_add: safeNum($("opmod-res-add").value, 0),
      cost_delta: safeNum($("opmod-cost-delta").value, 0),
      block_add: safeNum($("opmod-block-add").value, 0),
      atk_speed_add: safeNum($("opmod-atk-speed-add").value, 0),
      respawn_mult: safeNum($("opmod-respawn-mult").value, 1),
      sp_cost_mult: safeNum($("opmod-sp-cost-mult").value, 1),
      init_sp_add: safeNum($("opmod-init-sp-add").value, 0),
      note: $("opmod-note").value.trim(),
    };
  }

  function writeModFormValues(mod) {
    const m = { ...DEFAULT_OPMOD_PARAMS, ...(mod || {}) };
    $("opmod-hp-mult").value = m.hp_mult;
    $("opmod-atk-mult").value = m.atk_mult;
    $("opmod-def-mult").value = m.def_mult;
    $("opmod-res-add").value = m.res_add;
    $("opmod-cost-delta").value = m.cost_delta;
    $("opmod-block-add").value = m.block_add;
    $("opmod-atk-speed-add").value = m.atk_speed_add;
    $("opmod-respawn-mult").value = m.respawn_mult;
    $("opmod-sp-cost-mult").value = m.sp_cost_mult;
    $("opmod-init-sp-add").value = m.init_sp_add;
    $("opmod-note").value = m.note || "";
  }

  function computeModdedStats(base, mod) {
    const aspd = Math.max(10, 100 + safeNum(mod.atk_speed_add, 0));
    const effectiveAttackInterval = Number(((base.baseAttackTime * 100) / aspd).toFixed(3));
    return {
      maxHp: Math.max(1, Math.round(base.maxHp * Math.max(0.05, safeNum(mod.hp_mult, 1)))),
      atk: Math.max(1, Math.round(base.atk * Math.max(0.05, safeNum(mod.atk_mult, 1)))),
      def: Math.max(0, Math.round(base.def * Math.max(0, safeNum(mod.def_mult, 1)))),
      magicResistance: Math.max(0, Number((base.magicResistance + safeNum(mod.res_add, 0)).toFixed(1))),
      cost: Math.max(0, Math.round(base.cost + safeNum(mod.cost_delta, 0))),
      blockCnt: Math.max(0, Math.round(base.blockCnt + safeNum(mod.block_add, 0))),
      effectiveAttackInterval,
      respawnTime: Math.max(0, Math.round(base.respawnTime * Math.max(0.05, safeNum(mod.respawn_mult, 1)))),
    };
  }

  function renderModPreview() {
    const op = state.selectedModOp;
    const statsBody = $("opmod-stats-tbody");
    const skillsBody = $("opmod-skills-tbody");
    if (!op || !statsBody || !skillsBody) return;

    const base = extractBaseStats(op);
    const mod = readModFormValues();
    const eff = computeModdedStats(base, mod);

    const rows = [
      { label: "最大生命 (maxHp)", v0: base.maxHp, v1: eff.maxHp, digits: 0, higherGood: true },
      { label: "攻击力 (atk)", v0: base.atk, v1: eff.atk, digits: 0, higherGood: true },
      { label: "防御力 (def)", v0: base.def, v1: eff.def, digits: 0, higherGood: true },
      { label: "法术抗性 (magicResistance)", v0: base.magicResistance, v1: eff.magicResistance, digits: 1, higherGood: true },
      { label: "部署费用 (cost)", v0: base.cost, v1: eff.cost, digits: 0, higherGood: false },
      { label: "阻挡数 (blockCnt)", v0: base.blockCnt, v1: eff.blockCnt, digits: 0, higherGood: true },
      {
        label: "攻击间隔 (baseAttackTime / effectiveAttackInterval)",
        v0: base.baseAttackTime,
        v1: eff.effectiveAttackInterval,
        digits: 3,
        suffix: "s",
        higherGood: false,
      },
      { label: "再部署时间 (respawnTime)", v0: base.respawnTime, v1: eff.respawnTime, digits: 0, suffix: "s", higherGood: false },
    ];

    statsBody.innerHTML = rows
      .map((r) => {
        const diff = Number((r.v1 - r.v0).toFixed(r.digits));
        const suffix = r.suffix || "";
        let cls = "opmod-same";
        let diffText = "0";
        if (diff !== 0) {
          const isBetter = r.higherGood ? diff > 0 : diff < 0;
          cls = isBetter ? "opmod-up" : "opmod-down";
          diffText = `${diff > 0 ? "+" : ""}${fmtNum(diff, r.digits)}${suffix}`;
        }
        return `
        <tr>
          <td>${esc(r.label)}</td>
          <td class="mono">${esc(fmtNum(r.v0, r.digits))}${suffix}</td>
          <td class="mono ${cls}">${esc(fmtNum(r.v1, r.digits))}${suffix}</td>
          <td class="mono ${cls}">${esc(diffText)}</td>
        </tr>`;
      })
      .join("");

    const skills = extractSkills(op);
    if (!skills.length) {
      skillsBody.innerHTML = '<tr><td colspan="5" class="empty-cell">该干员暂无技能数据</td></tr>';
      return;
    }

    const spMult = Math.max(0.05, safeNum(mod.sp_cost_mult, 1));
    const initAdd = safeNum(mod.init_sp_add, 0);
    skillsBody.innerHTML = skills
      .map((sk) => {
        const effSpCost = sk.spCost > 0 ? Math.max(1, Math.round(sk.spCost * spMult)) : sk.spCost;
        const effInitSp = Math.max(0, Math.round(sk.initSp + initAdd));
        const costCls = effSpCost < sk.spCost ? "opmod-up" : effSpCost > sk.spCost ? "opmod-down" : "opmod-same";
        const initCls = effInitSp > sk.initSp ? "opmod-up" : effInitSp < sk.initSp ? "opmod-down" : "opmod-same";
        const costDisp = effSpCost !== sk.spCost ? `${sk.spCost} → <span class="${costCls}">${effSpCost}</span>` : `${sk.spCost}`;
        const initDisp = effInitSp !== sk.initSp ? `${sk.initSp} → <span class="${initCls}">${effInitSp}</span>` : `${sk.initSp}`;
        return `
        <tr>
          <td class="mono">${esc(sk.skillId)}</td>
          <td>${esc(sk.name)}</td>
          <td class="mono">${costDisp}</td>
          <td class="mono">${initDisp}</td>
          <td class="mono">${esc(sk.duration)}</td>
        </tr>`;
      })
      .join("");
  }

  function selectModOperator(op) {
    state.selectedModOp = op || null;
    const head = $("opmod-selected-head");
    const badge = $("opmod-selected-badge");
    const empty = $("opmod-editor-empty");
    const body = $("opmod-editor-body");
    if (!op) {
      head.innerHTML = '<h3 class="sub-title" style="margin:0;">干员面板编辑器</h3><span class="muted small-meta" style="margin:0;">未选中干员</span>';
      badge.classList.add("hidden");
      empty.classList.remove("hidden");
      body.classList.add("hidden");
      return;
    }

    const cid = op.char_id || op.charId || op.id || "";
    const name = op.name || cid;
    const activeMod = op.mod || state.activeMods[cid] || null;
    head.innerHTML = `
      <h3 class="sub-title" style="margin:0;">${esc(name)}</h3>
      <span class="op-stars">${esc(fmtOpStars(op))}</span>
      <span class="mono muted small-meta" style="margin:0;">${esc(cid)}</span>
    `;
    if (activeMod) {
      badge.textContent = "已魔改";
      badge.className = "tag tag-amber";
    } else {
      badge.textContent = "原版";
      badge.className = "tag";
    }
    empty.classList.add("hidden");
    body.classList.remove("hidden");
    writeModFormValues(activeMod);
    renderModPreview();
    renderModOperatorList();
  }

  function renderModOperatorList() {
    const list = $("opmod-op-list");
    if (!list) return;
    if (!state.modOps.length) {
      list.innerHTML = '<div class="empty-cell">未检索到匹配干员</div>';
      return;
    }
    const selId = state.selectedModOp ? (state.selectedModOp.char_id || state.selectedModOp.charId || state.selectedModOp.id) : "";
    list.innerHTML = state.modOps
      .map((op) => {
        const cid = op.char_id || op.charId || op.id || "";
        const name = op.name || cid;
        const prof = op.profession_cn || op.profession || "";
        const isModded = Boolean(op.mod || state.activeMods[cid]);
        const isSel = cid && cid === selId;
        return `
        <div class="item-row opmod-op-row ${isSel ? "selected" : ""}" data-select-op="${esc(cid)}">
          <div class="item-row-main">
            <div class="item-title">
              <span class="op-stars">${esc(fmtOpStars(op))}</span>
              <span>${esc(name)}</span>
              ${isModded ? '<span class="tag tag-amber">已魔改</span>' : ""}
            </div>
            <div class="item-sub mono">${esc(cid)}${prof ? ` · ${esc(prof)}` : ""}</div>
          </div>
          <button class="btn btn-ghost btn-sm" type="button">编辑</button>
        </div>`;
      })
      .join("");

    list.querySelectorAll("[data-select-op]").forEach((row) => {
      row.addEventListener("click", () => {
        const cid = row.dataset.selectOp;
        const found = state.modOps.find((x) => (x.char_id || x.charId || x.id) === cid);
        if (found) selectModOperator(found);
      });
    });
  }

  function normalizeModMap(raw) {
    const map = {};
    if (Array.isArray(raw)) {
      raw.forEach((entry) => {
        if (entry && typeof entry === "object") {
          const cid = entry.char_id || entry.charId || entry.id;
          if (cid) map[cid] = entry.mod && typeof entry.mod === "object" ? entry.mod : entry;
        }
      });
    } else if (raw && typeof raw === "object") {
      Object.entries(raw).forEach(([cid, val]) => {
        if (cid && val && typeof val === "object") map[cid] = val;
      });
    }
    return map;
  }

  function fmtModBadges(mod) {
    if (!mod || typeof mod !== "object") return "";
    const parts = [];
    if (mod.hp_mult != null && Number(mod.hp_mult) !== 1) parts.push(`HP×${mod.hp_mult}`);
    if (mod.atk_mult != null && Number(mod.atk_mult) !== 1) parts.push(`ATK×${mod.atk_mult}`);
    if (mod.def_mult != null && Number(mod.def_mult) !== 1) parts.push(`DEF×${mod.def_mult}`);
    if (mod.res_add) parts.push(`RES${Number(mod.res_add) > 0 ? "+" : ""}${mod.res_add}`);
    if (mod.cost_delta) parts.push(`COST${Number(mod.cost_delta) > 0 ? "+" : ""}${mod.cost_delta}`);
    if (mod.block_add) parts.push(`BLK${Number(mod.block_add) > 0 ? "+" : ""}${mod.block_add}`);
    if (mod.atk_speed_add) parts.push(`ASPD${Number(mod.atk_speed_add) > 0 ? "+" : ""}${mod.atk_speed_add}`);
    if (mod.respawn_mult != null && Number(mod.respawn_mult) !== 1) parts.push(`CD×${mod.respawn_mult}`);
    if (mod.sp_cost_mult != null && Number(mod.sp_cost_mult) !== 1) parts.push(`SP×${mod.sp_cost_mult}`);
    if (mod.init_sp_add) parts.push(`ISP${Number(mod.init_sp_add) > 0 ? "+" : ""}${mod.init_sp_add}`);
    return parts.map((p) => `<span class="chip mono">${esc(p)}</span>`).join("");
  }

  async function searchModOperators(silent = false) {
    const list = $("opmod-op-list");
    if (!list) return;
    const q = $("opmod-search-input") ? $("opmod-search-input").value.trim() : "";
    try {
      const data = await api(`/api/admin/mods/operators${qp({ q, limit: 40 })}`);
      const ops = Array.isArray(data) ? data : (data.operators || data.items || data.data || []);
      state.modOps = ops;
      if (state.selectedModOp) {
        const curId = state.selectedModOp.char_id || state.selectedModOp.charId || state.selectedModOp.id;
        const refreshed = ops.find((x) => (x.char_id || x.charId || x.id) === curId);
        if (refreshed) {
          state.selectedModOp = refreshed;
          writeModFormValues(refreshed.mod || state.activeMods[curId] || null);
          renderModPreview();
        }
      }
      renderModOperatorList();
    } catch (e) {
      list.innerHTML = `<div class="empty-cell">魔改干员接口暂不可用：${esc(e.message)}</div>`;
      if (!silent) toast(`检索干员失败: ${e.message}`, "err");
    }
  }

  async function loadActiveMods(silent = false) {
    const list = $("opmod-active-list");
    if (!list) return;
    try {
      const data = await api("/api/admin/mods/active");
      const rawMods = data.mods || data.entries || data.operators || {};
      const modMap = normalizeModMap(rawMods);
      state.activeMods = modMap;

      const entries = Object.entries(modMap);
      const count = data.count ?? data.active_count ?? entries.length;
      const rev = data.revision ?? data.rev ?? 0;
      state.activeModsRev = rev;

      const loaderOn = Boolean(data.loader_enabled ?? data.ab_loader_enabled ?? data.enabled ?? false);
      state.modLoaderEnabled = loaderOn;
      const packs = Array.isArray(data.ab_packs) ? data.ab_packs : [];
      state.modAbPacks = packs;

      $("opmod-active-cnt-tag").textContent = `${count} 项魔改`;
      $("opmod-rev-tag").textContent = `REV ${rev}`;
      $("opmod-active-summary").textContent = `${count} 项 · rev ${rev}`;
      const loaderTag = $("opmod-loader-tag");
      loaderTag.textContent = loaderOn ? "AB 加载器: ON" : "AB 加载器: OFF";
      loaderTag.className = loaderOn ? "tag tag-emerald" : "tag";
      $("opmod-loader-enabled").checked = loaderOn;

      const packsEl = $("opmod-ab-packs");
      if (!packs.length) {
        packsEl.innerHTML = '<span class="muted small-meta" style="margin:0;">暂无 .dat 资源包</span>';
      } else {
        packsEl.innerHTML = packs
          .map((pk) => {
            if (typeof pk === "string") return `<span class="chip mono">${esc(pk)}</span>`;
            const nm = pk.filename || pk.name || pk.id || "pack.dat";
            const sz = pk.size ?? pk.size_bytes;
            return `<span class="chip mono">${esc(nm)}${sz != null ? ` (${esc(fmtBytes(sz))})` : ""}</span>`;
          })
          .join("");
      }

      if (!entries.length) {
        list.innerHTML = '<div class="empty-cell">当前没有已生效的干员魔改</div>';
      } else {
        list.innerHTML = entries
          .map(([cid, mod]) => {
            const name = mod.name || cid;
            const note = mod.note ? `<div class="item-sub">${esc(mod.note)}</div>` : "";
            return `
            <div class="item-row">
              <div class="item-row-main">
                <div class="item-title">
                  <span>${esc(name)}</span>
                  <span class="mono muted">${esc(cid)}</span>
                </div>
                <div class="chip-list opmod-stat-chips">${fmtModBadges(mod) || '<span class="chip">自定义参数</span>'}</div>
                ${note}
              </div>
              <div class="inline-group">
                <button class="btn btn-cyan btn-sm" data-edit-mod="${esc(cid)}">编辑</button>
                <button class="btn btn-rose btn-sm" data-del-mod="${esc(cid)}">还原</button>
              </div>
            </div>`;
          })
          .join("");

        list.querySelectorAll("[data-edit-mod]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const cid = btn.dataset.editMod;
            let op = state.modOps.find((x) => (x.char_id || x.charId || x.id) === cid);
            if (!op) {
              try {
                const res = await api(`/api/admin/mods/operators${qp({ q: cid, limit: 10 })}`);
                const ops = Array.isArray(res) ? res : (res.operators || res.items || res.data || []);
                op = ops.find((x) => (x.char_id || x.charId || x.id) === cid) || ops[0];
              } catch (e) {
                toast(`加载干员 ${cid} 失败: ${e.message}`, "err");
                return;
              }
            }
            if (op) selectModOperator(op);
          });
        });

        list.querySelectorAll("[data-del-mod]").forEach((btn) => {
          btn.addEventListener("click", () => deleteOperatorMod(btn.dataset.delMod));
        });
      }

      if (state.selectedModOp) {
        const curId = state.selectedModOp.char_id || state.selectedModOp.charId || state.selectedModOp.id;
        const badge = $("opmod-selected-badge");
        if (state.activeMods[curId]) {
          badge.textContent = "已魔改";
          badge.className = "tag tag-amber";
        } else {
          badge.textContent = "原版";
          badge.className = "tag";
        }
      }
      renderModOperatorList();
    } catch (e) {
      list.innerHTML = `<div class="empty-cell">已生效魔改接口暂不可用：${esc(e.message)}</div>`;
      if (!silent) toast(`读取魔改状态失败: ${e.message}`, "err");
    }
  }

  async function saveOperatorMod(preset = null) {
    const op = state.selectedModOp;
    if (!op) {
      toast("请先选择一名干员", "err");
      return;
    }
    const cid = op.char_id || op.charId || op.id;
    const payload = preset ? { char_id: cid, preset } : { char_id: cid, ...readModFormValues() };
    try {
      const res = await api("/api/admin/mods/operator", {
        method: "POST",
        body: payload,
      });
      const updatedMod = res.mod || (preset ? null : readModFormValues());
      if (updatedMod) {
        op.mod = updatedMod;
        state.activeMods[cid] = updatedMod;
        writeModFormValues(updatedMod);
        renderModPreview();
      }
      toast(preset ? `已应用预设 ${preset} -> ${cid}` : `已保存干员魔改: ${cid}`, "ok");
      await loadActiveMods(true);
      await searchModOperators(true);
    } catch (e) {
      toast(`保存魔改失败: ${e.message}`, "err");
    }
  }

  async function deleteOperatorMod(cid) {
    if (!cid) return;
    try {
      await api(`/api/admin/mods/operator/${encodeURIComponent(cid)}`, {
        method: "DELETE",
      });
      delete state.activeMods[cid];
      const match = state.modOps.find((x) => (x.char_id || x.charId || x.id) === cid);
      if (match) match.mod = null;
      if (state.selectedModOp && (state.selectedModOp.char_id || state.selectedModOp.charId || state.selectedModOp.id) === cid) {
        state.selectedModOp.mod = null;
        writeModFormValues(null);
        renderModPreview();
      }
      toast(`已还原干员: ${cid}`, "ok");
      await loadActiveMods(true);
    } catch (e) {
      toast(`还原干员失败: ${e.message}`, "err");
    }
  }

  async function resetAllMods() {
    if (!window.confirm("确定要清空全部干员魔改吗？此操作无法撤销。")) return;
    try {
      await api("/api/admin/mods/reset-all", { method: "POST" });
      state.activeMods = {};
      state.modOps.forEach((op) => {
        op.mod = null;
      });
      if (state.selectedModOp) {
        state.selectedModOp.mod = null;
        writeModFormValues(null);
        renderModPreview();
      }
      toast("已清空全部干员魔改", "ok");
      await loadActiveMods(true);
    } catch (e) {
      toast(`清空魔改失败: ${e.message}`, "err");
    }
  }

  function exportModsJson() {
    const out = { mods: state.activeMods || {} };
    $("opmod-json-textarea").value = JSON.stringify(out, null, 2);
    toast("已导出当前魔改 JSON 到文本框", "ok");
  }

  async function importModsJson() {
    const raw = $("opmod-json-textarea").value.trim();
    if (!raw) {
      toast("请先在文本框中粘贴魔改 JSON", "err");
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      toast(`JSON 解析失败: ${e.message}`, "err");
      return;
    }
    const mods = parsed && typeof parsed === "object" && parsed.mods && typeof parsed.mods === "object"
      ? parsed.mods
      : parsed;
    const replace = $("opmod-import-replace").checked;
    try {
      await api("/api/admin/mods/import", {
        method: "POST",
        body: { mods, replace },
      });
      toast("已导入魔改方案", "ok");
      await loadActiveMods(true);
      await searchModOperators(true);
    } catch (e) {
      toast(`导入魔改失败: ${e.message}`, "err");
    }
  }

  async function toggleModLoader(enabled) {
    try {
      await api("/api/admin/mods/toggle-loader", {
        method: "POST",
        body: { enabled: Boolean(enabled) },
      });
      toast(`AB .dat Mod 加载器已${enabled ? "开启" : "关闭"}`, "ok");
      await loadActiveMods(true);
    } catch (e) {
      $("opmod-loader-enabled").checked = !enabled;
      toast(`切换加载器失败: ${e.message}`, "err");
    }
  }

  async function loadReplays(silent = false) {
    const tbody = $("replay-tbody");
    if (!tbody) return;
    try {
      const data = await api(`/api/admin/replays${qp({ player_id: state.playerId })}`);
      const list = Array.isArray(data) ? data : (data.replays || data.items || data.stages || []);
      state.replays = list;
      $("replay-cnt-tag").textContent = `${list.length} 条录像`;
      if (!list.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">当前存档暂无战斗录像</td></tr>';
        return;
      }
      tbody.innerHTML = list
        .map((it) => {
          const stageId = it.stage_id || it.stageId || "";
          const code = it.code || "--";
          const name = it.name || "--";
          const sizeVal = it.size ?? it.size_bytes;
          const upd = typeof it.updated_at === "number"
            ? fmtTime(it.updated_at)
            : typeof it.mtime === "number"
              ? fmtTime(it.mtime)
              : (it.updated_at || it.updated || "--");
          return `
          <tr>
            <td class="mono">${esc(code)}</td>
            <td>${esc(name)}</td>
            <td class="mono">${esc(stageId)}</td>
            <td class="mono">${esc(fmtBytes(sizeVal))}</td>
            <td class="mono muted">${esc(upd)}</td>
            <td>
              <div class="inline-group">
                <button class="btn btn-cyan btn-sm" data-export-replay="${esc(stageId)}">导出</button>
                <button class="btn btn-rose btn-sm" data-del-replay="${esc(stageId)}">删除</button>
              </div>
            </td>
          </tr>`;
        })
        .join("");

      tbody.querySelectorAll("[data-export-replay]").forEach((btn) => {
        btn.addEventListener("click", () => exportReplay(btn.dataset.exportReplay));
      });
      tbody.querySelectorAll("[data-del-replay]").forEach((btn) => {
        btn.addEventListener("click", () => deleteReplay(btn.dataset.delReplay));
      });
    } catch (e) {
      $("replay-cnt-tag").textContent = "--";
      tbody.innerHTML = `<tr><td colspan="6" class="empty-cell">录像接口暂不可用：${esc(e.message)}</td></tr>`;
      if (!silent) toast(`加载录像列表失败: ${e.message}`, "err");
    }
  }

  async function exportReplay(stageId) {
    if (!stageId) return;
    try {
      const data = await api(`/api/admin/replays/${encodeURIComponent(stageId)}${qp({ player_id: state.playerId })}`);
      $("replay-stage-input").value = stageId;
      const decoded = data && (data.decoded ?? data.replay ?? data.battle_replay ?? data.battleReplay ?? data);
      $("replay-json-textarea").value = typeof decoded === "string"
        ? decoded
        : JSON.stringify(decoded, null, 2);
      toast(`已导出录像: ${stageId}`, "ok");
    } catch (e) {
      toast(`导出录像失败: ${e.message}`, "err");
    }
  }

  async function importReplay() {
    const stageId = $("replay-stage-input").value.trim();
    const raw = $("replay-json-textarea").value.trim();
    if (!stageId) {
      toast("请填写目标关卡 stage_id", "err");
      return;
    }
    if (!raw) {
      toast("请粘贴录像 JSON 或编码字符串", "err");
      return;
    }
    let body = { player_id: state.playerId };
    let parsed = null;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      parsed = null;
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      if (typeof parsed.battleReplay === "string") {
        body.battle_replay = parsed.battleReplay;
      } else if (parsed.decoded && typeof parsed.decoded === "object") {
        body.replay = parsed.decoded;
      } else {
        body.replay = parsed;
      }
    } else {
      body.battle_replay = raw;
    }

    try {
      await api(`/api/admin/replays/${encodeURIComponent(stageId)}`, {
        method: "POST",
        body,
      });
      toast(`已导入代理录像: ${stageId}`, "ok");
      await loadReplays(true);
    } catch (e) {
      toast(`导入录像失败: ${e.message}`, "err");
    }
  }

  async function deleteReplay(stageId) {
    if (!stageId) return;
    if (!window.confirm(`确定删除关卡 ${stageId} 的代理录像吗？`)) return;
    try {
      await api(`/api/admin/replays/${encodeURIComponent(stageId)}${qp({ player_id: state.playerId })}`, {
        method: "DELETE",
      });
      toast(`已删除录像: ${stageId}`, "ok");
      await loadReplays(true);
    } catch (e) {
      toast(`删除录像失败: ${e.message}`, "err");
    }
  }

  async function loadTopologyStatus(silent = false) {
    const tbody = $("topo-tbody");
    const noteBox = $("topo-note-box");
    if (!tbody) return;
    try {
      const data = await api("/api/admin/rlv2/topology-status");
      const rawThemes = data.themes || data.items || {};
      const entries = Array.isArray(rawThemes)
        ? rawThemes.map((t) => [t.theme || t.id || t.theme_id || "--", t])
        : Object.entries(rawThemes);
      $("topo-theme-cnt-tag").textContent = `${entries.length} 个主题`;
      if (!entries.length) {
        tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">暂无肉鸽拓扑数据</td></tr>';
      } else {
        tbody.innerHTML = entries
          .map(([tid, info]) => {
            const obj = info && typeof info === "object" ? info : { zone_count: info };
            const count = obj.zone_count ?? obj.zones ?? obj.count ?? "--";
            const src = obj.source || obj.origin || "--";
            const note = obj.note || obj.desc || "";
            return `
            <tr>
              <td class="mono">${esc(obj.name ? `${obj.name} (${tid})` : tid)}</td>
              <td class="mono">${esc(count)}</td>
              <td><span class="tag">${esc(src)}</span></td>
              <td class="muted">${esc(note || "--")}</td>
            </tr>`;
          })
          .join("");
      }
      if (data.note) {
        noteBox.textContent = data.note;
        noteBox.classList.remove("hidden");
      } else {
        noteBox.classList.add("hidden");
      }
    } catch (e) {
      $("topo-theme-cnt-tag").textContent = "--";
      tbody.innerHTML = `<tr><td colspan="4" class="empty-cell">拓扑状态接口暂不可用：${esc(e.message)}</td></tr>`;
      noteBox.classList.add("hidden");
      if (!silent) toast(`加载拓扑状态失败: ${e.message}`, "err");
    }
  }

  async function loadLanInfo(silent = false) {
    const tag = $("lan-status-tag");
    const ipList = $("lan-ip-list");
    if (!tag || !ipList) return;
    try {
      const data = await api("/api/admin/network/lan-info");
      const gameHost = stripScheme(data.game_host || "127.0.0.1");
      const gamePort = data.game_port ?? "--";
      const adminHost = stripScheme(data.admin_host || "127.0.0.1");
      const adminPort = data.admin_port ?? "--";

      $("lan-game-bind").textContent = `${gameHost}:${gamePort}`;
      $("lan-admin-bind").textContent = `${adminHost}:${adminPort}`;

      const lanEnabled = Boolean(
        data.lan_enabled ??
        data.is_lan_exposed ??
        data.enabled ??
        (gameHost === "0.0.0.0" || gameHost === "::")
      );
      tag.textContent = lanEnabled ? "LAN 已开启" : "仅本机监听";
      tag.className = lanEnabled ? "tag tag-emerald" : "tag tag-amber";
      $("lan-mode-val").textContent = lanEnabled ? "允许局域网接入" : "仅限本机访问";

      const rawIps = data.lan_addresses || data.addresses || data.lan_ips || data.detected_ips || data.ips || [];
      const addrs = (Array.isArray(rawIps) ? rawIps : [])
        .map((it) => {
          if (typeof it === "string") {
            const clean = stripScheme(it);
            return clean.includes(":") ? clean : `${clean}:${gamePort}`;
          }
          if (it && typeof it === "object") {
            if (it.addr || it.address || it.endpoint) return stripScheme(it.addr || it.address || it.endpoint);
            const ip = stripScheme(it.ip || it.host || "");
            const port = it.port ?? gamePort;
            return ip ? `${ip}:${port}` : "";
          }
          return "";
        })
        .filter(Boolean);

      if (!addrs.length) {
        ipList.innerHTML = '<span class="muted small-meta" style="margin:0;">未探测到可用局域网地址</span>';
      } else {
        ipList.innerHTML = addrs.map((a) => `<span class="lan-ip-chip">${esc(a)}</span>`).join("");
      }
    } catch (e) {
      tag.textContent = "接口不可用";
      tag.className = "tag tag-rose";
      $("lan-game-bind").textContent = "--";
      $("lan-admin-bind").textContent = "--";
      $("lan-mode-val").textContent = "--";
      ipList.innerHTML = `<span class="muted small-meta" style="margin:0;">网络信息接口暂不可用：${esc(e.message)}</span>`;
      if (!silent) toast(`加载局域网信息失败: ${e.message}`, "err");
    }
  }

  function loadModSandboxAll() {
    Promise.allSettled([
      loadActiveMods(true),
      searchModOperators(true),
      loadReplays(true),
      loadTopologyStatus(true),
      loadLanInfo(true),
    ]);
  }

  // -------------------------------------------------------------------------
  // Tab 10: Roguelike Studio, Rules, Tech Tree & Battle DPS Reports
  // -------------------------------------------------------------------------
  function currentPlayer() {
    return state.playerId || "";
  }

  const STUDIO_GRID_COLS = 8;
  const STUDIO_GRID_ROWS = 5;
  const STUDIO_PAD_X = 72;
  const STUDIO_STEP_X = 105;
  const STUDIO_PAD_Y = 58;
  const STUDIO_STEP_Y = 75;
  const STUDIO_NODE_R = 23;

  const STUDIO_NODE_TYPES = {
    BATTLE: { short: "战斗", label: "BATTLE 战斗", color: "#f59e0b", fill: "#2d1f0b", stroke: "#f59e0b" },
    ELITE: { short: "紧急", label: "ELITE 紧急", color: "#ef4444", fill: "#2f1215", stroke: "#ef4444" },
    BOSS: { short: "首领", label: "BOSS 首领", color: "#fbbf24", fill: "#450a0a", stroke: "#dc2626", isBoss: true },
    SHOP: { short: "商店", label: "SHOP 商店", color: "#22d3ee", fill: "#0c2530", stroke: "#22d3ee" },
    REST: { short: "休整", label: "REST 休整", color: "#10b981", fill: "#0b2920", stroke: "#10b981" },
    ENCOUNTER: { short: "事件", label: "ENCOUNTER 事件", color: "#a78bfa", fill: "#1f1836", stroke: "#a78bfa" },
    TREASURE: { short: "宝藏", label: "TREASURE 宝藏", color: "#fbbf24", fill: "#2f2509", stroke: "#fbbf24" },
    WISH: { short: "祈愿", label: "WISH 祈愿", color: "#f472b6", fill: "#2e1222", stroke: "#f472b6" },
    SACRIFICE: { short: "献祭", label: "SACRIFICE 献祭", color: "#fb7185", fill: "#30121a", stroke: "#fb7185" },
    BATTLE_SHOP: { short: "战商", label: "BATTLE_SHOP 战商", color: "#2dd4bf", fill: "#0d2926", stroke: "#2dd4bf" },
    PORTAL: { short: "传送", label: "PORTAL 传送", color: "#818cf8", fill: "#181d38", stroke: "#818cf8" },
  };

  const STUDIO_TECH_BRANCHES = [
    { key: "economy", label: "经济", tagClass: "tag-amber", aliases: ["economy", "econ", "gold", "经济"] },
    { key: "recruit", label: "招募", tagClass: "tag", aliases: ["recruit", "recruitment", "squad", "招募"] },
    { key: "combat", label: "战力", tagClass: "tag-rose", aliases: ["combat", "power", "battle", "战力"] },
    { key: "explore", label: "探索", tagClass: "tag-emerald", aliases: ["explore", "exploration", "map", "探索"] },
  ];

  function studioNodeIdFor(x, y) {
    return x === 0 ? String(y) : `${x}0${y}`;
  }

  function studioGridToPx(x, y) {
    return {
      cx: STUDIO_PAD_X + x * STUDIO_STEP_X,
      cy: STUDIO_PAD_Y + y * STUDIO_STEP_Y,
    };
  }

  function studioPxToGrid(px, py) {
    const x = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round((px - STUDIO_PAD_X) / STUDIO_STEP_X)));
    const y = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round((py - STUDIO_PAD_Y) / STUDIO_STEP_Y)));
    return { x, y };
  }

  function studioStageTail(stageId) {
    if (!stageId) return "";
    const parts = String(stageId).split("_");
    if (parts.length >= 2) {
      const tail = parts.slice(-2).join("_");
      return tail.length <= 10 ? tail : tail.slice(-10);
    }
    const s = String(stageId);
    return s.length <= 10 ? s : s.slice(-10);
  }

  function studioNodeMeta(type) {
    const key = String(type || "BATTLE").toUpperCase();
    return STUDIO_NODE_TYPES[key] || STUDIO_NODE_TYPES.BATTLE;
  }

  function studioClonePack(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const bonus = src.start_bonus || {};
    const rawZones = Array.isArray(src.zones) ? src.zones : [];
    const zones = rawZones.length
      ? rawZones.map((z, idx) => {
          const zNodes = Array.isArray(z.nodes) ? z.nodes : [];
          return {
            zone: Number(z.zone ?? z.index ?? idx + 1) || idx + 1,
            name: z.name || "",
            nodes: zNodes.map((n) => {
              const nx = Math.max(0, Math.min(STUDIO_GRID_COLS - 1, Math.round(safeNum(n.x ?? n.pos?.x, 0))));
              const ny = Math.max(0, Math.min(STUDIO_GRID_ROWS - 1, Math.round(safeNum(n.y ?? n.pos?.y, 2))));
              const nid = n.id != null && String(n.id) !== "" ? String(n.id) : studioNodeIdFor(nx, ny);
              const nextRaw = Array.isArray(n.next) ? n.next : Array.isArray(n.edges) ? n.edges : [];
              return {
                id: nid,
                x: nx,
                y: ny,
                type: STUDIO_NODE_TYPES[String(n.type || "BATTLE").toUpperCase()] ? String(n.type).toUpperCase() : "BATTLE",
                zone_end: Boolean(n.zone_end ?? n.zoneEnd),
                stage_id: n.stage_id ?? n.stageId ?? "",
                next: [...new Set(nextRaw.map((e) => String(e)))],
              };
            }),
          };
        })
      : [{ zone: 1, name: "", nodes: [] }];
    return {
      id: String(src.id || ""),
      name: String(src.name || "未命名地图包"),
      theme: String(src.theme || "rogue_5"),
      desc: String(src.desc || ""),
      builtin: Boolean(src.builtin ?? src.is_builtin),
      start_bonus: {
        gold: Math.max(0, Math.round(safeNum(bonus.gold, 0))),
        hope: Math.max(0, Math.round(safeNum(bonus.hope, 0))),
        hp: Math.max(0, Math.round(safeNum(bonus.hp, 0))),
        shield: Math.max(0, Math.round(safeNum(bonus.shield, 0))),
      },
      zones,
    };
  }

  function studioCreateStarterPack() {
    const suffix = Date.now().toString(36).slice(-4);
    return {
      id: `custom_${suffix}`,
      name: `自制肉鸽路线 ${suffix.toUpperCase()}`,
      theme: "rogue_5",
      desc: "自定义分层路线示例",
      builtin: false,
      start_bonus: { gold: 20, hope: 6, hp: 5, shield: 3 },
      zones: [
        {
          zone: 1,
          name: "",
          nodes: [
            { id: "2", x: 0, y: 2, type: "BATTLE", zone_end: false, stage_id: "", next: ["101", "103"] },
            { id: "101", x: 1, y: 1, type: "ELITE", zone_end: false, stage_id: "", next: ["202"] },
            { id: "103", x: 1, y: 3, type: "ENCOUNTER", zone_end: false, stage_id: "", next: ["202"] },
            { id: "202", x: 2, y: 2, type: "SHOP", zone_end: false, stage_id: "", next: ["301", "303"] },
            { id: "301", x: 3, y: 1, type: "TREASURE", zone_end: false, stage_id: "", next: ["402"] },
            { id: "303", x: 3, y: 3, type: "REST", zone_end: false, stage_id: "", next: ["402"] },
            { id: "402", x: 4, y: 2, type: "BOSS", zone_end: true, stage_id: "", next: [] },
          ],
        },
      ],
    };
  }

  function studioCurrentZone() {
    if (!state.studioPack || !Array.isArray(state.studioPack.zones) || !state.studioPack.zones.length) {
      return null;
    }
    const idx = Math.max(0, Math.min(state.studioPack.zones.length - 1, state.studioZoneIdx));
    state.studioZoneIdx = idx;
    return state.studioPack.zones[idx];
  }

  function studioSyncPackInputsFromState() {
    const p = state.studioPack;
    if (!p) return;
    $("studio-pack-id").value = p.id || "";
    $("studio-pack-name").value = p.name || "";
    $("studio-pack-theme").value = p.theme || "rogue_5";
    $("studio-pack-desc").value = p.desc || "";
    $("studio-bonus-gold").value = p.start_bonus.gold;
    $("studio-bonus-hope").value = p.start_bonus.hope;
    $("studio-bonus-hp").value = p.start_bonus.hp;
    $("studio-bonus-shield").value = p.start_bonus.shield;

    const modeTag = $("studio-pack-mode-tag");
    modeTag.textContent = p.builtin ? "内置包 (只读模板)" : "自制包 (可编辑)";
    modeTag.className = p.builtin ? "tag tag-amber" : "tag tag-emerald";

    const delBtn = $("btn-studio-delete-pack");
    delBtn.disabled = Boolean(p.builtin);
    delBtn.title = p.builtin ? "内置包不可删除，可修改 ID 后另存为自制包" : "删除当前自制包";

    const totalNodes = p.zones.reduce((acc, z) => acc + (z.nodes ? z.nodes.length : 0), 0);
    $("studio-pack-stats-tag").textContent = `${p.zones.length} 层 · ${totalNodes} 节点`;
  }

  function studioReadPackInputsToState() {
    if (!state.studioPack) return;
    state.studioPack.id = $("studio-pack-id").value.trim();
    state.studioPack.name = $("studio-pack-name").value.trim() || "未命名地图包";
    state.studioPack.theme = $("studio-pack-theme").value || "rogue_5";
    state.studioPack.desc = $("studio-pack-desc").value.trim();
    state.studioPack.start_bonus = {
      gold: Math.max(0, Math.round(safeNum($("studio-bonus-gold").value, 0))),
      hope: Math.max(0, Math.round(safeNum($("studio-bonus-hope").value, 0))),
      hp: Math.max(0, Math.round(safeNum($("studio-bonus-hp").value, 0))),
      shield: Math.max(0, Math.round(safeNum($("studio-bonus-shield").value, 0))),
    };
  }

  function studioRenderLegend() {
    const el = $("studio-node-legend");
    if (!el) return;
    el.innerHTML = Object.entries(STUDIO_NODE_TYPES)
      .map(
        ([k, m]) =>
          `<span class="studio-legend-item"><span class="studio-legend-dot" style="background:${m.color};"></span>${esc(m.short)}(${esc(k)})</span>`
      )
      .join("");
  }

  function studioRenderPackSelects() {
    const sel = $("studio-pack-select");
    const ruleSel = $("studio-rule-active-pack");
    const curPackId = state.studioPack ? state.studioPack.id : "";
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

  function studioRenderZoneTabs() {
    const bar = $("studio-zone-tabs");
    if (!bar || !state.studioPack) return;
    bar.innerHTML = state.studioPack.zones
      .map((z, idx) => {
        const active = idx === state.studioZoneIdx ? "active" : "";
        const cnt = z.nodes ? z.nodes.length : 0;
        return `<button type="button" class="studio-zone-tab ${active}" data-zone-idx="${idx}">Zone ${idx + 1} (${cnt})</button>`;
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

  function studioEdgeCoords(srcNode, dstNode) {
    const a = studioGridToPx(srcNode.x, srcNode.y);
    const b = studioGridToPx(dstNode.x, dstNode.y);
    const dx = b.cx - a.cx;
    const dy = b.cy - a.cy;
    const dist = Math.hypot(dx, dy) || 1;
    const srcR = studioNodeMeta(srcNode.type).isBoss ? 30 : STUDIO_NODE_R + 2;
    const dstR = studioNodeMeta(dstNode.type).isBoss ? 33 : STUDIO_NODE_R + 6;
    return {
      x1: a.cx + (dx / dist) * srcR,
      y1: a.cy + (dy / dist) * srcR,
      x2: b.cx - (dx / dist) * dstR,
      y2: b.cy - (dy / dist) * dstR,
    };
  }

  function studioRenderSvg() {
    const svg = $("studio-map-svg");
    if (!svg) return;
    svg.classList.toggle("link-mode", Boolean(state.studioLinkMode));
    const zone = studioCurrentZone();
    const nodes = zone && Array.isArray(zone.nodes) ? zone.nodes : [];
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));

    const parts = [];
    parts.push(
      '<defs>' +
        '<marker id="studio-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
        '<path d="M 0 1 L 10 5 L 0 9 z" fill="#38bdf8" />' +
        "</marker>" +
        '<marker id="studio-arrow-sel" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">' +
        '<path d="M 0 1 L 10 5 L 0 9 z" fill="#fbbf24" />' +
        "</marker>" +
        "</defs>"
    );

    // Subtle tactical grid lines
    parts.push('<g class="studio-grid-layer">');
    for (let x = 0; x < STUDIO_GRID_COLS; x++) {
      const px = STUDIO_PAD_X + x * STUDIO_STEP_X;
      parts.push(`<line x1="${px}" y1="30" x2="${px}" y2="386" stroke="#1e293b" stroke-width="1" stroke-dasharray="3,5" />`);
      parts.push(
        `<text x="${px}" y="22" text-anchor="middle" fill="#64748b" font-size="10" font-family="Consolas, monospace">X${x}</text>`
      );
      parts.push(
        `<text x="${px}" y="406" text-anchor="middle" fill="#475569" font-size="10" font-family="Consolas, monospace">X${x}</text>`
      );
    }
    for (let y = 0; y < STUDIO_GRID_ROWS; y++) {
      const py = STUDIO_PAD_Y + y * STUDIO_STEP_Y;
      parts.push(`<line x1="36" y1="${py}" x2="844" y2="${py}" stroke="#1e293b" stroke-width="1" stroke-dasharray="3,5" />`);
      parts.push(
        `<text x="20" y="${py + 4}" text-anchor="middle" fill="#64748b" font-size="10" font-family="Consolas, monospace">Y${y}</text>`
      );
    }
    for (let x = 0; x < STUDIO_GRID_COLS; x++) {
      for (let y = 0; y < STUDIO_GRID_ROWS; y++) {
        const { cx, cy } = studioGridToPx(x, y);
        parts.push(`<circle cx="${cx}" cy="${cy}" r="2.2" fill="#334155" />`);
      }
    }
    parts.push("</g>");

    // Directed edges
    parts.push('<g id="studio-edges-layer">');
    nodes.forEach((src) => {
      (src.next || []).forEach((tid) => {
        const dst = nodeMap.get(String(tid));
        if (!dst) return;
        const c = studioEdgeCoords(src, dst);
        const hi = src.id === state.studioSelectedNodeId || dst.id === state.studioSelectedNodeId;
        const stroke = hi ? "#fbbf24" : "#38bdf8";
        const opacity = hi ? "0.95" : "0.62";
        const marker = hi ? "url(#studio-arrow-sel)" : "url(#studio-arrow)";
        parts.push(
          `<line class="studio-edge-line" data-src="${esc(src.id)}" data-dst="${esc(dst.id)}" x1="${c.x1.toFixed(1)}" y1="${c.y1.toFixed(1)}" x2="${c.x2.toFixed(1)}" y2="${c.y2.toFixed(1)}" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="${hi ? 2.4 : 1.7}" marker-end="${marker}" />`
        );
      });
    });
    parts.push("</g>");

    // Nodes
    parts.push('<g id="studio-nodes-layer">');
    nodes.forEach((n) => {
      const m = studioNodeMeta(n.type);
      const { cx, cy } = studioGridToPx(n.x, n.y);
      const isSelected = n.id === state.studioSelectedNodeId;
      const isLinkSrc = state.studioLinkMode && n.id === state.studioLinkSourceId;
      const tail = studioStageTail(n.stage_id);
      const label = tail || n.id;

      let inner = "";
      if (isLinkSrc) {
        inner += `<circle cx="0" cy="0" r="${m.isBoss ? 36 : 31}" fill="none" stroke="#f59e0b" stroke-width="2.2" stroke-dasharray="5,3" />`;
      } else if (isSelected) {
        inner += `<circle cx="0" cy="0" r="${m.isBoss ? 35 : 29}" fill="none" stroke="#38bdf8" stroke-width="2.2" />`;
      }
      if (m.isBoss) {
        inner += `<circle cx="0" cy="0" r="29" fill="none" stroke="#fbbf24" stroke-width="2.4" />`;
        inner += `<circle class="studio-node-body" cx="0" cy="0" r="${STUDIO_NODE_R}" fill="${m.fill}" stroke="${m.stroke}" stroke-width="2.4" />`;
      } else {
        inner += `<circle class="studio-node-body" cx="0" cy="0" r="${STUDIO_NODE_R}" fill="${m.fill}" stroke="${m.stroke}" stroke-width="2.2" />`;
      }
      inner += `<text x="0" y="4" text-anchor="middle" fill="#f8fafc" font-size="11" font-weight="700">${esc(m.short)}</text>`;
      inner += `<text x="0" y="${m.isBoss ? 41 : 35}" text-anchor="middle" fill="#cbd5e1" font-size="9.5" font-family="Consolas, monospace">${esc(label)}</text>`;
      if (n.zone_end) {
        inner += `<g transform="translate(18,-18)">`;
        inner += `<circle cx="0" cy="0" r="9.5" fill="#78350f" stroke="#fbbf24" stroke-width="1.5" />`;
        inner += `<text x="0" y="3.5" text-anchor="middle" fill="#fde68a" font-size="10" font-weight="700">★</text>`;
        inner += `</g>`;
      }
      parts.push(
        `<g class="studio-node-group" data-node-id="${esc(n.id)}" transform="translate(${cx},${cy})">${inner}</g>`
      );
    });
    parts.push("</g>");

    if (!nodes.length) {
      parts.push(
        '<text x="440" y="210" text-anchor="middle" fill="#64748b" font-size="14">当前层暂无节点，点击上方「+ 添加节点」开始设计路线</text>'
      );
    }

    svg.innerHTML = parts.join("");

    // Wire node interactions
    svg.querySelectorAll(".studio-node-group").forEach((g) => {
      g.addEventListener("pointerdown", (ev) => studioOnNodePointerDown(ev, g.dataset.nodeId));
    });
  }

  function studioClientToSvgPoint(ev) {
    const svg = $("studio-map-svg");
    const rect = svg.getBoundingClientRect();
    const scaleX = 880 / (rect.width || 880);
    const scaleY = 420 / (rect.height || 420);
    return {
      x: (ev.clientX - rect.left) * scaleX,
      y: (ev.clientY - rect.top) * scaleY,
    };
  }

  function studioOnNodePointerDown(ev, nodeId) {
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

  function studioOnSvgPointerMove(ev) {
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
      const srcR = studioNodeMeta(sn.type).isBoss ? 30 : STUDIO_NODE_R + 2;
      const dstR = studioNodeMeta(dn.type).isBoss ? 33 : STUDIO_NODE_R + 6;
      line.setAttribute("x1", (a.cx + (dx / dist) * srcR).toFixed(1));
      line.setAttribute("y1", (a.cy + (dy / dist) * srcR).toFixed(1));
      line.setAttribute("x2", (b.cx - (dx / dist) * dstR).toFixed(1));
      line.setAttribute("y2", (b.cy - (dy / dist) * dstR).toFixed(1));
    });
  }

  function studioOnSvgPointerUp(ev) {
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
          toast(`节点已移动至 (${target.x}, ${target.y}) [ID: ${newId}]`, "ok");
        }
      }
    }
    studioRenderEditor();
  }

  function studioHandleLinkClick(nodeId) {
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
    state.studioSelectedNodeId = src.id;
    state.studioLinkSourceId = "";
    $("studio-canvas-hint").textContent = "连线模式：点击源节点再点击目标节点";
    studioRenderEditor();
  }

  function studioRenderInspector() {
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
    $("studio-ins-stage").value = node.stage_id || "";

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
          studioRenderEditor();
        });
      });
    }
  }

  function studioRenderEditor() {
    studioSyncPackInputsFromState();
    studioRenderZoneTabs();
    studioRenderSvg();
    studioRenderInspector();
    $("btn-studio-link-mode").classList.toggle("active", Boolean(state.studioLinkMode));
  }

  function studioAddNode() {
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
    zone.nodes.push({ id, x: placed.x, y: placed.y, type: "BATTLE", zone_end: false, stage_id: "", next: [] });
    state.studioSelectedNodeId = id;
    studioRenderEditor();
    toast(`已添加节点 ${id} (${placed.x}, ${placed.y})`, "ok");
  }

  function studioDeleteSelectedNode() {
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
    studioRenderEditor();
    toast(`已删除节点 ${targetId}`, "ok");
  }

  function studioAutoLayout() {
    const zone = studioCurrentZone();
    if (!zone || !zone.nodes.length) return;
    const nodes = zone.nodes;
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

    const idMap = new Map();
    const occupied = new Set();
    const rowOrders = {
      1: [2],
      2: [1, 3],
      3: [0, 2, 4],
      4: [0, 1, 3, 4],
      5: [0, 1, 2, 3, 4],
    };

    cols.forEach((colNodes, x) => {
      colNodes.sort((a, b) => a.y - b.y);
      const preferred = rowOrders[colNodes.length] || [2, 1, 3, 0, 4];
      colNodes.forEach((n, idx) => {
        let tx = x;
        let ty = preferred[idx] !== undefined ? preferred[idx] : idx % STUDIO_GRID_ROWS;
        while (occupied.has(`${tx},${ty}`)) {
          ty = (ty + 1) % STUDIO_GRID_ROWS;
          if (ty === 0) tx = Math.min(STUDIO_GRID_COLS - 1, tx + 1);
          if (occupied.has(`${tx},${ty}`) && tx === STUDIO_GRID_COLS - 1 && ty === STUDIO_GRID_ROWS - 1) break;
        }
        occupied.add(`${tx},${ty}`);
        const newId = studioNodeIdFor(tx, ty);
        idMap.set(n.id, newId);
        n.x = tx;
        n.y = ty;
      });
    });

    nodes.forEach((n) => {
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
    studioRenderEditor();
    toast("已完成拓扑自动排版", "ok");
  }

  async function loadStudioPacks(silent = false, selectId = "") {
    try {
      const data = await api("/api/admin/studio/packs");
      const list = Array.isArray(data) ? data : data.packs || data.items || [];
      state.studioPacks = list;

      const wantedId = selectId || (state.studioPack && state.studioPack.id) || "";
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
      } else if (!state.studioPack) {
        state.studioPack = studioCreateStarterPack();
      }
      state.studioZoneIdx = Math.min(state.studioZoneIdx, Math.max(0, state.studioPack.zones.length - 1));
      studioRenderPackSelects();
      studioRenderEditor();
    } catch (e) {
      if (!state.studioPack) {
        state.studioPack = studioCreateStarterPack();
        studioRenderEditor();
      }
      if (!silent) toast(`加载肉鸽地图包失败: ${e.message}`, "err");
    }
  }

  async function selectStudioPack(packId) {
    if (!packId) return;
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
    state.studioZoneIdx = 0;
    state.studioSelectedNodeId = "";
    state.studioLinkSourceId = "";
    studioRenderEditor();
  }

  async function saveStudioPack() {
    studioReadPackInputsToState();
    const p = state.studioPack;
    if (!p || !p.id) {
      toast("请填写包 ID (pack.id)", "err");
      return;
    }
    const payload = {
      id: p.id,
      name: p.name,
      theme: p.theme,
      desc: p.desc,
      start_bonus: p.start_bonus,
      zones: p.zones.map((z, idx) => ({
        zone: idx + 1,
        name: z.name || "",
        nodes: (z.nodes || []).map((n) => ({
          id: n.id,
          x: n.x,
          y: n.y,
          type: n.type,
          zone_end: Boolean(n.zone_end),
          stage_id: n.stage_id || "",
          next: Array.isArray(n.next) ? n.next : [],
        })),
      })),
    };
    try {
      const res = await api("/api/admin/studio/packs", { method: "POST", body: payload });
      const savedId = (res.pack && res.pack.id) || res.id || p.id;
      toast(`已保存自制包: ${savedId}`, "ok");
      await loadStudioPacks(true, savedId);
    } catch (e) {
      toast(`保存地图包失败: ${e.message}`, "err");
    }
  }

  async function deleteStudioPack() {
    const p = state.studioPack;
    if (!p || !p.id) return;
    if (p.builtin) {
      toast("内置包不可删除，可修改 ID 后另存为自制包", "err");
      return;
    }
    try {
      await api(`/api/admin/studio/packs/${encodeURIComponent(p.id)}`, { method: "DELETE" });
      toast(`已删除地图包: ${p.id}`, "ok");
      state.studioPack = null;
      state.studioSelectedNodeId = "";
      await loadStudioPacks(true);
    } catch (e) {
      toast(`删除地图包失败: ${e.message}`, "err");
    }
  }

  function exportStudioPack() {
    studioReadPackInputsToState();
    const p = state.studioPack;
    if (!p) return;
    const data = {
      id: p.id,
      name: p.name,
      theme: p.theme,
      desc: p.desc,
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

  function importStudioPackFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const cloned = studioClonePack(parsed);
        cloned.builtin = false;
        if (!cloned.id) cloned.id = `imported_${Date.now().toString(36).slice(-4)}`;
        state.studioPack = cloned;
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

  async function applyStudioPackToRun() {
    studioReadPackInputsToState();
    const p = state.studioPack;
    if (!p || !p.id) {
      toast("请先选择或保存一个地图包", "err");
      return;
    }
    try {
      await api(`/api/admin/studio/packs/${encodeURIComponent(p.id)}/apply`, {
        method: "POST",
        body: { player_id: currentPlayer() },
      });
      toast(`已将地图包 ${p.name} 注入当前肉鸽对局`, "ok");
      loadRlv2State().catch(() => {});
    } catch (e) {
      toast(`注入对局失败: ${e.message}`, "err");
    }
  }

  async function searchStudioStages() {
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
          const badge = st.is_boss ? '<span class="tag tag-rose">BOSS</span>' : st.elite ? '<span class="tag tag-amber">紧急</span>' : "";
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
          node.stage_id = sid;
          $("studio-ins-stage").value = sid;
          studioRenderSvg();
          toast(`已填入关卡: ${sid}`, "ok");
        });
      });
    } catch (e) {
      resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">查询失败: ${esc(e.message)}</div>`;
    }
  }

  // --- Sub-section B: Rules & 20-Node Tech Tree ---
  async function loadStudioRules(silent = false) {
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

  async function saveStudioRules() {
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

  function normalizeTechNodes(data) {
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

  function resolveTechBranchKey(rawBranch) {
    const low = String(rawBranch || "").toLowerCase();
    for (const def of STUDIO_TECH_BRANCHES) {
      if (def.aliases.some((a) => low.includes(a))) return def.key;
    }
    return "explore";
  }

  function renderStudioTechTree() {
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

  async function loadStudioTechTree(silent = false) {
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

  async function updateStudioTechTree(body) {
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
  function reportIsVictory(r) {
    if (!r) return false;
    if (typeof r.victory === "boolean") return r.victory;
    if (typeof r.is_victory === "boolean") return r.is_victory;
    const res = String(r.result || r.outcome || "").toUpperCase();
    return res === "WIN" || res === "VICTORY" || res === "PASS" || res === "CLEAR";
  }

  function renderReportsList() {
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

  function extractReportOps(rep) {
    const raw = (rep && (rep.operators || rep.units || rep.chars || rep.entries)) || [];
    const list = Array.isArray(raw) ? raw : Object.values(raw);
    const dur = Math.max(0.01, safeNum(rep && (rep.duration_sec ?? rep.duration), 1));
    return list
      .map((op) => {
        const bd = op.damage_breakdown || op.breakdown || {};
        const phys = safeNum(op.physical ?? op.phys_damage ?? op.phys_dmg ?? bd.physical ?? bd.phys, 0);
        const magic = safeNum(op.magic ?? op.arts_damage ?? op.magic_damage ?? op.magic_dmg ?? bd.magic ?? bd.arts, 0);
        const trueDmg = safeNum(op.true_damage ?? op.pure_damage ?? op.true_dmg ?? bd.true ?? bd.pure, 0);
        const elem = safeNum(op.element ?? op.elemental_damage ?? op.elem_damage ?? bd.element ?? bd.elemental, 0);
        const totalSum = phys + magic + trueDmg + elem;
        const dmg = safeNum(op.total_damage ?? op.damage, totalSum);
        const heal = safeNum(op.heal ?? op.total_heal ?? op.healing, 0);
        const taken = safeNum(op.taken ?? op.damage_taken ?? op.total_taken, 0);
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

  function renderReportDetail() {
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
              <td class="mono" style="color:#10b981;">${esc(fmtNum(o.heal))}</td>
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
        <div class="stat-pill"><span class="stat-label">总治疗</span><span class="stat-val mono" style="color:#10b981;">${esc(fmtNum(totalHeal))}</span></div>
        <div class="stat-pill"><span class="stat-label">总承伤</span><span class="stat-val mono" style="color:#fb7185;">${esc(fmtNum(totalTaken))}</span></div>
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

  async function loadReports(silent = false) {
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

  async function loadReportDetail(reportId, silent = false) {
    if (!reportId) return;
    state.selectedReportId = String(reportId);
    renderReportsList();
    try {
      const data = await api(`/api/admin/reports/${encodeURIComponent(reportId)}`);
      state.selectedReport = data.report || data;
      renderReportDetail();
    } catch (e) {
      if (!silent) toast(`读取战报详情失败: ${e.message}`, "err");
    }
  }

  async function deleteReport(reportId) {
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

  async function clearReports() {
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

  // -------------------------------------------------------------------------
  // Tab 10: Summary Strip, Sub-Nav, S3 Story & Char Workshops, S4 Bundle Audit
  // -------------------------------------------------------------------------
  const STUDIO_STORY_EFFECT_TYPES = [
    { value: "add_gold", label: "add_gold (源石锭 +/-)", numeric: true, placeholder: "如 10 或 -5" },
    { value: "add_hope", label: "add_hope (希望 +/-)", numeric: true, placeholder: "如 2 或 -1" },
    { value: "add_hp", label: "add_hp (生命 +/-)", numeric: true, placeholder: "如 3 或 -2" },
    { value: "add_shield", label: "add_shield (护盾 +/-)", numeric: true, placeholder: "如 5" },
    { value: "grant_relic", label: "grant_relic (指定藏品 ID)", numeric: false, placeholder: "如 rogue_5_relic_1" },
    { value: "grant_random_relic", label: "grant_random_relic (随机藏品)", numeric: true, placeholder: "数量，默认 1" },
    { value: "grant_special_op", label: "grant_special_op (特殊干员 ID)", numeric: false, placeholder: "如 char_600_cpn" },
    { value: "set_flag", label: "set_flag (设置剧情标记)", numeric: false, placeholder: "如 flag_met_archive" },
  ];

  const STUDIO_CHAR_STAT_FIELDS = [
    { key: "hp_mult", id: "studio-char-hp-mult", def: 1 },
    { key: "atk_mult", id: "studio-char-atk-mult", def: 1 },
    { key: "def_mult", id: "studio-char-def-mult", def: 1 },
    { key: "res_add", id: "studio-char-res-add", def: 0 },
    { key: "cost_delta", id: "studio-char-cost-delta", def: 0 },
    { key: "block_add", id: "studio-char-block-add", def: 0 },
    { key: "atk_speed_add", id: "studio-char-atk-speed-add", def: 0 },
    { key: "respawn_mult", id: "studio-char-respawn-mult", def: 1 },
    { key: "sp_cost_mult", id: "studio-char-sp-cost-mult", def: 1 },
    { key: "init_sp_add", id: "studio-char-init-sp-add", def: 0 },
  ];

  function studioDownloadJson(obj, filename) {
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

  function studioSwitchSubView(viewKey) {
    const valid = ["map", "story", "char", "bundle", "reports", "level"];
    const next = valid.includes(viewKey) ? viewKey : "map";
    if (next !== "level" && state.studioLevelSim && state.studioLevelSim.playing) {
      studioStopLevelSim();
    }
    state.studioSubView = next;
    document.querySelectorAll(".studio-subnav-btn").forEach((btn) => {
      const active = btn.dataset.studioView === next;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll(".studio-subview").forEach((panel) => {
      panel.classList.toggle("active", panel.id === `studio-view-${next}`);
    });
  }

  function studioRenderSummary(data) {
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

  async function loadStudioSummary(silent = false) {
    try {
      const data = await api("/api/admin/studio/summary");
      state.studioSummary = data;
      studioRenderSummary(data);
    } catch (e) {
      studioRenderSummary(state.studioSummary || {});
      if (!silent) toast(`加载工坊概览失败: ${e.message}`, "err");
    }
  }

  // --- S3: Story & Event Workshop ---
  function studioCloneStory(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const rawScenes = Array.isArray(src.scenes) ? src.scenes : [];
    const scenes = rawScenes.map((sc, sIdx) => {
      const sObj = sc && typeof sc === "object" ? sc : {};
      const choicesRaw = Array.isArray(sObj.choices) ? sObj.choices : [];
      return {
        scene_id: String(sObj.scene_id || sObj.id || `scene_${sIdx + 1}`),
        carrier_scene_id: String(sObj.carrier_scene_id || ""),
        title: String(sObj.title || ""),
        body: String(sObj.body || sObj.text || ""),
        choices: choicesRaw.map((ch, cIdx) => {
          const cObj = ch && typeof ch === "object" ? ch : {};
          const cond = cObj.cond && typeof cObj.cond === "object" ? cObj.cond : {};
          const effRaw = Array.isArray(cObj.effects) ? cObj.effects : [];
          return {
            choice_id: String(cObj.choice_id || cObj.id || `c_${sIdx + 1}_${cIdx + 1}`),
            label: String(cObj.label || cObj.title || ""),
            desc: String(cObj.desc || cObj.description || ""),
            hint: String(cObj.hint || ""),
            next_scene_id: String(cObj.next_scene_id || cObj.next || ""),
            cond: {
              min_gold: safeNum(cond.min_gold ?? cObj.min_gold, 0),
              min_hope: safeNum(cond.min_hope ?? cObj.min_hope, 0),
              min_hp: safeNum(cond.min_hp ?? cObj.min_hp, 0),
              require_flag: String(cond.require_flag ?? cObj.require_flag ?? ""),
            },
            effects: effRaw.map((ef) => {
              const eObj = ef && typeof ef === "object" ? ef : {};
              return {
                type: String(eObj.type || "add_gold"),
                value: eObj.value != null ? String(eObj.value) : eObj.amount != null ? String(eObj.amount) : eObj.id != null ? String(eObj.id) : eObj.flag != null ? String(eObj.flag) : "",
              };
            }),
          };
        }),
      };
    });
    const entry = String(src.entry_scene_id || (scenes[0] ? scenes[0].scene_id : ""));
    return {
      schema: String(src.schema || "akstory/v1"),
      id: String(src.id || ""),
      name: String(src.name || "未命名剧情"),
      theme: String(src.theme || "rogue_5"),
      desc: String(src.desc ?? src.description ?? ""),
      builtin: Boolean(src.builtin ?? src.is_builtin),
      entry_scene_id: entry,
      scenes,
    };
  }

  function studioCreateStarterStory() {
    const suffix = Date.now().toString(36).slice(-4);
    return {
      schema: "akstory/v1",
      id: `story_${suffix}`,
      name: `自制剧情 ${suffix.toUpperCase()}`,
      theme: "rogue_5",
      desc: "自定义分支事件示例",
      builtin: false,
      entry_scene_id: "scene_start",
      scenes: [
        {
          scene_id: "scene_start",
          carrier_scene_id: "",
          title: "雨夜旧档",
          body: "队长 {{captain}} 在第 {{zone}} 层（{{theme}}）发现了一份封存的档案袋。当前源石锭 {{gold}}、希望 {{hope}}、生命 {{hp}}。",
          choices: [
            {
              choice_id: "c_open",
              label: "拆阅档案",
              desc: "消耗 5 源石锭获取希望与线索",
              hint: "需源石锭 ≥ 5",
              next_scene_id: "scene_after",
              cond: { min_gold: 5, min_hope: 0, min_hp: 0, require_flag: "" },
              effects: [
                { type: "add_gold", value: "-5" },
                { type: "add_hope", value: "2" },
                { type: "set_flag", value: "archive_opened" },
              ],
            },
            {
              choice_id: "c_leave",
              label: "转身离开",
              desc: "顺手收下散落的零钱",
              hint: "",
              next_scene_id: "",
              cond: { min_gold: 0, min_hope: 0, min_hp: 0, require_flag: "" },
              effects: [{ type: "add_gold", value: "8" }],
            },
          ],
        },
        {
          scene_id: "scene_after",
          carrier_scene_id: "",
          title: "档案尾页",
          body: "纸页间夹着一块冷硬的盾片（当前护盾 {{shield}}）。",
          choices: [
            {
              choice_id: "c_take_shield",
              label: "收下护盾",
              desc: "护盾 +3",
              hint: "",
              next_scene_id: "",
              cond: { min_gold: 0, min_hope: 0, min_hp: 0, require_flag: "archive_opened" },
              effects: [{ type: "add_shield", value: "3" }],
            },
          ],
        },
      ],
    };
  }

  function studioCurrentScene() {
    const st = state.studioStory;
    if (!st || !Array.isArray(st.scenes) || !st.scenes.length) return null;
    const idx = Math.max(0, Math.min(st.scenes.length - 1, state.studioSelectedSceneIdx));
    state.studioSelectedSceneIdx = idx;
    return st.scenes[idx];
  }

  function studioUpdateStoryActiveBadge() {
    const badge = $("studio-story-active-badge");
    if (!badge) return;
    const aid = state.studioActiveStoryId || "";
    badge.textContent = aid ? `激活: ${aid}` : "激活: 无";
    badge.className = aid ? "tag tag-emerald mono" : "tag tag-amber mono";
  }

  function studioReadStoryMetaToState() {
    const st = state.studioStory;
    if (!st) return;
    st.id = $("studio-story-id").value.trim();
    st.name = $("studio-story-name").value.trim() || "未命名剧情";
    st.theme = $("studio-story-theme").value || "rogue_5";
    st.desc = $("studio-story-desc").value.trim();
    st.entry_scene_id = $("studio-story-entry").value || (st.scenes[0] ? st.scenes[0].scene_id : "");
  }

  function studioRenderStorySelect() {
    const sel = $("studio-story-select");
    if (!sel) return;
    const curId = state.studioStory ? state.studioStory.id : "";
    if (!state.studioStories.length) {
      sel.innerHTML = '<option value="">(暂无剧情包)</option>';
      return;
    }
    sel.innerHTML = state.studioStories
      .map((s) => {
        const isBuiltin = Boolean(s.builtin ?? s.is_builtin);
        const id = String(s.id || "");
        const actMark = id && id === state.studioActiveStoryId ? " ★" : "";
        const label = `${isBuiltin ? "[内置]" : "[自制]"} ${s.name || id} (${s.theme || "--"})${actMark}`;
        return `<option value="${esc(id)}" ${id === curId ? "selected" : ""}>${esc(label)}</option>`;
      })
      .join("");
  }

  function studioSyncStoryEntrySelect() {
    const sel = $("studio-story-entry");
    const st = state.studioStory;
    if (!sel || !st) return;
    const scenes = st.scenes || [];
    if (!scenes.length) {
      sel.innerHTML = '<option value="">(无场景)</option>';
      st.entry_scene_id = "";
      return;
    }
    if (!scenes.some((sc) => sc.scene_id === st.entry_scene_id)) {
      st.entry_scene_id = scenes[0].scene_id;
    }
    sel.innerHTML = scenes
      .map((sc) => {
        const sid = sc.scene_id;
        const lbl = sc.title ? `${sid} · ${sc.title}` : sid;
        return `<option value="${esc(sid)}" ${sid === st.entry_scene_id ? "selected" : ""}>${esc(lbl)}</option>`;
      })
      .join("");
  }

  function studioRenderStoryMeta() {
    const st = state.studioStory;
    if (!st) return;
    $("studio-story-id").value = st.id || "";
    $("studio-story-name").value = st.name || "";
    $("studio-story-theme").value = st.theme || "rogue_5";
    $("studio-story-desc").value = st.desc || "";
    studioSyncStoryEntrySelect();

    const modeTag = $("studio-story-mode-tag");
    modeTag.textContent = st.builtin ? "内置模板 (只读)" : "自制剧情 (可编辑)";
    modeTag.className = st.builtin ? "tag tag-amber" : "tag tag-emerald";

    const delBtn = $("btn-studio-story-delete");
    delBtn.disabled = Boolean(st.builtin);
    delBtn.title = st.builtin ? "内置剧情不可删除，可修改 ID 后另存为自制剧情" : "删除当前自制剧情";
    studioUpdateStoryActiveBadge();
  }

  function studioRenderSceneList() {
    const box = $("studio-scene-list");
    const st = state.studioStory;
    if (!box) return;
    if (!st || !st.scenes.length) {
      box.innerHTML = '<div class="empty-cell">暂无场景，点击「+ 新增场景」</div>';
      return;
    }
    box.innerHTML = st.scenes
      .map((sc, idx) => {
        const active = idx === state.studioSelectedSceneIdx ? "active" : "";
        const isEntry = sc.scene_id === st.entry_scene_id;
        const chCnt = Array.isArray(sc.choices) ? sc.choices.length : 0;
        return `<button type="button" class="studio-scene-item ${active}" data-scene-idx="${idx}">
          <div class="studio-scene-item-head">
            <span class="studio-scene-item-title">${esc(sc.title || sc.scene_id)}</span>
            ${isEntry ? '<span class="tag tag-amber">入口</span>' : ""}
          </div>
          <div class="studio-scene-item-meta">
            <span class="mono">${esc(sc.scene_id)}</span>
            <span>${chCnt} 选项</span>
          </div>
        </button>`;
      })
      .join("");
    box.querySelectorAll("[data-scene-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.studioSelectedSceneIdx = Number(btn.dataset.sceneIdx) || 0;
        studioRenderStoryEditor();
      });
    });
  }

  function studioRenderChoicesEditor(sc) {
    const box = $("studio-choices-list");
    const st = state.studioStory;
    if (!box || !sc || !st) return;
    const choices = Array.isArray(sc.choices) ? sc.choices : [];
    if (!choices.length) {
      box.innerHTML = '<div class="empty-cell">暂无选项，点击「+ 添加选项」</div>';
      return;
    }
    const sceneOptsHtml = (selectedVal) => {
      const opts = [`<option value="" ${!selectedVal ? "selected" : ""}>(结束事件)</option>`];
      (st.scenes || []).forEach((s) => {
        const lbl = s.title ? `${s.scene_id} · ${s.title}` : s.scene_id;
        opts.push(`<option value="${esc(s.scene_id)}" ${s.scene_id === selectedVal ? "selected" : ""}>${esc(lbl)}</option>`);
      });
      return opts.join("");
    };

    box.innerHTML = choices
      .map((ch, cIdx) => {
        const cond = ch.cond || {};
        const effects = Array.isArray(ch.effects) ? ch.effects : [];
        const effHtml = effects.length
          ? effects
              .map((ef, eIdx) => {
                const def = STUDIO_STORY_EFFECT_TYPES.find((t) => t.value === ef.type) || STUDIO_STORY_EFFECT_TYPES[0];
                const typeOpts = STUDIO_STORY_EFFECT_TYPES.map(
                  (t) => `<option value="${esc(t.value)}" ${t.value === ef.type ? "selected" : ""}>${esc(t.label)}</option>`
                ).join("");
                return `<div class="studio-effect-row" data-eff-idx="${eIdx}">
                  <select class="input input-sm mono" data-ef-field="type" data-c-idx="${cIdx}" data-e-idx="${eIdx}">${typeOpts}</select>
                  <input type="text" class="input input-sm mono" data-ef-field="value" data-c-idx="${cIdx}" data-e-idx="${eIdx}" value="${esc(ef.value)}" placeholder="${esc(def.placeholder)}" />
                  <button type="button" class="btn btn-rose btn-sm" data-rm-effect="${cIdx}:${eIdx}" title="删除此效果">×</button>
                </div>`;
              })
              .join("")
          : '<div class="muted small-meta" style="margin:0;">暂无效果</div>';

        return `<div class="studio-choice-card" data-choice-idx="${cIdx}">
          <div class="studio-choice-head">
            <span class="mono accent-amber"><strong>选项 #${cIdx + 1}</strong> · ${esc(ch.choice_id)}</span>
            <button type="button" class="btn btn-rose btn-sm" data-rm-choice="${cIdx}">删除选项</button>
          </div>
          <div class="studio-choice-grid">
            <div class="field-row">
              <label>choice_id</label>
              <input type="text" class="input input-sm mono" data-ch-field="choice_id" data-c-idx="${cIdx}" value="${esc(ch.choice_id)}" />
            </div>
            <div class="field-row">
              <label>label (按钮标题)</label>
              <input type="text" class="input input-sm" data-ch-field="label" data-c-idx="${cIdx}" value="${esc(ch.label)}" placeholder="拆阅档案" />
            </div>
            <div class="field-row">
              <label>next_scene_id (跳转场景)</label>
              <select class="input input-sm mono" data-ch-field="next_scene_id" data-c-idx="${cIdx}">${sceneOptsHtml(ch.next_scene_id)}</select>
            </div>
          </div>
          <div class="studio-choice-grid-2">
            <div class="field-row">
              <label>desc (描述)</label>
              <input type="text" class="input input-sm" data-ch-field="desc" data-c-idx="${cIdx}" value="${esc(ch.desc)}" placeholder="选项详细描述" />
            </div>
            <div class="field-row">
              <label>hint (提示)</label>
              <input type="text" class="input input-sm" data-ch-field="hint" data-c-idx="${cIdx}" value="${esc(ch.hint)}" placeholder="如：需源石锭 ≥ 5" />
            </div>
          </div>
          <div class="studio-cond-grid">
            <div class="field-row">
              <label>min_gold</label>
              <input type="number" class="input input-sm mono" data-cond-field="min_gold" data-c-idx="${cIdx}" value="${esc(cond.min_gold || 0)}" min="0" />
            </div>
            <div class="field-row">
              <label>min_hope</label>
              <input type="number" class="input input-sm mono" data-cond-field="min_hope" data-c-idx="${cIdx}" value="${esc(cond.min_hope || 0)}" min="0" />
            </div>
            <div class="field-row">
              <label>min_hp</label>
              <input type="number" class="input input-sm mono" data-cond-field="min_hp" data-c-idx="${cIdx}" value="${esc(cond.min_hp || 0)}" min="0" />
            </div>
            <div class="field-row">
              <label>require_flag</label>
              <input type="text" class="input input-sm mono" data-cond-field="require_flag" data-c-idx="${cIdx}" value="${esc(cond.require_flag || "")}" placeholder="可选标记" />
            </div>
          </div>
          <div class="studio-effects-box">
            <div class="studio-label-row">
              <span class="small-meta muted" style="margin:0;"><strong>选项效果 (effects)</strong></span>
              <button type="button" class="btn btn-emerald btn-sm" data-add-effect="${cIdx}">+ 添加效果</button>
            </div>
            ${effHtml}
          </div>
        </div>`;
      })
      .join("");

    box.querySelectorAll("[data-ch-field]").forEach((el) => {
      const evt = el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(evt, () => {
        const ch = sc.choices[Number(el.dataset.cIdx)];
        if (ch) ch[el.dataset.chField] = el.value;
      });
    });
    box.querySelectorAll("[data-cond-field]").forEach((el) => {
      el.addEventListener("input", () => {
        const ch = sc.choices[Number(el.dataset.cIdx)];
        if (!ch) return;
        ch.cond = ch.cond || {};
        const key = el.dataset.condField;
        ch.cond[key] = key === "require_flag" ? el.value.trim() : Math.max(0, Math.round(safeNum(el.value, 0)));
      });
    });
    box.querySelectorAll("[data-ef-field]").forEach((el) => {
      const evt = el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(evt, () => {
        const ch = sc.choices[Number(el.dataset.cIdx)];
        const ef = ch && ch.effects && ch.effects[Number(el.dataset.eIdx)];
        if (!ef) return;
        ef[el.dataset.efField] = el.value;
        if (el.dataset.efField === "type") {
          studioRenderChoicesEditor(sc);
        }
      });
    });
    box.querySelectorAll("[data-rm-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.dataset.rmChoice);
        sc.choices.splice(idx, 1);
        studioRenderSceneList();
        studioRenderChoicesEditor(sc);
      });
    });
    box.querySelectorAll("[data-add-effect]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ch = sc.choices[Number(btn.dataset.addEffect)];
        if (!ch) return;
        ch.effects = Array.isArray(ch.effects) ? ch.effects : [];
        ch.effects.push({ type: "add_gold", value: "5" });
        studioRenderChoicesEditor(sc);
      });
    });
    box.querySelectorAll("[data-rm-effect]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const [ci, ei] = btn.dataset.rmEffect.split(":").map(Number);
        const ch = sc.choices[ci];
        if (ch && Array.isArray(ch.effects)) {
          ch.effects.splice(ei, 1);
          studioRenderChoicesEditor(sc);
        }
      });
    });
  }

  function studioRenderSceneEditor() {
    const empty = $("studio-scene-editor-empty");
    const body = $("studio-scene-editor-body");
    const badge = $("studio-scene-cur-badge");
    const sc = studioCurrentScene();
    if (!sc) {
      empty.classList.remove("hidden");
      body.classList.add("hidden");
      badge.textContent = "未选中";
      return;
    }
    empty.classList.add("hidden");
    body.classList.remove("hidden");
    badge.textContent = sc.scene_id;
    $("studio-scene-id").value = sc.scene_id;
    $("studio-scene-carrier").value = sc.carrier_scene_id || "";
    $("studio-scene-title").value = sc.title || "";
    $("studio-scene-body").value = sc.body || "";
    studioRenderChoicesEditor(sc);
  }

  function studioRenderStoryEditor() {
    studioRenderStorySelect();
    studioRenderStoryMeta();
    studioRenderSceneList();
    studioRenderSceneEditor();
  }

  function studioBuildStoryPayload() {
    studioReadStoryMetaToState();
    const st = state.studioStory;
    return {
      schema: st.schema || "akstory/v1",
      id: st.id,
      name: st.name,
      theme: st.theme,
      desc: st.desc,
      description: st.desc,
      entry_scene_id: st.entry_scene_id || (st.scenes[0] ? st.scenes[0].scene_id : ""),
      scenes: (st.scenes || []).map((sc) => ({
        scene_id: sc.scene_id,
        carrier_scene_id: sc.carrier_scene_id || "",
        title: sc.title || "",
        body: sc.body || "",
        choices: (sc.choices || []).map((ch) => {
          const cond = {};
          const rawC = ch.cond || {};
          if (safeNum(rawC.min_gold, 0) > 0) cond.min_gold = Math.round(safeNum(rawC.min_gold, 0));
          if (safeNum(rawC.min_hope, 0) > 0) cond.min_hope = Math.round(safeNum(rawC.min_hope, 0));
          if (safeNum(rawC.min_hp, 0) > 0) cond.min_hp = Math.round(safeNum(rawC.min_hp, 0));
          if (rawC.require_flag && String(rawC.require_flag).trim()) cond.require_flag = String(rawC.require_flag).trim();
          const effects = (ch.effects || []).map((ef) => {
            const def = STUDIO_STORY_EFFECT_TYPES.find((t) => t.value === ef.type);
            const rawVal = String(ef.value == null ? "" : ef.value).trim();
            let val = rawVal;
            if (def && def.numeric) {
              const num = Number(rawVal);
              val = rawVal !== "" && Number.isFinite(num) ? num : ef.type === "grant_random_relic" ? 1 : 0;
            }
            return { type: ef.type, value: val };
          });
          return {
            choice_id: ch.choice_id,
            label: ch.label || "",
            desc: ch.desc || "",
            hint: ch.hint || "",
            next_scene_id: ch.next_scene_id || "",
            cond,
            effects,
          };
        }),
      })),
    };
  }

  async function loadStudioStories(silent = false, selectId = "") {
    try {
      const data = await api("/api/admin/studio/stories");
      const list = Array.isArray(data) ? data : data.stories || data.items || [];
      state.studioStories = list;
      if (data.active_story_id !== undefined) {
        state.studioActiveStoryId = String(data.active_story_id || "");
      }
      const wantedId = selectId || (state.studioStory && state.studioStory.id) || "";
      let chosen = list.find((s) => String(s.id) === String(wantedId)) || list[0] || null;
      if (chosen) {
        if (!Array.isArray(chosen.scenes)) {
          try {
            const full = await api(`/api/admin/studio/stories/${encodeURIComponent(chosen.id)}`);
            chosen = full.story || full;
          } catch (_) {
            // fallback to list item
          }
        }
        state.studioStory = studioCloneStory(chosen);
      } else if (!state.studioStory) {
        state.studioStory = studioCreateStarterStory();
      }
      state.studioSelectedSceneIdx = Math.min(state.studioSelectedSceneIdx, Math.max(0, state.studioStory.scenes.length - 1));
      studioRenderStoryEditor();
    } catch (e) {
      if (!state.studioStory) {
        state.studioStory = studioCreateStarterStory();
        studioRenderStoryEditor();
      }
      if (!silent) toast(`加载剧情包失败: ${e.message}`, "err");
    }
  }

  async function selectStudioStory(storyId) {
    if (!storyId) return;
    let found = state.studioStories.find((s) => String(s.id) === String(storyId));
    if (!found || !Array.isArray(found.scenes)) {
      try {
        const full = await api(`/api/admin/studio/stories/${encodeURIComponent(storyId)}`);
        found = full.story || full;
      } catch (e) {
        toast(`读取剧情包失败: ${e.message}`, "err");
        return;
      }
    }
    state.studioStory = studioCloneStory(found);
    state.studioSelectedSceneIdx = 0;
    studioRenderStoryEditor();
  }

  async function saveStudioStory() {
    const payload = studioBuildStoryPayload();
    if (!payload.id) {
      toast("请填写剧情 ID (id)", "err");
      return;
    }
    if (!payload.scenes.length) {
      toast("剧情至少需要 1 个场景", "err");
      return;
    }
    try {
      const res = await api("/api/admin/studio/stories", { method: "POST", body: payload });
      const savedId = (res.story && res.story.id) || res.id || payload.id;
      toast(`已保存剧情包: ${savedId}`, "ok");
      await loadStudioStories(true, savedId);
      loadStudioSummary(true);
    } catch (e) {
      toast(`保存剧情失败: ${e.message}`, "err");
    }
  }

  async function deleteStudioStory() {
    const st = state.studioStory;
    if (!st || !st.id) return;
    if (st.builtin) {
      toast("内置剧情不可删除，可修改 ID 后另存为自制剧情", "err");
      return;
    }
    try {
      await api(`/api/admin/studio/stories/${encodeURIComponent(st.id)}`, { method: "DELETE" });
      toast(`已删除剧情包: ${st.id}`, "ok");
      state.studioStory = null;
      state.studioSelectedSceneIdx = 0;
      await loadStudioStories(true);
      loadStudioSummary(true);
    } catch (e) {
      toast(`删除剧情失败: ${e.message}`, "err");
    }
  }

  async function activateStudioStory(storyId) {
    const target = storyId === "__none__" ? "__none__" : (state.studioStory && state.studioStory.id) || "";
    if (!target) {
      toast("请先选择或保存一个剧情包", "err");
      return;
    }
    try {
      const res = await api(`/api/admin/studio/stories/${encodeURIComponent(target)}/activate`, {
        method: "POST",
        body: {},
      });
      state.studioActiveStoryId = target === "__none__" ? "" : String(res.active_story_id || target);
      studioRenderStorySelect();
      studioUpdateStoryActiveBadge();
      toast(target === "__none__" ? "已取消激活自定义剧情" : `已激活剧情到肉鸽: ${state.studioActiveStoryId}`, "ok");
      loadStudioSummary(true);
    } catch (e) {
      toast(`切换激活剧情失败: ${e.message}`, "err");
    }
  }

  function exportStudioStory() {
    const payload = studioBuildStoryPayload();
    studioDownloadJson(payload, `${payload.id || "custom_story"}.akstory.json`);
  }

  function importStudioStoryFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const cloned = studioCloneStory(parsed);
        cloned.builtin = false;
        if (!cloned.id) cloned.id = `story_imp_${Date.now().toString(36).slice(-4)}`;
        state.studioStory = cloned;
        state.studioSelectedSceneIdx = 0;
        studioRenderStoryEditor();
        toast(`已导入剧情 ${cloned.name}，记得点击「保存剧情」`, "ok");
      } catch (e) {
        toast(`导入剧情失败（无效 JSON）: ${e.message}`, "err");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function studioInsertVarIntoBody(token) {
    const sc = studioCurrentScene();
    const ta = $("studio-scene-body");
    if (!sc || !ta) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
    sc.body = ta.value;
    ta.focus();
    const nextPos = start + token.length;
    ta.setSelectionRange(nextPos, nextPos);
  }

  async function openStudioStoryPreview() {
    const st = state.studioStory;
    if (!st || !st.id) {
      toast("请先选择或保存一个剧情包", "err");
      return;
    }
    const modal = $("studio-story-preview-modal");
    const bodyEl = $("studio-story-preview-body");
    $("studio-preview-story-id").textContent = st.id;
    bodyEl.innerHTML = '<div class="empty-cell">正在渲染实时变量预览...</div>';
    modal.classList.remove("hidden");
    try {
      const data = await api(`/api/admin/studio/stories/${encodeURIComponent(st.id)}/preview`, {
        method: "POST",
        body: { player_id: currentPlayer() },
      });
      const story = data.story || data.rendered || data;
      const vars = data.variables || data.context || null;
      const scenes = Array.isArray(story.scenes) ? story.scenes : Array.isArray(data.scenes) ? data.scenes : [];
      const varsHtml = vars && typeof vars === "object"
        ? `<div class="studio-audit-list ok"><strong>实时变量快照</strong><div class="chip-row">${Object.entries(vars)
            .map(([k, v]) => `<span class="chip mono">${esc(k)}: ${esc(v)}</span>`)
            .join("")}</div></div>`
        : "";
      const scenesHtml = scenes.length
        ? scenes
            .map((sc) => {
              const choices = Array.isArray(sc.choices) ? sc.choices : [];
              const chHtml = choices
                .map(
                  (c) => `<div class="studio-preview-choice">
                    <div><strong>${esc(c.label || c.choice_id)}</strong> ${c.next_scene_id ? `<span class="tag mono">→ ${esc(c.next_scene_id)}</span>` : '<span class="tag">结束事件</span>'}</div>
                    ${c.desc ? `<div class="muted">${esc(c.desc)}</div>` : ""}
                    ${c.hint ? `<div class="accent-amber small-meta" style="margin:2px 0 0;">${esc(c.hint)}</div>` : ""}
                  </div>`
                )
                .join("");
              return `<div class="studio-preview-scene">
                <div class="inline-group">
                  <strong style="font-size:14px;">${esc(sc.title || sc.scene_id)}</strong>
                  <span class="tag mono">${esc(sc.scene_id)}</span>
                </div>
                <div class="studio-preview-body-text">${esc(sc.body || "")}</div>
                ${chHtml}
              </div>`;
            })
            .join("")
        : '<div class="empty-cell">预览返回中无场景数据</div>';
      bodyEl.innerHTML = `${varsHtml}${scenesHtml}`;
    } catch (e) {
      bodyEl.innerHTML = `<div class="studio-audit-list err"><strong>实时预览失败</strong><span>${esc(e.message)}</span><span class="muted">提示：新建或修改后请先点击「保存剧情」再预览。</span></div>`;
    }
  }

  function closeStudioStoryPreview() {
    const modal = $("studio-story-preview-modal");
    if (modal) modal.classList.add("hidden");
  }

  // --- S3: Custom Operator Prototype Workshop ---
  function studioCloneChar(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const statsSrc = src.stats || src.stat_overrides || src.mods || {};
    const stats = {};
    STUDIO_CHAR_STAT_FIELDS.forEach((f) => {
      stats[f.key] = safeNum(statsSrc[f.key] ?? src[f.key], f.def);
    });
    const rawSkills = Array.isArray(src.grafted_skills)
      ? src.grafted_skills
      : Array.isArray(src.skills)
      ? src.skills
      : [];
    const grafted_skills = rawSkills
      .map((sk) => {
        if (typeof sk === "string") return { skill_id: sk, name: sk, char_id: "", char_name: "" };
        if (sk && typeof sk === "object") {
          const sid = String(sk.skill_id || sk.id || "");
          if (!sid) return null;
          return {
            skill_id: sid,
            name: String(sk.name || sk.skill_name || sid),
            char_id: String(sk.char_id || sk.owner_id || ""),
            char_name: String(sk.char_name || sk.owner_name || ""),
          };
        }
        return null;
      })
      .filter(Boolean)
      .slice(0, 3);
    return {
      schema: String(src.schema || "akchar/v1"),
      id: String(src.id || ""),
      custom_name: String(src.custom_name || src.name || ""),
      title: String(src.title || ""),
      desc: String(src.desc ?? src.description ?? ""),
      base_char_id: String(src.base_char_id || "char_002_amiya"),
      illust_png: String(src.illust_png || ""),
      builtin: Boolean(src.builtin ?? src.is_builtin),
      stats,
      grafted_skills,
    };
  }

  function studioCreateStarterChar() {
    const suffix = Date.now().toString(36).slice(-4);
    return studioCloneChar({
      id: `custom_char_${suffix}`,
      custom_name: `原型干员 ${suffix.toUpperCase()}`,
      title: "战术验证机",
      desc: "自定义属性与跨干员技能嫁接原型",
      base_char_id: "char_002_amiya",
      illust_png: "",
      builtin: false,
      stats: { hp_mult: 1.2, atk_mult: 1.5, def_mult: 1.0, cost_delta: -2, init_sp_add: 10 },
      grafted_skills: [],
    });
  }

  function studioRenderCharSelect() {
    const sel = $("studio-char-select");
    if (!sel) return;
    const curId = state.studioChar ? state.studioChar.id : "";
    if (!state.studioChars.length) {
      sel.innerHTML = '<option value="">(暂无干员原型)</option>';
      return;
    }
    sel.innerHTML = state.studioChars
      .map((c) => {
        const isBuiltin = Boolean(c.builtin ?? c.is_builtin);
        const id = String(c.id || "");
        const nm = c.custom_name || c.name || id;
        return `<option value="${esc(id)}" ${id === curId ? "selected" : ""}>${esc(`${isBuiltin ? "[内置]" : "[自制]"} ${nm} (${id})`)}</option>`;
      })
      .join("");
  }

  function studioSyncCharIllustSelect() {
    const sel = $("studio-char-illust");
    if (!sel) return;
    const curVal = state.studioChar ? state.studioChar.illust_png || "" : sel.value;
    const opts = ['<option value="">(不绑定立绘)</option>'];
    let found = !curVal;
    (state.studioIllustList || []).forEach((fn) => {
      if (fn === curVal) found = true;
      opts.push(`<option value="${esc(fn)}" ${fn === curVal ? "selected" : ""}>${esc(fn)}</option>`);
    });
    if (!found && curVal) {
      opts.push(`<option value="${esc(curVal)}" selected>${esc(`${curVal} (当前值)`)}</option>`);
    }
    sel.innerHTML = opts.join("");
    sel.value = curVal || "";
  }

  function studioRenderGraftedSkills() {
    const box = $("studio-char-grafted-chips");
    const cnt = $("studio-char-skills-count");
    const c = state.studioChar;
    if (!box || !c) return;
    const list = Array.isArray(c.grafted_skills) ? c.grafted_skills : [];
    if (cnt) cnt.textContent = `${list.length} / 3`;
    if (!list.length) {
      box.innerHTML = '<span class="muted small-meta" style="margin:0;">尚未选择嫁接技能</span>';
      return;
    }
    box.innerHTML = list
      .map(
        (sk, idx) => `<span class="studio-graft-chip">
          <strong>${esc(sk.name || sk.skill_id)}</strong>
          <span class="mono muted">${esc(sk.char_name ? `${sk.char_name} · ` : "")}${esc(sk.skill_id)}</span>
          <button type="button" class="studio-edge-rm" data-rm-graft="${idx}" title="移除此技能">×</button>
        </span>`
      )
      .join("");
    box.querySelectorAll("[data-rm-graft]").forEach((btn) => {
      btn.addEventListener("click", () => {
        c.grafted_skills.splice(Number(btn.dataset.rmGraft), 1);
        studioRenderGraftedSkills();
      });
    });
  }

  function studioRenderCharEditor() {
    const c = state.studioChar;
    if (!c) return;
    studioRenderCharSelect();
    $("studio-char-id").value = c.id || "";
    $("studio-char-name").value = c.custom_name || "";
    $("studio-char-title").value = c.title || "";
    $("studio-char-desc").value = c.desc || "";
    $("studio-char-base-id").value = c.base_char_id || "";
    studioSyncCharIllustSelect();
    STUDIO_CHAR_STAT_FIELDS.forEach((f) => {
      const el = $(f.id);
      if (el) el.value = c.stats[f.key] ?? f.def;
    });
    const modeTag = $("studio-char-mode-tag");
    modeTag.textContent = c.builtin ? "内置模板 (只读)" : "自制原型 (可编辑)";
    modeTag.className = c.builtin ? "tag tag-amber" : "tag tag-emerald";
    const delBtn = $("btn-studio-char-delete");
    delBtn.disabled = Boolean(c.builtin);
    delBtn.title = c.builtin ? "内置原型不可删除，可修改 ID 后另存" : "删除当前自制原型";
    studioRenderGraftedSkills();
  }

  function studioReadCharInputsToState() {
    const c = state.studioChar;
    if (!c) return;
    c.id = $("studio-char-id").value.trim();
    c.custom_name = $("studio-char-name").value.trim();
    c.title = $("studio-char-title").value.trim();
    c.desc = $("studio-char-desc").value.trim();
    c.base_char_id = $("studio-char-base-id").value.trim();
    c.illust_png = $("studio-char-illust").value || "";
    c.stats = c.stats || {};
    STUDIO_CHAR_STAT_FIELDS.forEach((f) => {
      const el = $(f.id);
      if (el) c.stats[f.key] = safeNum(el.value, f.def);
    });
  }

  function studioBuildCharPayload() {
    studioReadCharInputsToState();
    const c = state.studioChar;
    return {
      schema: c.schema || "akchar/v1",
      id: c.id,
      custom_name: c.custom_name || c.id,
      name: c.custom_name || c.id,
      title: c.title || "",
      desc: c.desc || "",
      description: c.desc || "",
      base_char_id: c.base_char_id,
      illust_png: c.illust_png || "",
      stats: { ...c.stats },
      grafted_skills: (c.grafted_skills || []).slice(0, 3),
    };
  }

  async function loadStudioIllustOptions(silent = true) {
    try {
      const data = await api("/api/admin/illusts/state");
      const files = data.files || data.images || data.illusts || [];
      state.studioIllustList = files
        .map((f) => (typeof f === "string" ? f : f.filename || f.name || ""))
        .filter(Boolean);
      studioSyncCharIllustSelect();
    } catch (e) {
      if (!silent) toast(`加载立绘列表失败: ${e.message}`, "err");
    }
  }

  async function loadStudioChars(silent = false, selectId = "") {
    try {
      const data = await api("/api/admin/studio/chars");
      const list = Array.isArray(data) ? data : data.chars || data.items || [];
      state.studioChars = list;
      const wantedId = selectId || (state.studioChar && state.studioChar.id) || "";
      let chosen = list.find((c) => String(c.id) === String(wantedId)) || list[0] || null;
      if (chosen) {
        if (!chosen.stats && !chosen.stat_overrides) {
          try {
            const full = await api(`/api/admin/studio/chars/${encodeURIComponent(chosen.id)}`);
            chosen = full.char || full;
          } catch (_) {
            // fallback
          }
        }
        state.studioChar = studioCloneChar(chosen);
      } else if (!state.studioChar) {
        state.studioChar = studioCreateStarterChar();
      }
      studioRenderCharEditor();
    } catch (e) {
      if (!state.studioChar) {
        state.studioChar = studioCreateStarterChar();
        studioRenderCharEditor();
      }
      if (!silent) toast(`加载干员原型失败: ${e.message}`, "err");
    }
  }

  async function selectStudioChar(charId) {
    if (!charId) return;
    let found = state.studioChars.find((c) => String(c.id) === String(charId));
    if (!found || (!found.stats && !found.stat_overrides)) {
      try {
        const full = await api(`/api/admin/studio/chars/${encodeURIComponent(charId)}`);
        found = full.char || full;
      } catch (e) {
        toast(`读取干员原型失败: ${e.message}`, "err");
        return;
      }
    }
    state.studioChar = studioCloneChar(found);
    studioRenderCharEditor();
  }

  async function saveStudioChar() {
    const payload = studioBuildCharPayload();
    if (!payload.id) {
      toast("请填写原型 ID (id)", "err");
      return;
    }
    if (!payload.base_char_id) {
      toast("请填写或选择载体干员 ID (base_char_id)", "err");
      return;
    }
    try {
      const res = await api("/api/admin/studio/chars", { method: "POST", body: payload });
      const savedId = (res.char && res.char.id) || res.id || payload.id;
      toast(`已保存干员原型: ${savedId}`, "ok");
      await loadStudioChars(true, savedId);
      loadStudioSummary(true);
    } catch (e) {
      toast(`保存干员原型失败: ${e.message}`, "err");
    }
  }

  async function deleteStudioChar() {
    const c = state.studioChar;
    if (!c || !c.id) return;
    if (c.builtin) {
      toast("内置原型不可删除，可修改 ID 后另存", "err");
      return;
    }
    try {
      await api(`/api/admin/studio/chars/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      toast(`已删除干员原型: ${c.id}`, "ok");
      state.studioChar = null;
      await loadStudioChars(true);
      loadStudioSummary(true);
    } catch (e) {
      toast(`删除干员原型失败: ${e.message}`, "err");
    }
  }

  function exportStudioChar() {
    const payload = studioBuildCharPayload();
    studioDownloadJson(payload, `${payload.id || "custom_char"}.akchar.json`);
  }

  function importStudioCharFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "{}"));
        const cloned = studioCloneChar(parsed);
        cloned.builtin = false;
        if (!cloned.id) cloned.id = `char_imp_${Date.now().toString(36).slice(-4)}`;
        state.studioChar = cloned;
        studioRenderCharEditor();
        toast(`已导入干员原型 ${cloned.custom_name || cloned.id}，记得点击「保存原型」`, "ok");
      } catch (e) {
        toast(`导入干员原型失败（无效 JSON）: ${e.message}`, "err");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  async function searchStudioCharBaseOps() {
    const resBox = $("studio-char-base-results");
    if (!resBox) return;
    const q = $("studio-char-base-search").value.trim();
    try {
      const data = await api(`/api/admin/mods/operators${qp({ q, limit: 30 })}`);
      const ops = Array.isArray(data) ? data : data.operators || data.items || data.data || [];
      if (!ops.length) {
        resBox.innerHTML = '<div class="muted small-meta studio-stage-empty">未找到匹配干员</div>';
        return;
      }
      resBox.innerHTML = ops
        .slice(0, 30)
        .map((op) => {
          const cid = op.char_id || op.charId || op.id || "";
          const nm = op.name || cid;
          const prof = op.profession || "";
          return `<button type="button" class="studio-stage-item" data-base-char-id="${esc(cid)}">
            <span><strong>${esc(nm)}</strong> <span class="muted">${esc(prof)}</span></span>
            <span class="mono muted">${esc(cid)}</span>
          </button>`;
        })
        .join("");
      resBox.querySelectorAll("[data-base-char-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const cid = btn.dataset.baseCharId;
          if (state.studioChar) state.studioChar.base_char_id = cid;
          $("studio-char-base-id").value = cid;
          toast(`已选择载体干员: ${cid}`, "ok");
        });
      });
    } catch (e) {
      resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">检索失败: ${esc(e.message)}</div>`;
    }
  }

  async function searchStudioSkills() {
    const resBox = $("studio-char-skill-results");
    if (!resBox) return;
    const q = $("studio-char-skill-search").value.trim();
    try {
      const data = await api(`/api/admin/studio/skills${qp({ q, limit: 40 })}`);
      const list = Array.isArray(data) ? data : data.skills || data.items || [];
      if (!list.length) {
        resBox.innerHTML = '<div class="muted small-meta studio-stage-empty">未找到匹配技能</div>';
        return;
      }
      resBox.innerHTML = list
        .slice(0, 40)
        .map((sk) => {
          const sid = sk.skill_id || sk.id || "";
          const nm = sk.name || sk.skill_name || sid;
          const owner = sk.char_name || sk.owner_name || sk.char_id || "";
          const cid = sk.char_id || sk.owner_id || "";
          const desc = sk.desc || sk.description || "";
          return `<button type="button" class="studio-stage-item" data-sk-id="${esc(sid)}" data-sk-name="${esc(nm)}" data-sk-cid="${esc(cid)}" data-sk-cname="${esc(owner)}" title="${esc(desc)}">
            <span><strong>${esc(nm)}</strong> <span class="muted">${esc(owner)}</span></span>
            <span class="mono muted">${esc(sid)}</span>
          </button>`;
        })
        .join("");
      resBox.querySelectorAll("[data-sk-id]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const c = state.studioChar;
          if (!c) return;
          c.grafted_skills = Array.isArray(c.grafted_skills) ? c.grafted_skills : [];
          const sid = btn.dataset.skId;
          if (c.grafted_skills.some((x) => x.skill_id === sid)) {
            toast(`技能 ${sid} 已在列表中`, "err");
            return;
          }
          if (c.grafted_skills.length >= 3) {
            toast("最多嫁接 3 个技能，请先移除一个", "err");
            return;
          }
          c.grafted_skills.push({
            skill_id: sid,
            name: btn.dataset.skName || sid,
            char_id: btn.dataset.skCid || "",
            char_name: btn.dataset.skCname || "",
          });
          studioRenderGraftedSkills();
          toast(`已添加嫁接技能: ${btn.dataset.skName || sid}`, "ok");
        });
      });
    } catch (e) {
      resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">技能检索失败: ${esc(e.message)}</div>`;
    }
  }

  async function applyStudioCharPrototype() {
    studioReadCharInputsToState();
    const c = state.studioChar;
    if (!c || !c.id) {
      toast("请先选择或保存一个干员原型", "err");
      return;
    }
    const body = {
      player_id: currentPlayer(),
      sync_mods: $("studio-char-opt-sync-mods").checked,
      bind_illust: $("studio-char-opt-bind-illust").checked,
      inject_box: $("studio-char-opt-inject-box").checked,
      inject_rlv2: $("studio-char-opt-inject-rlv2").checked,
    };
    const resBox = $("studio-char-apply-result");
    try {
      const res = await api(`/api/admin/studio/chars/${encodeURIComponent(c.id)}/apply`, {
        method: "POST",
        body,
      });
      const actions = Array.isArray(res.actions) ? res.actions.join(" / ") : "";
      const summaryText = res.message || actions || `已应用干员原型 ${c.custom_name || c.id}`;
      if (resBox) {
        resBox.classList.remove("hidden");
        resBox.textContent = `应用成功：${summaryText}`;
      }
      toast(`已应用干员原型: ${c.custom_name || c.id}`, "ok");
      loadStudioSummary(true);
      loadRlv2State().catch(() => {});
    } catch (e) {
      if (resBox) {
        resBox.classList.remove("hidden");
        resBox.textContent = `应用失败：${e.message}`;
      }
      toast(`应用干员原型失败: ${e.message}`, "err");
    }
  }

  // --- S4: Bundle Export, Import & Conflict Audit ---
  async function exportStudioBundle() {
    const name = ($("studio-bundle-name").value || "").trim() || "rhodes_studio_bundle";
    const body = {
      name,
      include_builtin: $("studio-bundle-inc-builtin").checked,
      include_mods: $("studio-bundle-inc-mods").checked,
      include_tech: $("studio-bundle-inc-tech").checked,
      include_rules: $("studio-bundle-inc-rules").checked,
    };
    try {
      const res = await api("/api/admin/studio/bundle/export", { method: "POST", body });
      const bundleObj = res.bundle || res;
      const safeFile = `${name.replace(/[^a-zA-Z0-9_-]+/g, "_") || "studio_bundle"}.akbundle.json`;
      studioDownloadJson(bundleObj, res.filename || safeFile);
      const metaEl = $("studio-bundle-export-meta");
      if (metaEl) {
        const sha = res.sha256 || (bundleObj && bundleObj.sha256) || "";
        const counts = res.counts || (bundleObj && bundleObj.counts) || null;
        const cStr = counts && typeof counts === "object"
          ? Object.entries(counts)
              .map(([k, v]) => `${k}=${v}`)
              .join(" · ")
          : "";
        metaEl.classList.remove("hidden");
        metaEl.textContent = `已导出 ${res.filename || safeFile}${sha ? ` | SHA256: ${sha.slice(0, 16)}...` : ""}${cStr ? ` | ${cStr}` : ""}`;
      }
    } catch (e) {
      toast(`导出整合包失败: ${e.message}`, "err");
    }
  }

  function studioParseBundleTextarea() {
    const raw = $("studio-bundle-textarea").value.trim();
    if (!raw) throw new Error("请先粘贴或读取 .akbundle.json 内容");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.bundle && typeof parsed.bundle === "object" && !parsed.schema) {
      return parsed.bundle;
    }
    return parsed;
  }

  function studioRenderBundleAudit(res, isImport = false) {
    const box = $("studio-bundle-audit");
    if (!box) return;
    box.classList.remove("hidden");
    const valid = res.valid !== undefined ? Boolean(res.valid) : Boolean(res.ok);
    const shaOk = res.sha256_ok;
    const shaBadge =
      shaOk === true
        ? '<span class="tag tag-emerald mono">SHA256 OK</span>'
        : shaOk === false
        ? '<span class="tag tag-rose mono">SHA256 MISMATCH</span>'
        : '<span class="tag mono">SHA256 未校验</span>';

    const counts = res.counts || res.imported_counts || res.summary || {};
    const countItems = counts && typeof counts === "object" ? Object.entries(counts) : [];
    const countsHtml = countItems.length
      ? `<div class="report-kpi-grid">${countItems
          .map(
            ([k, v]) =>
              `<div class="stat-pill"><span class="stat-label">${esc(k)}</span><span class="stat-val mono accent-cyan">${esc(v)}</span></div>`
          )
          .join("")}</div>`
      : "";

    const renderList = (title, items, cls) => {
      if (!Array.isArray(items) || !items.length) {
        return `<div class="studio-audit-list ok"><strong>${esc(title)} (0)</strong><span class="muted">无异常</span></div>`;
      }
      return `<div class="studio-audit-list ${cls}"><strong>${esc(title)} (${items.length})</strong>${items
        .map((it) => `<div>• ${esc(typeof it === "string" ? it : JSON.stringify(it))}</div>`)
        .join("")}</div>`;
    };

    const conflicts = res.conflicts || [];
    const missingRefs = res.missing_refs || [];
    const warnings = res.warnings || [];
    box.innerHTML = `
      <div class="inline-group">
        <span class="tag ${valid ? "tag-emerald" : "tag-rose"} mono">${isImport ? "IMPORT" : "AUDIT"}: ${valid ? "VALID" : "INVALID"}</span>
        ${shaBadge}
        ${res.mode ? `<span class="tag tag-amber mono">mode=${esc(res.mode)}</span>` : ""}
        ${res.reloaded ? '<span class="tag tag-cyan mono">已热重载</span>' : ""}
      </div>
      ${countsHtml}
      ${renderList("冲突列表 (conflicts)", conflicts, "warn")}
      ${renderList("缺失引用 (missing_refs)", missingRefs, "err")}
      ${renderList("警告信息 (warnings)", warnings, "warn")}
    `;
  }

  async function validateStudioBundle() {
    let bundle;
    try {
      bundle = studioParseBundleTextarea();
    } catch (e) {
      toast(`JSON 解析失败: ${e.message}`, "err");
      return;
    }
    try {
      const res = await api("/api/admin/studio/bundle/validate", {
        method: "POST",
        body: { bundle },
      });
      studioRenderBundleAudit(res, false);
      toast(res.valid === false ? "审计发现阻断问题，请查看下方详情" : "整合包校验完成", res.valid === false ? "err" : "ok");
    } catch (e) {
      toast(`校验整合包失败: ${e.message}`, "err");
    }
  }

  async function importStudioBundle() {
    let bundle;
    try {
      bundle = studioParseBundleTextarea();
    } catch (e) {
      toast(`JSON 解析失败: ${e.message}`, "err");
      return;
    }
    const mode = $("studio-bundle-mode").value || "merge";
    const trigger_reload = $("studio-bundle-reload").checked;
    try {
      const res = await api("/api/admin/studio/bundle/import", {
        method: "POST",
        body: { bundle, mode, trigger_reload },
      });
      studioRenderBundleAudit(res, true);
      toast(`整合包导入完成 (${mode})`, "ok");
      loadStudioAll();
    } catch (e) {
      toast(`导入整合包失败: ${e.message}`, "err");
    }
  }

  // -------------------------------------------------------------------------
  // S5: Visual Level Editor & Simulator Bridge (arksim-v2)
  // -------------------------------------------------------------------------
  const STUDIO_LEVEL_CELL = 56;
  const STUDIO_TILE_META = {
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
  const STUDIO_ROUTE_COLORS = ["#38bdf8", "#f59e0b", "#10b981", "#f43f5e", "#a78bfa", "#2dd4bf", "#fb923c", "#f472b6"];

  function studioClampInt(val, min, max, fallback) {
    const n = Math.round(safeNum(val, fallback));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  function studioNormalizePos(rawPos, rows, cols) {
    if (!rawPos || typeof rawPos !== "object") return null;
    if (rawPos.row === undefined && rawPos.col === undefined && rawPos.r === undefined && rawPos.c === undefined) {
      return null;
    }
    const r = studioClampInt(rawPos.row ?? rawPos.r, 0, Math.max(0, rows - 1), 0);
    const c = studioClampInt(rawPos.col ?? rawPos.c, 0, Math.max(0, cols - 1), 0);
    return { row: r, col: c };
  }

  function studioNormalizeTileKey(k) {
    const key = String(k || "tile_road").trim();
    return STUDIO_TILE_META[key] ? key : "tile_road";
  }

  function studioSlugFromFilename(fname, fallbackPrefix) {
    const base = String(fname || "")
      .replace(/\.(aklevel|arksim-v2|level)\.json$/i, "")
      .replace(/\.json$/i, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .toLowerCase();
    return base || `${fallbackPrefix}_${Date.now().toString(36).slice(-4)}`;
  }

  function studioExtractSpawns(raw) {
    if (Array.isArray(raw.spawns)) {
      return raw.spawns.map((sp) => {
        const o = sp && typeof sp === "object" ? sp : {};
        return {
          wave: Math.max(1, Math.round(safeNum(o.wave, 1))),
          at: Math.max(0, safeNum(o.at ?? o.delay ?? o.preDelay ?? o.time, 0)),
          enemy_id: String(o.enemy_id ?? o.enemyId ?? o.key ?? "enemy_1007_slime").trim(),
          count: Math.max(1, Math.round(safeNum(o.count, 1))),
          interval: Math.max(0.1, safeNum(o.interval, 1.5)),
          route_index: Math.max(0, Math.round(safeNum(o.route_index ?? o.routeIndex, 0))),
          hp_mult: Math.max(0.1, safeNum(o.hp_mult ?? o.hpMult, 1)),
          atk_mult: Math.max(0.1, safeNum(o.atk_mult ?? o.atkMult, 1)),
          def_mult: Math.max(0.1, safeNum(o.def_mult ?? o.defMult, 1)),
          ms_mult: Math.max(0.1, safeNum(o.ms_mult ?? o.msMult, 1)),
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
              wave: wIdx + 1,
              at: Math.max(0, Number((fragT + safeNum(act.preDelay, 0)).toFixed(2))),
              enemy_id: String(act.key || "enemy_1007_slime").trim(),
              count: Math.max(1, Math.round(safeNum(act.count, 1))),
              interval: Math.max(0.1, safeNum(act.interval, 1.5)),
              route_index: Math.max(0, Math.round(safeNum(act.routeIndex ?? act.route_index, 0))),
              hp_mult: 1,
              atk_mult: 1,
              def_mult: 1,
              ms_mult: 1,
            });
          });
          baseT = fragT;
        });
      });
    }
    return out;
  }

  function studioCloneLevel(raw) {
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
      const mRaw = String(rObj.motion ?? rObj.motionMode ?? "WALK").toUpperCase();
      const motion = mRaw === "FLY" || mRaw === "1" ? "FLY" : "WALK";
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
          return {
            type: isWait ? "WAIT_FOR_SECONDS" : "MOVE",
            row: pos.row,
            col: pos.col,
            time: isWait ? Math.max(0.1, safeNum(cp.time ?? cp.wait ?? cp.duration, 2)) : 0,
          };
        })
        .filter(Boolean);
      return { motion, start, end, checkpoints };
    });

    if (!routes.length) {
      routes.push({
        motion: "WALK",
        start: { row: Math.floor(rows / 2), col: 0 },
        end: { row: Math.floor(rows / 2), col: cols - 1 },
        checkpoints: [],
      });
    }

    const spawns = studioExtractSpawns(src);
    return {
      schema: String(src.schema || "aklevel/v1"),
      id: String(src.id || ""),
      name: String(src.name || "未命名关卡"),
      desc: String(src.desc ?? src.description ?? ""),
      difficulty: String(src.difficulty || "NORMAL").toUpperCase(),
      builtin: Boolean(src.builtin ?? src.is_builtin),
      rows,
      cols,
      options: {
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

  function studioCreateStarterLevel() {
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
      desc: "双高台标准测试图，可自由绘制地形、路线与波次",
      difficulty: "NORMAL",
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
          motion: "WALK",
          start: { row: 2, col: 0 },
          end: { row: 2, col: 9 },
          checkpoints: [{ type: "MOVE", row: 2, col: 5, time: 0 }],
        },
      ],
      spawns: [
        {
          wave: 1,
          at: 1.5,
          enemy_id: "enemy_1007_slime",
          count: 4,
          interval: 2.0,
          route_index: 0,
          hp_mult: 1.0,
          atk_mult: 1.0,
          def_mult: 1.0,
          ms_mult: 1.0,
        },
      ],
    };
  }

  function studioReadLevelMetaToState() {
    const lv = state.studioLevel;
    if (!lv) return;
    lv.id = $("studio-level-id").value.trim();
    lv.name = $("studio-level-name").value.trim() || "未命名关卡";
    lv.desc = $("studio-level-desc").value.trim();
    lv.difficulty = $("studio-level-difficulty").value || "NORMAL";
    lv.options.initialCost = Math.max(0, Math.round(safeNum($("studio-level-init-cost").value, 12)));
    lv.options.maxCost = Math.max(1, Math.round(safeNum($("studio-level-max-cost").value, 99)));
    lv.options.maxLifePoint = Math.max(1, Math.round(safeNum($("studio-level-max-life").value, 3)));
    lv.options.characterLimit = Math.max(1, Math.round(safeNum($("studio-level-char-limit").value, 8)));
  }

  function studioBuildLevelPayload() {
    studioReadLevelMetaToState();
    const lv = state.studioLevel || studioCreateStarterLevel();
    return {
      schema: "aklevel/v1",
      id: lv.id,
      name: lv.name,
      desc: lv.desc,
      difficulty: lv.difficulty,
      rows: lv.rows,
      cols: lv.cols,
      options: {
        initialCost: lv.options.initialCost,
        maxCost: lv.options.maxCost,
        maxLifePoint: lv.options.maxLifePoint,
        characterLimit: lv.options.characterLimit,
      },
      tiles: lv.tiles.map((row) => row.slice()),
      routes: lv.routes.map((rt) => ({
        motion: rt.motion === "FLY" ? "FLY" : "WALK",
        start: rt.start ? { row: rt.start.row, col: rt.start.col } : { row: 0, col: 0 },
        end: rt.end ? { row: rt.end.row, col: rt.end.col } : { row: 0, col: lv.cols - 1 },
        checkpoints: (rt.checkpoints || []).map((cp) => ({
          type: cp.type === "WAIT_FOR_SECONDS" ? "WAIT_FOR_SECONDS" : "MOVE",
          row: cp.row,
          col: cp.col,
          time: cp.type === "WAIT_FOR_SECONDS" ? Math.max(0.1, safeNum(cp.time, 2)) : 0,
        })),
      })),
      spawns: (lv.spawns || []).map((sp) => ({
        wave: Math.max(1, Math.round(safeNum(sp.wave, 1))),
        at: Math.max(0, safeNum(sp.at, 0)),
        enemy_id: String(sp.enemy_id || "").trim(),
        count: Math.max(1, Math.round(safeNum(sp.count, 1))),
        interval: Math.max(0.1, safeNum(sp.interval, 1.5)),
        route_index: Math.max(0, Math.round(safeNum(sp.route_index, 0))),
        hp_mult: Math.max(0.1, safeNum(sp.hp_mult, 1)),
        atk_mult: Math.max(0.1, safeNum(sp.atk_mult, 1)),
        def_mult: Math.max(0.1, safeNum(sp.def_mult, 1)),
        ms_mult: Math.max(0.1, safeNum(sp.ms_mult, 1)),
      })),
    };
  }

  function studioBuildArksimV2(lv) {
    const payload = studioBuildLevelPayload();
    const mapTopToBottom = [];
    const tileEntries = [];
    for (let r = payload.rows - 1; r >= 0; r--) {
      const matRow = [];
      for (let c = 0; c < payload.cols; c++) {
        const key = payload.tiles[r][c];
        const meta = STUDIO_TILE_META[key] || STUDIO_TILE_META.tile_road;
        matRow.push(tileEntries.length);
        tileEntries.push({
          tileKey: key,
          row: r,
          col: c,
          heightType: meta.heightType,
          buildableType: meta.buildableType,
          passableMask: meta.passableMask,
        });
      }
      mapTopToBottom.push(matRow);
    }

    const waveBuckets = new Map();
    payload.spawns.forEach((sp) => {
      if (!waveBuckets.has(sp.wave)) waveBuckets.set(sp.wave, []);
      waveBuckets.get(sp.wave).push(sp);
    });
    const waves = Array.from(waveBuckets.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, list]) => ({
        preDelay: 0,
        postDelay: 0,
        fragments: [
          {
            preDelay: 0,
            actions: list.map((sp) => ({
              actionType: "SPAWN",
              key: sp.enemy_id,
              count: sp.count,
              interval: sp.interval,
              preDelay: sp.at,
              routeIndex: sp.route_index,
              hpMult: sp.hp_mult,
              atkMult: sp.atk_mult,
              defMult: sp.def_mult,
              msMult: sp.ms_mult,
            })),
          },
        ],
      }));

    return {
      format: "arksim-v2",
      schema: "arksim-v2",
      id: payload.id || "custom_level",
      name: payload.name,
      description: payload.desc,
      difficulty: payload.difficulty,
      meta: {
        rows: payload.rows,
        cols: payload.cols,
        ...payload.options,
      },
      options: { ...payload.options },
      mapData: {
        map: mapTopToBottom,
        tiles: tileEntries,
      },
      routes: payload.routes.map((rt) => ({
        motionMode: rt.motion,
        startPosition: rt.start,
        endPosition: rt.end,
        checkpoints: rt.checkpoints.map((cp) => ({
          type: cp.type,
          time: cp.time,
          position: { row: cp.row, col: cp.col },
        })),
      })),
      waves,
      spawns: payload.spawns,
    };
  }

  function studioResizeLevelGrid(newRows, newCols) {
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
    studioRenderLevelEditor();
    toast(`已调整地图尺寸为 ${rows}×${cols}`, "ok");
  }

  function studioCurrentRoute() {
    const lv = state.studioLevel;
    if (!lv || !Array.isArray(lv.routes) || !lv.routes.length) return null;
    const idx = Math.max(0, Math.min(lv.routes.length - 1, state.studioSelectedRouteIdx));
    state.studioSelectedRouteIdx = idx;
    return lv.routes[idx];
  }

  function studioRenderLevelSelect() {
    const sel = $("studio-level-select");
    if (!sel) return;
    const curId = state.studioLevel ? state.studioLevel.id : "";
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

  function studioRenderLevelStats() {
    const lv = state.studioLevel;
    if (!lv) return;
    const modeTag = $("studio-level-mode-tag");
    if (modeTag) {
      modeTag.textContent = lv.builtin ? "内置模板" : "自制草稿";
      modeTag.className = lv.builtin ? "tag tag-amber" : "tag tag-cyan";
    }
    const delBtn = $("btn-studio-level-delete");
    if (delBtn) delBtn.disabled = Boolean(lv.builtin);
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

  function studioRenderLevelMeta() {
    const lv = state.studioLevel;
    if (!lv) return;
    $("studio-level-id").value = lv.id || "";
    $("studio-level-name").value = lv.name || "";
    $("studio-level-desc").value = lv.desc || "";
    $("studio-level-difficulty").value = lv.difficulty || "NORMAL";
    $("studio-level-rows").value = lv.rows;
    $("studio-level-cols").value = lv.cols;
    $("studio-level-init-cost").value = lv.options.initialCost;
    $("studio-level-max-cost").value = lv.options.maxCost;
    $("studio-level-max-life").value = lv.options.maxLifePoint;
    $("studio-level-char-limit").value = lv.options.characterLimit;
  }

  function studioRenderLevelModeAndPalette() {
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
        ? `绘路模式（当前 R${state.studioSelectedRouteIdx}）：点击格子依次设置起点 / 中途节点 / 终点（row=0 在底部）`
        : `绘地模式（当前画笔: ${tileLabel}）：点击或拖拽格子绘制地形（row=0 在底部）`;
    }
  }

  function studioLevelTilePosToSvg(row, col, rows) {
    return {
      x: (col + 0.5) * STUDIO_LEVEL_CELL,
      y: (row + 0.5) * STUDIO_LEVEL_CELL,
    };
  }

  function studioPaintSingleCell(r, c) {
    const lv = state.studioLevel;
    if (!lv || !lv.tiles[r] || lv.tiles[r][c] === undefined) return;
    const key = state.studioActiveTile;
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

  function studioHandleLevelCellAction(r, c, isDrag) {
    const lv = state.studioLevel;
    if (!lv) return;
    if (state.studioLevelMode === "paint") {
      studioPaintSingleCell(r, c);
      return;
    }
    if (isDrag) return;
    if (!lv.routes.length) {
      lv.routes.push({ motion: "WALK", start: null, end: null, checkpoints: [] });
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
    studioRenderRouteSidebar();
    studioRenderLevelRouteSvg();
    studioUpdateSimMaxT();
    studioRenderLevelStats();
  }

  function studioRenderLevelGrid() {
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

  function studioGetRoutePoints(rt) {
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

  function studioRenderLevelRouteSvg() {
    const lv = state.studioLevel;
    const svg = $("studio-level-route-svg");
    if (!lv || !svg) return;
    const w = lv.cols * STUDIO_LEVEL_CELL;
    const h = lv.rows * STUDIO_LEVEL_CELL;
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const parts = [];
    lv.routes.forEach((rt, rIdx) => {
      const color = STUDIO_ROUTE_COLORS[rIdx % STUDIO_ROUTE_COLORS.length];
      const isSelected = rIdx === state.studioSelectedRouteIdx;
      const pts = studioGetRoutePoints(rt);
      if (!pts.length) return;
      const coords = pts.map((p) => studioLevelTilePosToSvg(p.row, p.col, lv.rows));
      const strokeW = isSelected ? 4 : 2.2;
      const opacity = isSelected ? 0.96 : 0.45;
      const dash = rt.motion === "FLY" ? ' stroke-dasharray="8 6"' : "";

      if (coords.length >= 2) {
        const polyStr = coords.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
        parts.push(
          `<polyline points="${polyStr}" fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}"${dash} />`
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
            `<polygon points="-5,-4 6,0 -5,4" fill="${color}" opacity="${opacity}" transform="translate(${mx.toFixed(1)},${my.toFixed(1)}) rotate(${ang.toFixed(1)})" />`
          );
        }
      }

      pts.forEach((p, idx) => {
        const c = coords[idx];
        if (p.kind === "start") {
          parts.push(`<circle cx="${c.x}" cy="${c.y}" r="11" fill="rgba(76,18,34,0.9)" stroke="${color}" stroke-width="2.5" opacity="${opacity}" />`);
          parts.push(`<text x="${c.x}" y="${c.y + 4}" text-anchor="middle" font-size="9" font-weight="700" fill="#fff" font-family="monospace">S${rIdx}</text>`);
        } else if (p.kind === "end") {
          parts.push(`<circle cx="${c.x}" cy="${c.y}" r="11" fill="rgba(12,47,74,0.92)" stroke="${color}" stroke-width="2.5" opacity="${opacity}" />`);
          parts.push(`<text x="${c.x}" y="${c.y + 4}" text-anchor="middle" font-size="9" font-weight="700" fill="#fff" font-family="monospace">E${rIdx}</text>`);
        } else {
          const fill = p.kind === "wait" ? "#f59e0b" : "#0b1120";
          const txtFill = p.kind === "wait" ? "#0b1120" : "#f1f5f9";
          const label = p.kind === "wait" ? `W${p.cpIdx + 1}` : `${p.cpIdx + 1}`;
          parts.push(`<circle cx="${c.x}" cy="${c.y}" r="9" fill="${fill}" stroke="${color}" stroke-width="2" opacity="${opacity}" />`);
          parts.push(`<text x="${c.x}" y="${c.y + 3.5}" text-anchor="middle" font-size="8.5" font-weight="700" fill="${txtFill}" font-family="monospace">${label}</text>`);
        }
      });
    });

    parts.push('<g id="studio-level-sim-layer"></g>');
    svg.innerHTML = parts.join("");
    studioRenderLevelSimFrame();
  }

  function studioRenderRouteSidebar() {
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
            <span class="muted">${esc(r.motion)}</span>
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
    if (motionSel && rt) motionSel.value = rt.motion || "WALK";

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
        studioRenderRouteSidebar();
        studioRenderLevelRouteSvg();
        studioUpdateSimMaxT();
      });
    });
    wpEl.querySelectorAll("[data-wp-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        rt.checkpoints.splice(Number(btn.dataset.wpDel), 1);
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
        studioRenderRouteSidebar();
        studioRenderLevelRouteSvg();
      });
    });
    wpEl.querySelectorAll("[data-wp-down]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const i = Number(btn.dataset.wpDown);
        if (i >= rt.checkpoints.length - 1) return;
        const tmp = rt.checkpoints[i + 1];
        rt.checkpoints[i + 1] = rt.checkpoints[i];
        rt.checkpoints[i] = tmp;
        studioRenderRouteSidebar();
        studioRenderLevelRouteSvg();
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
        studioUpdateSimMaxT();
      });
    });
  }

  // --- 2D Wave Timeline Preview Player ---
  function studioBuildSimSchedule(lv) {
    if (!lv) return { instances: [], maxT: 30 };
    const instances = [];
    let maxEnd = 10;

    lv.spawns.forEach((sp) => {
      const rIdx = Math.max(0, Math.min(lv.routes.length - 1, Math.round(safeNum(sp.route_index, 0))));
      const rt = lv.routes[rIdx];
      const pts = studioGetRoutePoints(rt);
      if (!pts.length) return;
      const enemyMeta = state.studioEnemyCache[sp.enemy_id] || {};
      const baseSpeed = Math.max(0.25, safeNum(enemyMeta.move_speed ?? enemyMeta.ms, 1.0));
      const tileSpeed = Math.max(0.2, baseSpeed * Math.max(0.1, safeNum(sp.ms_mult, 1)));
      const count = Math.max(1, Math.min(40, Math.round(safeNum(sp.count, 1))));
      const interval = Math.max(0.1, safeNum(sp.interval, 1.5));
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
          isHeavy: safeNum(sp.hp_mult, 1) >= 2 || String(enemyMeta.level_type || "").toUpperCase() === "BOSS",
          segs,
          startPos: pts[0],
        });
      }
    });

    return { instances, maxT: Math.max(10, Math.ceil(maxEnd + 2)) };
  }

  function studioUpdateSimMaxT() {
    const { maxT } = studioBuildSimSchedule(state.studioLevel);
    state.studioLevelSim.maxT = maxT;
    if (state.studioLevelSim.t > maxT) state.studioLevelSim.t = maxT;
    const scrub = $("studio-level-scrubber");
    if (scrub) scrub.max = String(maxT);
    studioRenderLevelSimFrame();
  }

  function studioRenderLevelSimFrame() {
    const lv = state.studioLevel;
    const sim = state.studioLevelSim;
    const layer = $("studio-level-sim-layer");
    const scrub = $("studio-level-scrubber");
    const timeLbl = $("studio-level-time-label");
    const activeLbl = $("studio-level-active-enemies");
    if (scrub) scrub.value = sim.t.toFixed(1);
    if (timeLbl) timeLbl.textContent = `${sim.t.toFixed(1)}s / ${sim.maxT.toFixed(1)}s`;
    if (!lv || !layer) return;

    const { instances } = studioBuildSimSchedule(lv);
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
      const radius = inst.isHeavy ? 11 : 8;
      const stroke = waiting ? "#fbbf24" : color;
      dots.push(
        `<g transform="translate(${pos.x.toFixed(1)},${pos.y.toFixed(1)})"><circle r="${radius}" fill="rgba(15,23,42,0.92)" stroke="${stroke}" stroke-width="2.5" /><text y="3" text-anchor="middle" font-size="7" font-weight="700" fill="#f8fafc" font-family="monospace">${esc(inst.shortLabel)}</text></g>`
      );
    });

    layer.innerHTML = dots.join("");
    if (activeLbl) activeLbl.textContent = `场上: ${active} · 完成: ${finished}`;
  }

  function studioStopLevelSim() {
    const sim = state.studioLevelSim;
    sim.playing = false;
    if (sim.rafId) {
      cancelAnimationFrame(sim.rafId);
      sim.rafId = 0;
    }
    const btn = $("btn-studio-level-play");
    if (btn) btn.textContent = "播放预览";
  }

  function studioStepLevelSim(ts) {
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

  function studioToggleLevelSimPlay() {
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

  function studioResetLevelSim() {
    studioStopLevelSim();
    state.studioLevelSim.t = 0;
    studioUpdateSimMaxT();
  }

  // --- Enemy Picker & Spawns Table ---
  function studioRenderSpawnsTable() {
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
            `<option value="${idx}" ${Number(selectedIdx) === idx ? "selected" : ""}>R${idx} (${esc(r.motion)})</option>`
        )
        .join("");

    tbody.innerHTML = lv.spawns
      .map(
        (sp, i) => `<tr data-spawn-idx="${i}">
          <td><input type="number" class="input mono" min="1" step="1" data-sf="wave" value="${esc(sp.wave)}" /></td>
          <td><input type="number" class="input mono" min="0" step="0.5" data-sf="at" value="${esc(sp.at)}" /></td>
          <td><input type="text" class="input mono spawn-enemy-input" data-sf="enemy_id" value="${esc(sp.enemy_id)}" /></td>
          <td><input type="number" class="input mono" min="1" step="1" data-sf="count" value="${esc(sp.count)}" /></td>
          <td><input type="number" class="input mono" min="0.1" step="0.5" data-sf="interval" value="${esc(sp.interval)}" /></td>
          <td><select class="input mono" data-sf="route_index">${routeOpts(sp.route_index)}</select></td>
          <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="hp_mult" value="${esc(sp.hp_mult)}" /></td>
          <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="atk_mult" value="${esc(sp.atk_mult)}" /></td>
          <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="def_mult" value="${esc(sp.def_mult)}" /></td>
          <td><input type="number" class="input mono" min="0.1" step="0.1" data-sf="ms_mult" value="${esc(sp.ms_mult)}" /></td>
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
        } else if (field === "wave" || field === "count" || field === "route_index") {
          sp[field] = Math.round(safeNum(el.value, field === "route_index" ? 0 : 1));
        } else {
          sp[field] = safeNum(el.value, field === "at" ? 0 : 1);
        }
        studioRenderLevelStats();
        studioUpdateSimMaxT();
      });
    });
    tbody.querySelectorAll("[data-spawn-del]").forEach((btn) => {
      btn.addEventListener("click", () => {
        lv.spawns.splice(Number(btn.dataset.spawnDel), 1);
        studioRenderSpawnsTable();
      });
    });
    studioRenderLevelStats();
    studioUpdateSimMaxT();
  }

  async function searchStudioEnemies() {
    const resBox = $("studio-enemy-results");
    if (!resBox) return;
    const q = $("studio-enemy-search").value.trim();
    const level_type = $("studio-enemy-type").value || "ALL";
    try {
      const data = await api(`/api/admin/studio/enemies${qp({ q, level_type })}`);
      const list = Array.isArray(data) ? data : data.enemies || data.items || [];
      if (!list.length) {
        resBox.innerHTML = '<div class="muted small-meta studio-stage-empty">未找到匹配敌人</div>';
        return;
      }
      list.forEach((en) => {
        const eid = String(en.enemy_id || en.id || en.key || "");
        if (eid) state.studioEnemyCache[eid] = en;
      });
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
            wave: lv.spawns.length ? lv.spawns[lv.spawns.length - 1].wave : 1,
            at: Number((lastAt + 3).toFixed(1)),
            enemy_id: eid,
            count: 3,
            interval: 2.0,
            route_index: Math.max(0, Math.min(lv.routes.length - 1, state.studioSelectedRouteIdx)),
            hp_mult: 1.0,
            atk_mult: 1.0,
            def_mult: 1.0,
            ms_mult: 1.0,
          });
          studioRenderSpawnsTable();
          toast(`已加入波次: ${eid}`, "ok");
        });
      });
    } catch (e) {
      resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">检索敌人失败: ${esc(e.message)}</div>`;
    }
  }

  function studioRenderLevelEditor() {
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
  function studioRenderLevelBindings() {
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

  async function loadStudioLevels(silent = false, selectId = "") {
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

      const targetId = selectId || (state.studioLevel && state.studioLevel.id) || (list[0] && list[0].id) || "";
      if (targetId) {
        const match = list.find((item) => String(item.id) === String(targetId));
        if (match) {
          if (Array.isArray(match.tiles)) {
            state.studioLevel = studioCloneLevel(match);
          } else {
            await selectStudioLevel(targetId, true);
            return;
          }
        } else if (!state.studioLevel) {
          state.studioLevel = studioCreateStarterLevel();
        }
      } else if (!state.studioLevel) {
        state.studioLevel = studioCreateStarterLevel();
      }
      studioRenderLevelEditor();
      studioRenderSummary(state.studioSummary || {});
    } catch (e) {
      if (!state.studioLevel) {
        state.studioLevel = studioCreateStarterLevel();
        studioRenderLevelEditor();
      }
      studioRenderLevelBindings();
      if (!silent) toast(`加载关卡列表失败: ${e.message}`, "err");
    }
  }

  async function selectStudioLevel(levelId, silent = false) {
    if (!levelId) return;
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
    state.studioLevel = studioCloneLevel(found);
    state.studioSelectedRouteIdx = 0;
    studioRenderLevelEditor();
  }

  async function saveStudioLevel() {
    const payload = studioBuildLevelPayload();
    if (!payload.id) {
      toast("请填写关卡 ID (id)", "err");
      return;
    }
    try {
      const res = await api("/api/admin/studio/levels", { method: "POST", body: payload });
      const savedId = (res.level && res.level.id) || res.id || payload.id;
      toast(`已保存自定义关卡: ${savedId}`, "ok");
      await loadStudioLevels(true, savedId);
      loadStudioSummary(true);
    } catch (e) {
      toast(`保存关卡失败: ${e.message}`, "err");
    }
  }

  async function deleteStudioLevel() {
    const lv = state.studioLevel;
    if (!lv || !lv.id) return;
    if (lv.builtin) {
      toast("内置关卡不可删除，可修改 ID 后另存为自制关卡", "err");
      return;
    }
    try {
      await api(`/api/admin/studio/levels/${encodeURIComponent(lv.id)}`, { method: "DELETE" });
      toast(`已删除自定义关卡: ${lv.id}`, "ok");
      state.studioLevel = null;
      await loadStudioLevels(true);
      loadStudioSummary(true);
    } catch (e) {
      toast(`删除关卡失败: ${e.message}`, "err");
    }
  }

  function exportStudioLevel() {
    const payload = studioBuildLevelPayload();
    studioDownloadJson(payload, `${payload.id || "custom_level"}.aklevel.json`);
  }

  function importStudioLevelFile(file) {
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
        state.studioLevel = cloned;
        state.studioSelectedRouteIdx = 0;
        studioRenderLevelEditor();
        toast(`已导入 ${cloned.name}，记得点击「保存关卡」`, "ok");
      } catch (e) {
        toast(`导入 .aklevel.json 失败: ${e.message}`, "err");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function importOfficialLevelFile(file) {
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
          body: { id: slug, name: file.name.replace(/\.json$/i, ""), level_data: parsed },
        });
        const lvObj = res.level || res;
        state.studioLevel = studioCloneLevel(lvObj);
        state.studioLevel.builtin = false;
        state.studioSelectedRouteIdx = 0;
        studioRenderLevelEditor();
        toast(`已导入官服关卡二创: ${state.studioLevel.id}`, "ok");
        await loadStudioLevels(true, state.studioLevel.id);
        loadStudioSummary(true);
      } catch (e) {
        toast(`导入官服关卡失败: ${e.message}`, "err");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  async function exportOfficialLevelData() {
    const lv = state.studioLevel;
    if (!lv || !lv.id) {
      toast("请先保存并选择一个关卡", "err");
      return;
    }
    try {
      const res = await api(`/api/admin/studio/levels/${encodeURIComponent(lv.id)}/compile`);
      const out = res.level_data || res.compiled || res;
      studioDownloadJson(out, `${lv.id}.level.json`);
    } catch (e) {
      toast(`导出官方 LevelData 失败: ${e.message}`, "err");
    }
  }

  // --- Official Engine Carrier Bindings ---
  async function bindStudioLevelToCarrier() {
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

  async function unbindStudioLevelCarrier(stageId) {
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

  async function searchStudioLevelStages() {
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
  function studioShowSimResult(text, isErr = false) {
    const box = $("studio-sim-result-box");
    if (!box) return;
    box.classList.remove("hidden");
    box.textContent = text;
    box.style.borderLeftColor = isErr ? "var(--rose)" : "var(--cyan)";
  }

  function studioSetSimStatusPill(online, latencyMs, label) {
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

  async function loadSimulatorBridgeConfig(silent = false) {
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

  async function saveSimulatorBridgeConfig() {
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

  async function probeSimulatorBridge() {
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

  function openExternalSimulator() {
    let raw = ($("studio-sim-host").value || "").trim();
    const sep = ":" + "/" + "/";
    const sepIdx = raw.indexOf(sep);
    if (sepIdx >= 0) raw = raw.slice(sepIdx + sep.length);
    const cleanHost = raw.replace(/^\/+|\/+$/g, "");
    if (!cleanHost) {
      toast("请先填写 simulator_host（例如 127.0.0.1:3000）", "err");
      return;
    }
    const useHttps = $("studio-sim-https").checked;
    const scheme = useHttps ? "https:" : "http:";
    const targetUrl = scheme + "//" + cleanHost;
    window.open(targetUrl, "_blank", "noopener");
  }

  function exportArksimV2Json() {
    const out = studioBuildArksimV2(state.studioLevel);
    studioDownloadJson(out, `${out.id || "custom_level"}.arksim-v2.json`);
  }

  async function copyArksimV2Json() {
    const out = studioBuildArksimV2(state.studioLevel);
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

  async function writeLevelToSimulatorDir() {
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
      const outPath = res.path || res.output_path || res.file || "";
      studioShowSimResult(`已写入本地导出目录${outPath ? `: ${outPath}` : ""}`);
      toast("已写入模拟器本地导出目录", "ok");
    } catch (e) {
      studioShowSimResult(`写入本地导出目录失败: ${e.message}`, true);
      toast(`写入失败: ${e.message}`, "err");
    }
  }

  function importArksimV2File(file) {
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
          body: { id: slug, name: file.name.replace(/\.json$/i, ""), data: parsed },
        });
        const lvObj = res.level || res;
        state.studioLevel = studioCloneLevel(lvObj);
        state.studioLevel.builtin = false;
        state.studioSelectedRouteIdx = 0;
        studioRenderLevelEditor();
        studioShowSimResult(`已导入 arksim-v2 关卡: ${state.studioLevel.id}`);
        toast(`已导入 arksim-v2 关卡: ${state.studioLevel.id}`, "ok");
        await loadStudioLevels(true, state.studioLevel.id);
        loadStudioSummary(true);
      } catch (e) {
        studioShowSimResult(`导入 arksim-v2 失败: ${e.message}`, true);
        toast(`导入 arksim-v2 失败: ${e.message}`, "err");
      }
    };
    reader.readAsText(file, "utf-8");
  }

  function loadStudioAll() {
    studioRenderLegend();
    Promise.allSettled([
      loadStudioSummary(true),
      loadStudioPacks(true),
      loadStudioRules(true),
      loadStudioTechTree(true),
      loadReports(true),
      loadStudioStories(true),
      loadStudioChars(true),
      loadStudioIllustOptions(true),
      loadStudioLevels(true),
      loadSimulatorBridgeConfig(true),
    ]);
  }

  // -------------------------------------------------------------------------
  // Event Binding & Bootstrap
  // -------------------------------------------------------------------------
  async function refreshAll() {
    try {
      await loadStatus();
      await Promise.all([loadRlv2State(), loadTrainer(), loadSeasons()]);
      if ($("tab-studio") && $("tab-studio").classList.contains("active")) {
        loadStudioAll();
      }
    } catch (e) {
      toast(`刷新失败: ${e.message}`, "err");
    }
  }

  function bindEvents() {
    $("player-select").addEventListener("change", async (e) => {
      state.playerId = e.target.value;
      await loadRlv2State();
      loadSnapshots();
      if ($("tab-gacha-sandbox").classList.contains("active")) {
        loadSandboxState();
        loadSandboxSnapshots();
      }
      if ($("tab-slots-illusts").classList.contains("active")) {
        loadSlots();
      }
      if ($("tab-mod-sandbox").classList.contains("active")) {
        loadReplays(true);
      }
      if ($("tab-studio") && $("tab-studio").classList.contains("active")) {
        loadReports(true);
        loadStudioSummary(true);
      }
      toast(`已切换至存档玩家: ${state.playerId}`, "ok");
    });

    $("btn-refresh-all").addEventListener("click", () => {
      refreshAll().then(() => toast("已同步最新状态", "ok"));
    });

    $("btn-save-config").addEventListener("click", saveConfig);
    $("cfg-crisis-season-select").addEventListener("change", (e) => {
      if (e.target.value) $("cfg-crisis-season").value = e.target.value;
    });
    $("cfg-tower-season-select").addEventListener("change", (e) => {
      $("cfg-tower-season").value = e.target.value;
    });
    $("cfg-crisis-season").addEventListener("input", syncSeasonDropdowns);
    $("cfg-tower-season").addEventListener("input", syncSeasonDropdowns);

    // Quick actions
    $("qa-rich").addEventListener("click", () => applyProperties({ gold: 999, hope: 99 }));
    $("qa-tank").addEventListener("click", () => applyProperties({ hp_current: 50, hp_max: 50, shield: 50, capacity: 20 }));
    $("qa-max-squad").addEventListener("click", maxAllSquad);
    $("qa-quick-sl").addEventListener("click", () => createSnapshot("快捷手动 SL"));
    $("qa-king-hp1").addEventListener("click", () => applyProperties({ hp_current: 1, shield: 30 }));
    $("qa-free-shop").addEventListener("click", freeShopRefresh);
    $("qa-unlock-stages").addEventListener("click", quickUnlockStages);
    $("qa-max-currencies").addEventListener("click", quickMaxCurrencies);

    // Rlv2 Builder
    $("btn-apply-props").addEventListener("click", () => applyProperties());
    $("btn-fill-999").addEventListener("click", () =>
      applyProperties({ gold: 999, hope: 99, hp_current: 50, hp_max: 50, shield: 50, capacity: 20, level: 10 })
    );
    $("btn-apply-module").addEventListener("click", applyModuleProperties);
    $("btn-squad-max-all").addEventListener("click", maxAllSquad);
    $("btn-grant-ticket").addEventListener("click", grantTickets);
    $("btn-shop-refresh").addEventListener("click", freeShopRefresh);
    $("btn-refresh-endings").addEventListener("click", () => loadRlv2Endings());

    // Relics & Catalog
    $("btn-save-custom-preset").addEventListener("click", saveCurrentAsCustomPreset);
    $("relic-theme-select").addEventListener("change", () => {
      state.relicTheme = $("relic-theme-select").value;
      loadPresets();
      searchCatalog();
    });
    $("btn-catalog-search").addEventListener("click", searchCatalog);
    $("catalog-kind-select").addEventListener("change", searchCatalog);
    let searchTimer = null;
    $("catalog-search-input").addEventListener("input", () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(searchCatalog, 220);
    });

    // Snapshots
    $("btn-create-snap").addEventListener("click", () => createSnapshot());
    $("btn-toggle-auto-sl").addEventListener("click", async () => {
      const next = !$("cfg-auto-sl").checked;
      $("cfg-auto-sl").checked = next;
      await saveConfig();
    });

    // Trainer sliders & commands
    $("tr-damage-mult").addEventListener("input", (e) => {
      $("tr-damage-val").textContent = `${Number(e.target.value).toFixed(1)}x`;
    });
    $("tr-damage-mult").addEventListener("change", (e) => {
      updateTrainer({ damage_mult: parseFloat(e.target.value) }, `伤害倍率已设为 ${e.target.value}x`);
    });
    $("tr-speed-mult").addEventListener("input", (e) => {
      $("tr-speed-val").textContent = `${Number(e.target.value).toFixed(1)}x`;
    });
    $("tr-speed-mult").addEventListener("change", (e) => {
      updateTrainer({ speed_mult: parseFloat(e.target.value) }, `局内倍速已设为 ${e.target.value}x`);
    });

    document.querySelectorAll("[data-trainer-cmd]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cmd = btn.dataset.trainerCmd;
        updateTrainer({ command: cmd }, `已下发即时指令: ${cmd}`);
      });
    });

    $("btn-trainer-reset").addEventListener("click", () => {
      updateTrainer({ reset: true }, "所有战斗修改器已重置为默认");
    });

    // Box & Save I/O
    $("btn-box-search").addEventListener("click", searchBoxChars);
    $("box-search-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchBoxChars();
    });
    $("btn-export-save").addEventListener("click", exportSave);
    if ($("btn-preview-import")) {
      $("btn-preview-import").addEventListener("click", () => {
        const raw = $("save-json-textarea").value.trim();
        if (!raw) {
          toast("请先粘贴或读取存档 JSON", "err");
          return;
        }
        previewImportFromText(raw);
      });
    }
    if ($("btn-refresh-backups")) {
      $("btn-refresh-backups").addEventListener("click", loadImportBackups);
    }
    if ($("btn-restore-backup")) {
      $("btn-restore-backup").addEventListener("click", restoreSelectedBackup);
    }
    $("btn-import-save").addEventListener("click", () => {
      const raw = $("save-json-textarea").value.trim();
      if (!raw) {
        toast("请先粘贴或选择存档 JSON", "err");
        return;
      }
      importSaveFromText(raw);
    });
    $("import-file-input").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = String(reader.result || "");
        $("save-json-textarea").value = text;
        previewImportFromText(text);
      };
      reader.readAsText(file, "utf-8");
      e.target.value = "";
    });

    // Gacha Simulator & Sandbox
    $("btn-gacha-search").addEventListener("click", loadGachaPools);
    $("gacha-rule-select").addEventListener("change", loadGachaPools);
    $("gacha-search-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") loadGachaPools();
    });
    $("btn-gacha-pull-1").addEventListener("click", () => doGachaPull(1));
    $("btn-gacha-pull-10").addEventListener("click", () => doGachaPull(10));
    $("btn-gacha-reset-pity").addEventListener("click", resetGachaPity);

    $("btn-sandbox-refresh").addEventListener("click", () => {
      loadSandboxState();
      loadSandboxSnapshots();
    });
    $("btn-sandbox-mutate").addEventListener("click", () => mutateSandbox());
    $("btn-sandbox-max-all").addEventListener("click", () =>
      mutateSandbox({ max_materials: true, max_crafts: true, unlock_zones: true })
    );
    $("btn-sb-create-snap").addEventListener("click", createSandboxSnapshot);

    // Save Slots & Illust Studio
    $("btn-slots-refresh").addEventListener("click", loadSlots);
    $("btn-slot-save").addEventListener("click", saveSlot);
    $("btn-slot-preset-allmax").addEventListener("click", () => createPresetSlot("all_max"));
    $("btn-slot-preset-starter").addEventListener("click", () => createPresetSlot("starter_rlv2"));

    $("btn-illust-refresh").addEventListener("click", loadIllustsState);
    $("illust-enabled").addEventListener("change", (e) =>
      updateIllustConfig(
        {
          enabled: e.target.checked,
          missing_use_placeholder_png: $("illust-placeholder").checked,
        },
        "已更新立绘开关并热重载"
      )
    );
    $("illust-placeholder").addEventListener("change", (e) =>
      updateIllustConfig(
        {
          enabled: $("illust-enabled").checked,
          missing_use_placeholder_png: e.target.checked,
        },
        "已更新占位图策略并热重载"
      )
    );
    $("illust-file-input").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      if (!$("illust-filename-input").value.trim()) {
        $("illust-filename-input").value = file.name.endsWith(".png") ? file.name : `${file.name}.png`;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        const commaIdx = dataUrl.indexOf(",");
        state.illustDataBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        $("illust-preview-img").src = dataUrl;
        $("illust-preview-meta").textContent = `${file.name} · ${fmtBytes(file.size)}`;
        $("illust-preview-wrap").classList.remove("hidden");
      };
      reader.readAsDataURL(file);
      e.target.value = "";
    });
    $("btn-illust-upload").addEventListener("click", uploadIllustPng);
    $("btn-illust-bind").addEventListener("click", () => {
      const targetId = $("illust-target-custom").value.trim() || $("illust-target-select").value.trim();
      const filename = $("illust-file-select").value.trim();
      if (!targetId || !filename) {
        toast("请选择目标 ID 和要绑定的 PNG 文件", "err");
        return;
      }
      updateIllustConfig(
        { set_override: { target_id: targetId, filename } },
        `已绑定 ${targetId} -> ${filename} 并热重载`
      );
    });

    // Tab 9: Operator Mod Sandbox, Battle Replays, Topology & LAN Info
    $("btn-opmod-refresh").addEventListener("click", () => {
      loadActiveMods(false);
      searchModOperators(true);
    });
    $("btn-opmod-search").addEventListener("click", () => searchModOperators(false));
    $("opmod-search-input").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchModOperators(false);
    });
    let opmodSearchTimer = null;
    $("opmod-search-input").addEventListener("input", () => {
      clearTimeout(opmodSearchTimer);
      opmodSearchTimer = setTimeout(() => searchModOperators(true), 240);
    });

    [
      "opmod-hp-mult",
      "opmod-atk-mult",
      "opmod-def-mult",
      "opmod-res-add",
      "opmod-cost-delta",
      "opmod-block-add",
      "opmod-atk-speed-add",
      "opmod-respawn-mult",
      "opmod-sp-cost-mult",
      "opmod-init-sp-add",
    ].forEach((id) => {
      $(id).addEventListener("input", renderModPreview);
    });

    document.querySelectorAll("[data-opmod-preset]").forEach((btn) => {
      btn.addEventListener("click", () => saveOperatorMod(btn.dataset.opmodPreset));
    });
    $("btn-opmod-save").addEventListener("click", () => saveOperatorMod(null));
    $("btn-opmod-delete").addEventListener("click", () => {
      if (!state.selectedModOp) {
        toast("请先选择一名干员", "err");
        return;
      }
      const cid = state.selectedModOp.char_id || state.selectedModOp.charId || state.selectedModOp.id;
      deleteOperatorMod(cid);
    });
    $("btn-opmod-reset-all").addEventListener("click", resetAllMods);
    $("btn-opmod-export").addEventListener("click", exportModsJson);
    $("btn-opmod-import").addEventListener("click", importModsJson);
    $("btn-opmod-clear-json").addEventListener("click", () => {
      $("opmod-json-textarea").value = "";
    });
    $("opmod-loader-enabled").addEventListener("change", (e) => toggleModLoader(e.target.checked));

    $("btn-replay-refresh").addEventListener("click", () => loadReplays(false));
    $("btn-replay-import").addEventListener("click", importReplay);
    $("btn-replay-clear").addEventListener("click", () => {
      $("replay-json-textarea").value = "";
    });

    $("btn-topo-refresh").addEventListener("click", () => loadTopologyStatus(false));
    $("btn-lan-refresh").addEventListener("click", () => loadLanInfo(false));

    // Tab 10: Roguelike Studio, Rules, Tech Tree & Battle DPS Reports
    studioRenderLegend();
    $("btn-studio-refresh-packs").addEventListener("click", () => loadStudioPacks(false));
    $("studio-pack-select").addEventListener("change", (e) => selectStudioPack(e.target.value));
    $("btn-studio-new-pack").addEventListener("click", () => {
      state.studioPack = studioCreateStarterPack();
      state.studioZoneIdx = 0;
      state.studioSelectedNodeId = "";
      state.studioLinkSourceId = "";
      studioRenderEditor();
      toast("已创建新自制包草稿，编辑后点击「保存自制包」", "ok");
    });
    $("btn-studio-save-pack").addEventListener("click", saveStudioPack);
    $("btn-studio-delete-pack").addEventListener("click", deleteStudioPack);
    $("btn-studio-export-pack").addEventListener("click", exportStudioPack);
    $("studio-import-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importStudioPackFile(file);
      e.target.value = "";
    });
    $("btn-studio-apply-pack").addEventListener("click", applyStudioPackToRun);

    [
      "studio-pack-id",
      "studio-pack-name",
      "studio-pack-theme",
      "studio-pack-desc",
      "studio-bonus-gold",
      "studio-bonus-hope",
      "studio-bonus-hp",
      "studio-bonus-shield",
    ].forEach((id) => {
      $(id).addEventListener("change", () => studioReadPackInputsToState());
    });

    $("btn-studio-add-zone").addEventListener("click", () => {
      if (!state.studioPack) state.studioPack = studioCreateStarterPack();
      const nextNum = state.studioPack.zones.length + 1;
      state.studioPack.zones.push({
        zone: nextNum,
        name: "",
        nodes: [{ id: "2", x: 0, y: 2, type: "BATTLE", zone_end: true, stage_id: "", next: [] }],
      });
      state.studioZoneIdx = state.studioPack.zones.length - 1;
      state.studioSelectedNodeId = "2";
      studioRenderEditor();
    });
    $("btn-studio-del-zone").addEventListener("click", () => {
      if (!state.studioPack || state.studioPack.zones.length <= 1) {
        toast("至少保留 1 层 Zone", "err");
        return;
      }
      state.studioPack.zones.splice(state.studioZoneIdx, 1);
      state.studioPack.zones.forEach((z, idx) => {
        z.zone = idx + 1;
      });
      state.studioZoneIdx = Math.max(0, state.studioZoneIdx - 1);
      state.studioSelectedNodeId = "";
      state.studioLinkSourceId = "";
      studioRenderEditor();
    });

    $("btn-studio-add-node").addEventListener("click", studioAddNode);
    $("btn-studio-link-mode").addEventListener("click", () => {
      state.studioLinkMode = !state.studioLinkMode;
      state.studioLinkSourceId = "";
      $("studio-canvas-hint").textContent = state.studioLinkMode
        ? "连线模式：点击源节点再点击目标节点切换有向边"
        : "拖拽节点可吸附网格 (0..7 × 0..4)";
      studioRenderEditor();
    });
    $("btn-studio-del-node").addEventListener("click", studioDeleteSelectedNode);
    $("btn-studio-auto-layout").addEventListener("click", studioAutoLayout);

    const studioSvg = $("studio-map-svg");
    studioSvg.addEventListener("pointermove", studioOnSvgPointerMove);
    studioSvg.addEventListener("pointerup", studioOnSvgPointerUp);
    studioSvg.addEventListener("pointercancel", studioOnSvgPointerUp);

    $("studio-ins-type").addEventListener("change", (e) => {
      const zone = studioCurrentZone();
      const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;
      if (!node) return;
      node.type = e.target.value;
      studioRenderSvg();
    });
    $("studio-ins-zone-end").addEventListener("change", (e) => {
      const zone = studioCurrentZone();
      const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;
      if (!node) return;
      node.zone_end = e.target.checked;
      studioRenderSvg();
    });
    $("studio-ins-stage").addEventListener("input", (e) => {
      const zone = studioCurrentZone();
      const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;
      if (!node) return;
      node.stage_id = e.target.value.trim();
      studioRenderSvg();
    });
    $("btn-studio-stage-search").addEventListener("click", searchStudioStages);
    $("studio-stage-query").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchStudioStages();
    });
    let studioStageTimer = null;
    $("studio-stage-query").addEventListener("input", () => {
      clearTimeout(studioStageTimer);
      studioStageTimer = setTimeout(searchStudioStages, 260);
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.studioLinkMode) {
        state.studioLinkMode = false;
        state.studioLinkSourceId = "";
        $("studio-canvas-hint").textContent = "拖拽节点可吸附网格 (0..7 × 0..4)";
        studioRenderEditor();
      }
    });

    $("btn-studio-refresh-rules").addEventListener("click", () => loadStudioRules(false));
    $("btn-studio-save-rules").addEventListener("click", saveStudioRules);
    $("btn-studio-tech-all-on").addEventListener("click", () => updateStudioTechTree({ set_all: true }));
    $("btn-studio-tech-all-off").addEventListener("click", () => updateStudioTechTree({ set_all: false }));
    $("btn-studio-tech-refresh").addEventListener("click", () => loadStudioTechTree(false));

    $("btn-reports-refresh").addEventListener("click", () => loadReports(false));
    $("btn-reports-clear").addEventListener("click", clearReports);

    // Tab 10: Summary Strip & 5-button Sub-Nav
    $("btn-studio-sum-refresh").addEventListener("click", () => loadStudioSummary(false));
    document.querySelectorAll(".studio-subnav-btn").forEach((btn) => {
      btn.addEventListener("click", () => studioSwitchSubView(btn.dataset.studioView));
    });

    // Tab 10 S3: Story & Event Workshop
    $("btn-studio-story-refresh").addEventListener("click", () => loadStudioStories(false));
    $("studio-story-select").addEventListener("change", (e) => selectStudioStory(e.target.value));
    $("btn-studio-story-activate").addEventListener("click", () => activateStudioStory("current"));
    $("btn-studio-story-deactivate").addEventListener("click", () => activateStudioStory("__none__"));
    $("btn-studio-story-new").addEventListener("click", () => {
      state.studioStory = studioCreateStarterStory();
      state.studioSelectedSceneIdx = 0;
      studioRenderStoryEditor();
      toast("已创建新剧情草稿，编辑后点击「保存剧情」", "ok");
    });
    $("btn-studio-story-save").addEventListener("click", saveStudioStory);
    $("btn-studio-story-delete").addEventListener("click", deleteStudioStory);
    $("btn-studio-story-export").addEventListener("click", exportStudioStory);
    $("studio-story-import-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importStudioStoryFile(file);
      e.target.value = "";
    });
    $("btn-studio-story-preview").addEventListener("click", openStudioStoryPreview);
    $("btn-studio-preview-close").addEventListener("click", closeStudioStoryPreview);
    $("studio-story-preview-backdrop").addEventListener("click", closeStudioStoryPreview);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeStudioStoryPreview();
    });

    ["studio-story-id", "studio-story-name", "studio-story-theme", "studio-story-desc", "studio-story-entry"].forEach(
      (id) => {
        $(id).addEventListener("change", () => {
          studioReadStoryMetaToState();
          studioRenderSceneList();
        });
      }
    );

    $("btn-studio-scene-add").addEventListener("click", () => {
      if (!state.studioStory) state.studioStory = studioCreateStarterStory();
      const scenes = state.studioStory.scenes;
      let idx = scenes.length + 1;
      let sid = `scene_${idx}`;
      while (scenes.some((s) => s.scene_id === sid)) {
        idx++;
        sid = `scene_${idx}`;
      }
      scenes.push({ scene_id: sid, carrier_scene_id: "", title: `新场景 ${idx}`, body: "", choices: [] });
      state.studioSelectedSceneIdx = scenes.length - 1;
      if (!state.studioStory.entry_scene_id) state.studioStory.entry_scene_id = sid;
      studioRenderStoryEditor();
    });
    $("btn-studio-scene-del").addEventListener("click", () => {
      const st = state.studioStory;
      if (!st || st.scenes.length <= 1) {
        toast("至少保留 1 个场景", "err");
        return;
      }
      const removed = st.scenes.splice(state.studioSelectedSceneIdx, 1)[0];
      if (removed) {
        st.scenes.forEach((s) => {
          (s.choices || []).forEach((ch) => {
            if (ch.next_scene_id === removed.scene_id) ch.next_scene_id = "";
          });
        });
        if (st.entry_scene_id === removed.scene_id) st.entry_scene_id = st.scenes[0].scene_id;
      }
      state.studioSelectedSceneIdx = Math.max(0, state.studioSelectedSceneIdx - 1);
      studioRenderStoryEditor();
    });

    $("studio-scene-id").addEventListener("change", (e) => {
      const st = state.studioStory;
      const sc = studioCurrentScene();
      if (!st || !sc) return;
      const nextId = e.target.value.trim() || sc.scene_id;
      const oldId = sc.scene_id;
      if (nextId !== oldId) {
        if (st.scenes.some((s) => s !== sc && s.scene_id === nextId)) {
          toast(`场景 ID "${nextId}" 已存在`, "err");
          e.target.value = oldId;
          return;
        }
        sc.scene_id = nextId;
        if (st.entry_scene_id === oldId) st.entry_scene_id = nextId;
        st.scenes.forEach((s) => {
          (s.choices || []).forEach((ch) => {
            if (ch.next_scene_id === oldId) ch.next_scene_id = nextId;
          });
        });
        $("studio-scene-cur-badge").textContent = nextId;
        studioSyncStoryEntrySelect();
        studioRenderSceneList();
        studioRenderChoicesEditor(sc);
      }
    });
    $("studio-scene-carrier").addEventListener("input", (e) => {
      const sc = studioCurrentScene();
      if (sc) sc.carrier_scene_id = e.target.value.trim();
    });
    $("studio-scene-title").addEventListener("input", (e) => {
      const sc = studioCurrentScene();
      if (!sc) return;
      sc.title = e.target.value;
      studioSyncStoryEntrySelect();
      studioRenderSceneList();
    });
    $("studio-scene-body").addEventListener("input", (e) => {
      const sc = studioCurrentScene();
      if (sc) sc.body = e.target.value;
    });
    $("studio-story-var-chips").querySelectorAll("[data-insert-var]").forEach((btn) => {
      btn.addEventListener("click", () => studioInsertVarIntoBody(btn.dataset.insertVar));
    });
    $("btn-studio-choice-add").addEventListener("click", () => {
      const sc = studioCurrentScene();
      if (!sc) return;
      sc.choices = Array.isArray(sc.choices) ? sc.choices : [];
      const n = sc.choices.length + 1;
      sc.choices.push({
        choice_id: `c_${sc.scene_id}_${n}`,
        label: `选项 ${n}`,
        desc: "",
        hint: "",
        next_scene_id: "",
        cond: { min_gold: 0, min_hope: 0, min_hp: 0, require_flag: "" },
        effects: [],
      });
      studioRenderSceneList();
      studioRenderChoicesEditor(sc);
    });

    // Tab 10 S3: Custom Operator Prototype Workshop
    $("btn-studio-char-refresh").addEventListener("click", () => loadStudioChars(false));
    $("studio-char-select").addEventListener("change", (e) => selectStudioChar(e.target.value));
    $("btn-studio-char-new").addEventListener("click", () => {
      state.studioChar = studioCreateStarterChar();
      studioRenderCharEditor();
      toast("已创建新干员原型草稿，编辑后点击「保存原型」", "ok");
    });
    $("btn-studio-char-save").addEventListener("click", saveStudioChar);
    $("btn-studio-char-delete").addEventListener("click", deleteStudioChar);
    $("btn-studio-char-export").addEventListener("click", exportStudioChar);
    $("studio-char-import-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importStudioCharFile(file);
      e.target.value = "";
    });
    $("btn-studio-char-illust-refresh").addEventListener("click", () => loadStudioIllustOptions(false));
    $("btn-studio-char-reset-stats").addEventListener("click", () => {
      if (!state.studioChar) return;
      STUDIO_CHAR_STAT_FIELDS.forEach((f) => {
        state.studioChar.stats[f.key] = f.def;
        const el = $(f.id);
        if (el) el.value = f.def;
      });
      toast("已恢复默认属性倍率", "ok");
    });
    [
      "studio-char-id",
      "studio-char-name",
      "studio-char-title",
      "studio-char-desc",
      "studio-char-base-id",
      "studio-char-illust",
      ...STUDIO_CHAR_STAT_FIELDS.map((f) => f.id),
    ].forEach((id) => {
      $(id).addEventListener("change", () => studioReadCharInputsToState());
    });

    $("btn-studio-char-base-search").addEventListener("click", searchStudioCharBaseOps);
    $("studio-char-base-search").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchStudioCharBaseOps();
    });
    let charBaseTimer = null;
    $("studio-char-base-search").addEventListener("input", () => {
      clearTimeout(charBaseTimer);
      charBaseTimer = setTimeout(searchStudioCharBaseOps, 260);
    });

    $("btn-studio-char-skill-search").addEventListener("click", searchStudioSkills);
    $("studio-char-skill-search").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchStudioSkills();
    });
    let charSkillTimer = null;
    $("studio-char-skill-search").addEventListener("input", () => {
      clearTimeout(charSkillTimer);
      charSkillTimer = setTimeout(searchStudioSkills, 260);
    });
    $("btn-studio-char-apply").addEventListener("click", applyStudioCharPrototype);

    // Tab 10 S4: Bundle Export / Import / Conflict Audit
    $("btn-studio-bundle-export").addEventListener("click", exportStudioBundle);
    $("studio-bundle-import-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        $("studio-bundle-textarea").value = String(reader.result || "");
        toast(`已读取文件 ${file.name}，可点击「校验与冲突审计」`, "ok");
      };
      reader.readAsText(file, "utf-8");
      e.target.value = "";
    });
    $("btn-studio-bundle-clear").addEventListener("click", () => {
      $("studio-bundle-textarea").value = "";
      const audit = $("studio-bundle-audit");
      if (audit) audit.classList.add("hidden");
    });
    $("btn-studio-bundle-validate").addEventListener("click", validateStudioBundle);
    $("btn-studio-bundle-import").addEventListener("click", importStudioBundle);

    // Tab 10 S5: Visual Level Editor & Simulator Bridge
    window.addEventListener("pointerup", () => {
      state.studioLevelPainting = false;
    });
    $("btn-studio-level-refresh").addEventListener("click", () => loadStudioLevels(false));
    $("studio-level-select").addEventListener("change", (e) => selectStudioLevel(e.target.value));
    $("btn-studio-level-new").addEventListener("click", () => {
      studioStopLevelSim();
      state.studioLevelSim.t = 0;
      state.studioLevel = studioCreateStarterLevel();
      state.studioSelectedRouteIdx = 0;
      studioRenderLevelEditor();
      toast("已创建新关卡草稿，编辑后点击「保存关卡」", "ok");
    });
    $("btn-studio-level-save").addEventListener("click", saveStudioLevel);
    $("btn-studio-level-delete").addEventListener("click", deleteStudioLevel);
    $("btn-studio-level-export").addEventListener("click", exportStudioLevel);
    $("studio-level-import-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importStudioLevelFile(file);
      e.target.value = "";
    });
    $("studio-level-import-official-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importOfficialLevelFile(file);
      e.target.value = "";
    });
    $("btn-studio-level-export-official").addEventListener("click", exportOfficialLevelData);

    [
      "studio-level-id",
      "studio-level-name",
      "studio-level-desc",
      "studio-level-difficulty",
      "studio-level-init-cost",
      "studio-level-max-cost",
      "studio-level-max-life",
      "studio-level-char-limit",
    ].forEach((id) => {
      $(id).addEventListener("change", () => studioReadLevelMetaToState());
    });
    $("btn-studio-level-resize").addEventListener("click", () => {
      studioResizeLevelGrid($("studio-level-rows").value, $("studio-level-cols").value);
    });

    $("btn-studio-level-mode-paint").addEventListener("click", () => {
      state.studioLevelMode = "paint";
      studioRenderLevelModeAndPalette();
    });
    $("btn-studio-level-mode-route").addEventListener("click", () => {
      state.studioLevelMode = "route";
      studioRenderLevelModeAndPalette();
    });
    document.querySelectorAll("#studio-level-tile-palette .studio-tile-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.studioActiveTile = btn.dataset.tileKey;
        state.studioLevelMode = "paint";
        studioRenderLevelModeAndPalette();
      });
    });

    $("btn-studio-level-play").addEventListener("click", studioToggleLevelSimPlay);
    $("btn-studio-level-reset").addEventListener("click", studioResetLevelSim);
    $("studio-level-sim-speed").addEventListener("change", (e) => {
      state.studioLevelSim.speed = Math.max(0.25, safeNum(e.target.value, 1));
    });
    $("studio-level-scrubber").addEventListener("input", (e) => {
      if (state.studioLevelSim.playing) studioStopLevelSim();
      state.studioLevelSim.t = Math.max(0, safeNum(e.target.value, 0));
      studioRenderLevelSimFrame();
    });

    $("btn-studio-route-add").addEventListener("click", () => {
      if (!state.studioLevel) state.studioLevel = studioCreateStarterLevel();
      state.studioLevel.routes.push({ motion: "WALK", start: null, end: null, checkpoints: [] });
      state.studioSelectedRouteIdx = state.studioLevel.routes.length - 1;
      studioRenderRouteSidebar();
      studioRenderLevelModeAndPalette();
      studioRenderLevelRouteSvg();
      studioRenderSpawnsTable();
      studioRenderLevelStats();
    });
    $("studio-route-motion").addEventListener("change", (e) => {
      const rt = studioCurrentRoute();
      if (!rt) return;
      rt.motion = e.target.value === "FLY" ? "FLY" : "WALK";
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioRenderSpawnsTable();
    });
    $("btn-studio-route-clear").addEventListener("click", () => {
      const rt = studioCurrentRoute();
      if (!rt) return;
      rt.start = null;
      rt.end = null;
      rt.checkpoints = [];
      studioRenderRouteSidebar();
      studioRenderLevelRouteSvg();
      studioUpdateSimMaxT();
    });
    $("btn-studio-route-del").addEventListener("click", () => {
      const lv = state.studioLevel;
      if (!lv || lv.routes.length <= 1) {
        toast("至少保留 1 条路线", "err");
        return;
      }
      lv.routes.splice(state.studioSelectedRouteIdx, 1);
      state.studioSelectedRouteIdx = Math.max(0, state.studioSelectedRouteIdx - 1);
      lv.spawns.forEach((sp) => {
        if (sp.route_index >= lv.routes.length) sp.route_index = lv.routes.length - 1;
      });
      studioRenderRouteSidebar();
      studioRenderLevelModeAndPalette();
      studioRenderLevelRouteSvg();
      studioRenderSpawnsTable();
    });

    $("btn-studio-enemy-search").addEventListener("click", searchStudioEnemies);
    $("studio-enemy-type").addEventListener("change", searchStudioEnemies);
    $("studio-enemy-search").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchStudioEnemies();
    });
    $("btn-studio-spawn-add").addEventListener("click", () => {
      if (!state.studioLevel) state.studioLevel = studioCreateStarterLevel();
      state.studioLevel.spawns.push({
        wave: 1,
        at: 2.0,
        enemy_id: "enemy_1007_slime",
        count: 3,
        interval: 2.0,
        route_index: Math.max(0, Math.min(state.studioLevel.routes.length - 1, state.studioSelectedRouteIdx)),
        hp_mult: 1.0,
        atk_mult: 1.0,
        def_mult: 1.0,
        ms_mult: 1.0,
      });
      studioRenderSpawnsTable();
    });
    $("btn-studio-spawn-sort").addEventListener("click", () => {
      if (!state.studioLevel) return;
      state.studioLevel.spawns.sort((a, b) => a.wave - b.wave || a.at - b.at);
      studioRenderSpawnsTable();
      toast("已按波次与出怪时间排序", "ok");
    });
    $("btn-studio-spawn-clear").addEventListener("click", () => {
      if (!state.studioLevel) return;
      state.studioLevel.spawns = [];
      studioRenderSpawnsTable();
    });

    document.querySelectorAll("[data-carrier-stage]").forEach((btn) => {
      btn.addEventListener("click", () => {
        $("studio-level-bind-stage").value = btn.dataset.carrierStage;
        toast(`已填入快捷载体关: ${btn.dataset.carrierStage}`, "ok");
      });
    });
    $("btn-studio-level-bind").addEventListener("click", bindStudioLevelToCarrier);
    $("btn-studio-level-stage-search").addEventListener("click", searchStudioLevelStages);
    $("studio-level-stage-query").addEventListener("keydown", (e) => {
      if (e.key === "Enter") searchStudioLevelStages();
    });

    $("btn-studio-sim-save").addEventListener("click", saveSimulatorBridgeConfig);
    $("btn-studio-sim-probe").addEventListener("click", probeSimulatorBridge);
    $("btn-studio-sim-open").addEventListener("click", openExternalSimulator);
    $("btn-studio-sim-export").addEventListener("click", exportArksimV2Json);
    $("btn-studio-sim-copy").addEventListener("click", copyArksimV2Json);
    $("btn-studio-sim-write-dir").addEventListener("click", writeLevelToSimulatorDir);
    $("studio-sim-import-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) importArksimV2File(file);
      e.target.value = "";
    });
  }

  initTabs();
  buildTrainerToggles();
  bindEvents();
  refreshAll();
})();
