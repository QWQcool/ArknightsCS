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
  // Event Binding & Bootstrap
  // -------------------------------------------------------------------------
  async function refreshAll() {
    try {
      await loadStatus();
      await Promise.all([loadRlv2State(), loadTrainer(), loadSeasons()]);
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
  }

  initTabs();
  buildTrainerToggles();
  bindEvents();
  refreshAll();
})();
