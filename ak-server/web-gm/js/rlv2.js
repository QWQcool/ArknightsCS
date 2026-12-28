/* ArknightsCS Web GM — Status, Config & Roguelike State/Builder (Layer 1) */
import {
  state,
  SPECIAL_OP_GROUP_TITLES,
  $,
  esc,
  toast,
  api,
  qp,
  fmtTime,
  clampStars,
  bumpPlayerEpoch,
  isStalePlayerEpoch,
} from "./core.js";

// -------------------------------------------------------------------------
// Status, Config & Player Picker
// -------------------------------------------------------------------------
export async function loadStatus() {
  const data = await api("/api/admin/status");
  state.status = data;

  $("pill-game-port").textContent = `GAME :${data.game_port}`;
  $("pill-admin-port").textContent = `ADMIN :${data.admin_port}`;
  $("pill-trainer-cnt").textContent = `修改器 ${data.trainer_enabled_count} 项`;
  $("ov-trainer-cnt").textContent = `${data.trainer_enabled_count} 项开启`;

  const sel = $("player-select");
  const players = data.players && data.players.length ? data.players : [data.default_player || "default"];
  const prevPlayerId = state.playerId;
  if (!state.playerId || !players.includes(state.playerId)) {
    state.playerId = data.default_player || players[0];
    if (prevPlayerId && prevPlayerId !== state.playerId) {
      bumpPlayerEpoch();
    }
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

export function normalizeSeasonItems(raw) {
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

export function syncSeasonDropdowns() {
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

export async function loadSeasons() {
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

export async function quickUnlockStages() {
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

export async function quickMaxCurrencies() {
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

export function updateAutoSlBadge(enabled) {
  const badge = $("sl-auto-status");
  badge.textContent = `自动 SL: ${enabled ? "开" : "关"}`;
  badge.className = enabled ? "tag tag-emerald" : "tag";
}

export async function saveConfig() {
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
const RLV2_PROP_INPUT_IDS = [
  "prop-gold",
  "prop-hope",
  "prop-hp-cur",
  "prop-hp-max",
  "prop-shield",
  "prop-capacity",
  "prop-level",
  "prop-exp",
  "prop-grade",
  "mod-dice",
  "mod-sanity",
  "mod-anti-inter",
  "mod-chaos",
  "mod-fragment",
  "mod-inspiration",
  "mod-copper",
  "mod-ap",
];

export function clearRlv2Ui() {
  state.rlv2 = null;
  if ($("rlv2-inactive-banner")) $("rlv2-inactive-banner").classList.remove("hidden");
  if ($("ov-run-theme")) $("ov-run-theme").textContent = "加载中...";
  if ($("ov-run-meta")) $("ov-run-meta").textContent = `玩家 ${state.playerId || "--"} 切换中...`;
  if ($("ov-gold")) $("ov-gold").textContent = "0";
  if ($("ov-hope")) $("ov-hope").textContent = "0";
  if ($("ov-hp-meta")) $("ov-hp-meta").textContent = "生命 0/0 · 护盾 0";
  if ($("ov-relics")) $("ov-relics").textContent = "0";
  if ($("ov-chars")) $("ov-chars").textContent = "0";
  if ($("ov-zone-meta")) $("ov-zone-meta").textContent = "层数 Z0 · 编制 0 · 等级 Lv.1";
  if ($("build-theme-badge")) $("build-theme-badge").textContent = "--";
  RLV2_PROP_INPUT_IDS.forEach((id) => {
    const el = $(id);
    if (el) el.value = "";
  });
  if ($("mod-summary-raw")) $("mod-summary-raw").textContent = "当前模块摘要: --";
  if ($("rlv2-squad-tbody")) {
    $("rlv2-squad-tbody").innerHTML = '<tr><td colspan="6" class="empty-cell">当前肉鸽小队为空</td></tr>';
  }
  if ($("owned-relics-cnt")) $("owned-relics-cnt").textContent = "0 件";
  if ($("owned-relics-list")) {
    $("owned-relics-list").innerHTML = '<div class="empty-cell">当前对局尚未持有藏品</div>';
  }
  if ($("snap-list")) {
    $("snap-list").innerHTML = '<div class="empty-cell">加载快照中...</div>';
  }
}

export async function loadRlv2State() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  const data = await api(`/api/admin/rlv2/state${qp({ player_id: reqPlayer })}`);
  if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
  renderRlv2State(data);
}

export function renderRlv2State(r) {
  state.rlv2 = r || null;
  const active = Boolean(r && r.active);
  $("rlv2-inactive-banner").classList.toggle("hidden", active);

  $("ov-run-theme").textContent = active ? `${r.theme_name} (${r.theme})` : "未开局";
  $("ov-run-meta").textContent = active
    ? `模式 ${r.mode} · 难度 N${r.modeGrade} · 状态 ${r.state}`
    : `玩家 ${(r && r.player_id) || state.playerId || "--"} 当前无进行中肉鸽`;
  $("ov-gold").textContent = (r && r.gold) || 0;
  $("ov-hope").textContent = (r && r.hope) || 0;
  $("ov-hp-meta").textContent = `生命 ${(r && r.hp_current) || 0}/${(r && r.hp_max) || 0} · 护盾 ${(r && r.shield) || 0}`;
  $("ov-relics").textContent = ((r && r.relics) || []).length;
  $("ov-chars").textContent = ((r && r.troop_chars) || []).length;
  $("ov-zone-meta").textContent = `层数 Z${(r && r.zone) || 0} · 编制 ${(r && r.capacity) || 0} · 等级 Lv.${(r && r.level) || 1}`;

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
    RLV2_PROP_INPUT_IDS.forEach((id) => {
      const el = $(id);
      if (el) el.value = "";
    });
    $("mod-summary-raw").textContent = "当前模块摘要: --";
  }

  renderSquadTable((r && r.troop_chars) || []);
  renderOwnedRelics((r && r.relics) || []);
  const activeTheme = (r && r.theme) || state.relicTheme || "rogue_5";
  if (activeTheme !== state.endingsTheme) {
    const buildPanel = $("tab-rlv2-build");
    if (buildPanel && buildPanel.classList.contains("active")) {
      loadRlv2Endings(activeTheme);
    }
  }
}

export function renderSquadTable(chars) {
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
      const reqEpoch = state.playerEpoch;
      const reqPlayer = state.playerId;
      try {
        const res = await api("/api/admin/rlv2/troop", {
          method: "POST",
          body: { player_id: reqPlayer, action: "remove_char", inst_id: btn.dataset.removeInst },
        });
        if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
        renderRlv2State(res.state);
        toast(`已移出干员 #${btn.dataset.removeInst}`, "ok");
      } catch (e) {
        if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
        toast(e.message, "err");
      }
    });
  });
}

export async function applyProperties(overrideBody) {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const body = overrideBody
      ? { ...overrideBody }
      : {
          player_id: reqPlayer,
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
    body.player_id = reqPlayer;
    const updated = await api("/api/admin/rlv2/property", { method: "POST", body });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    renderRlv2State(updated);
    toast("肉鸽属性已更新", "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`修改失败: ${e.message}`, "err");
  }
}

export async function applyModuleProperties() {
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

export async function maxAllSquad() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const res = await api("/api/admin/rlv2/troop", {
      method: "POST",
      body: { player_id: reqPlayer, action: "max_all" },
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    renderRlv2State(res.state);
    toast(`已升级 ${res.upgraded} 名干员至精二满级专三满模组`, "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(e.message, "err");
  }
}

export async function grantTickets() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const res = await api("/api/admin/rlv2/tickets", {
      method: "POST",
      body: {
        player_id: reqPlayer,
        action: "grant",
        profession: $("ticket-prof").value,
        count: parseInt($("ticket-count").value, 10) || 1,
        sp: $("ticket-sp").checked,
        free: $("ticket-free").checked,
        push_pending: $("ticket-pending").checked,
      },
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    renderRlv2State(res.state);
    toast(`已发放 ${res.granted_ticket_ids.length} 张招募券 (${res.ticket_item_id})`, "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(e.message, "err");
  }
}

export async function freeShopRefresh() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const res = await api("/api/admin/rlv2/tickets", {
      method: "POST",
      body: { player_id: reqPlayer, action: "free_shop_refresh", discount: 0.0 },
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    renderRlv2State(res.state);
    toast(`商店已刷新（${res.goods_count} 件商品，0 锭特惠）`, "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(e.message, "err");
  }
}

export async function loadRlv2Endings(themeOverride) {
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
        const triggers = ed.recommended_relics || ed.trigger_relics || ed.relic_ids || ed.relics || [];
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
        const reqEpoch = state.playerEpoch;
        const reqPlayer = state.playerId;
        try {
          const grantTriggers = Boolean($("ending-grant-triggers") && $("ending-grant-triggers").checked);
          const res = await api("/api/admin/rlv2/ending", {
            method: "POST",
            body: {
              player_id: reqPlayer,
              ending_id: btn.dataset.lockEnding,
              grant_trigger_relics: grantTriggers,
            },
          });
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
          if (res.state) {
            renderRlv2State(res.state);
          } else {
            await loadRlv2State();
          }
          toast(`已锁定结局: ${btn.dataset.lockEnding}`, "ok");
        } catch (e) {
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
export async function loadPresets() {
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
        const reqEpoch = state.playerEpoch;
        const reqPlayer = state.playerId;
        try {
          const res = await api("/api/admin/rlv2/relics", {
            method: "POST",
            body: { player_id: reqPlayer, action: "apply_preset", preset_id: btn.dataset.applyPreset },
          });
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
          renderRlv2State(res.state);
          toast(`套装已装备，新增 ${res.added.length} 件藏品`, "ok");
        } catch (e) {
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
          toast(e.message, "err");
        }
      });
    });
  } catch (e) {
    toast(`加载套装失败: ${e.message}`, "err");
  }
  loadCustomPresets();
}

export async function loadCustomPresets() {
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
        const reqEpoch = state.playerEpoch;
        const reqPlayer = state.playerId;
        try {
          const res = await api(
            `/api/admin/rlv2/custom-presets/${encodeURIComponent(btn.dataset.applyCustomPreset)}/apply`,
            { method: "POST", body: { player_id: reqPlayer } }
          );
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
          if (res.state) {
            renderRlv2State(res.state);
          } else {
            await loadRlv2State();
          }
          const addedLen = Array.isArray(res.added) ? res.added.length : null;
          toast(addedLen !== null ? `已应用自定义预设，新增 ${addedLen} 件藏品` : "已应用自定义预设", "ok");
        } catch (e) {
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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

export async function saveCurrentAsCustomPreset() {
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

export async function searchCatalog() {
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
      .map((it) => {
        const itemType = String(it.type || "").toUpperCase();
        const isRelic = itemType === "RELIC" || (!itemType && kind === "relic");
        const isRecruitTicket =
          itemType === "RECRUIT_TICKET" || (!itemType && (kind === "ticket" || kind === "tickets"));
        let actionBtn;
        if (isRelic) {
          actionBtn = `<button class="btn btn-cyan btn-sm" data-add-item="${esc(it.id)}" data-add-kind="relic">+ 添加</button>`;
        } else if (isRecruitTicket) {
          actionBtn = `<button class="btn btn-amber btn-sm" data-add-item="${esc(it.id)}" data-add-kind="ticket">+ 发放招募券</button>`;
        } else {
          actionBtn = `<button class="btn btn-ghost btn-sm" disabled title="类型 ${esc(itemType || kind)} 暂不支持直接注入">暂不支持</button>`;
        }
        return `
      <div class="item-row">
        <div class="item-row-main">
          <div class="item-title">
            <span>${esc(it.name || it.id)}</span>
            <span class="tag">${esc(it.type)}</span>
            <span class="muted mono" style="font-size:11px">${esc(it.id)}</span>
          </div>
          <div class="item-sub">${esc(it.usage || it.desc || "")}</div>
        </div>
        ${actionBtn}
      </div>`;
      })
      .join("");

    list.querySelectorAll("[data-add-item]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const reqEpoch = state.playerEpoch;
        const reqPlayer = state.playerId;
        const itemId = btn.dataset.addItem;
        const addKind = btn.dataset.addKind;
        try {
          if (addKind === "ticket") {
            const res = await api("/api/admin/rlv2/tickets", {
              method: "POST",
              body: {
                player_id: reqPlayer,
                action: "grant",
                ticket_id: itemId,
                count: 1,
                free: true,
                push_pending: true,
              },
            });
            if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
            renderRlv2State(res.state);
            toast(`已发放招募券 ${res.ticket_item_id || itemId}`, "ok");
          } else {
            const res = await api("/api/admin/rlv2/relics", {
              method: "POST",
              body: { player_id: reqPlayer, action: "add", relic_id: itemId, count: 1 },
            });
            if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
            renderRlv2State(res.state);
            toast(`已添加藏品 ${itemId}`, "ok");
          }
        } catch (e) {
          if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
          toast(e.message, "err");
        }
      });
    });
  } catch (e) {
    toast(`搜索失败: ${e.message}`, "err");
  }
}

export function renderOwnedRelics(relics) {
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
        <button class="btn btn-ghost btn-sm" data-layer-relic="${esc(r.index || r.id)}" data-cur-layer="${r.layer}">设层数</button>
        <button class="btn btn-rose btn-sm" data-del-relic="${esc(r.index)}">移除</button>
      </div>
    </div>`
    )
    .join("");

  list.querySelectorAll("[data-del-relic]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const reqEpoch = state.playerEpoch;
      const reqPlayer = state.playerId;
      try {
        const res = await api("/api/admin/rlv2/relics", {
          method: "POST",
          body: { player_id: reqPlayer, action: "remove", relic_id: btn.dataset.delRelic },
        });
        if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
        renderRlv2State(res.state);
        toast(`已移除藏品 ${btn.dataset.delRelic}`, "ok");
      } catch (e) {
        if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
      const reqEpoch = state.playerEpoch;
      const reqPlayer = state.playerId;
      try {
        const res = await api("/api/admin/rlv2/relics", {
          method: "POST",
          body: { player_id: reqPlayer, action: "set_layer", relic_id: btn.dataset.layerRelic, layer },
        });
        if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
        renderRlv2State(res.state);
        toast(`已设置藏品层数为 ${layer}`, "ok");
      } catch (e) {
        if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
        toast(e.message, "err");
      }
    });
  });
}

// -------------------------------------------------------------------------
// SL Snapshots
// -------------------------------------------------------------------------
export async function loadSnapshots() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/rlv2/snapshots${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
        const restoreEpoch = state.playerEpoch;
        const restorePlayer = state.playerId;
        try {
          const res = await api(
            `/api/admin/rlv2/snapshots/${encodeURIComponent(btn.dataset.restoreSnap)}/restore`,
            { method: "POST", body: { player_id: restorePlayer } }
          );
          if (isStalePlayerEpoch(restoreEpoch, restorePlayer)) return;
          renderRlv2State(res.state);
          toast(`已恢复快照: ${res.restored.name}`, "ok");
        } catch (e) {
          if (isStalePlayerEpoch(restoreEpoch, restorePlayer)) return;
          toast(`恢复失败: ${e.message}`, "err");
        }
      });
    });

    list.querySelectorAll("[data-delete-snap]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const delEpoch = state.playerEpoch;
        const delPlayer = state.playerId;
        try {
          await api(
            `/api/admin/rlv2/snapshots/${encodeURIComponent(btn.dataset.deleteSnap)}${qp({ player_id: delPlayer })}`,
            { method: "DELETE" }
          );
          if (isStalePlayerEpoch(delEpoch, delPlayer)) return;
          toast("快照已删除", "ok");
          loadSnapshots();
        } catch (e) {
          if (isStalePlayerEpoch(delEpoch, delPlayer)) return;
          toast(`删除失败: ${e.message}`, "err");
        }
      });
    });
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`加载快照失败: ${e.message}`, "err");
  }
}

export async function createSnapshot(customName) {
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
export async function loadSpecialOps() {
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
                    <span class="op-stars">${"★".repeat(clampStars(op.stars))}</span>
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
