/* ArknightsCS Web GM — Battle Trainer, Save I/O, Gacha, Sandbox, Slots, Illusts & Mod Sandbox (Layer 2) */
import {
  state,
  TRAINER_TOGGLES,
  $,
  esc,
  toast,
  api,
  qp,
  fmtTime,
  normalizeStars,
  clampStars,
  safeNum,
  fmtNum,
  hooks,
  bumpPlayerEpoch,
  isStalePlayerEpoch,
} from "./core.js";

// -------------------------------------------------------------------------
// Battle Trainer & Player Box / Save I/O
// -------------------------------------------------------------------------
export function buildTrainerToggles() {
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

export async function loadTrainer() {
  try {
    const data = await api("/api/admin/trainer/state");
    state.trainer = data;
    renderTrainer(data);
  } catch (e) {
    toast(`读取修改器状态失败: ${e.message}`, "err");
  }
}

export function renderTrainer(t) {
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

export async function updateTrainer(patch, okMsg) {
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

export function clearPlayerGameplayUi() {
  state.lastImportPreview = null;
  syncImportControlsForFormat(false);
  if ($("box-chars-list")) {
    $("box-chars-list").innerHTML = '<div class="empty-cell">输入关键词搜索仓库干员</div>';
  }
  const importPrevBox = $("import-preview-box");
  if (importPrevBox) {
    importPrevBox.innerHTML = "";
    importPrevBox.classList.add("hidden");
  }
  if ($("import-backup-select")) {
    $("import-backup-select").innerHTML = '<option value="">(暂无导入备份)</option>';
  }
  renderGachaStats({ pity_6: 0, total_pulls: 0, six_star_count: 0, five_star_count: 0 });
  if ($("gacha-results-grid")) {
    $("gacha-results-grid").innerHTML = '<div class="empty-cell" style="grid-column:1 / -1;">尚未进行抽卡</div>';
  }
  resetSandboxUi();
  if ($("sb-snap-list")) {
    $("sb-snap-list").innerHTML = '<div class="empty-cell">暂无生息演算快照</div>';
  }
  state.slots = [];
  if ($("slots-cnt-tag")) $("slots-cnt-tag").textContent = "0 个槽位";
  if ($("slots-list")) {
    $("slots-list").innerHTML = '<div class="empty-cell">加载存档槽位中...</div>';
  }
  state.replays = [];
  if ($("replay-cnt-tag")) $("replay-cnt-tag").textContent = "0 条录像";
  if ($("replay-tbody")) {
    $("replay-tbody").innerHTML = '<tr><td colspan="6" class="empty-cell">当前存档暂无战斗录像</td></tr>';
  }
}

export async function searchBoxChars() {
  const q = $("box-search-input").value.trim();
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/player/chars${qp({ player_id: reqPlayer, q, limit: 40 })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
        const mutEpoch = state.playerEpoch;
        const mutPlayer = state.playerId;
        try {
          await api("/api/admin/player/char", {
            method: "POST",
            body: { player_id: mutPlayer, char_id: btn.dataset.boxMax, max_all: true },
          });
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          toast(`已拉满 ${btn.dataset.boxMax}`, "ok");
          searchBoxChars();
        } catch (e) {
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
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
        const mutEpoch = state.playerEpoch;
        const mutPlayer = state.playerId;
        try {
          await api("/api/admin/player/char", {
            method: "POST",
            body: {
              player_id: mutPlayer,
              char_id: btn.dataset.boxEdit,
              evolvePhase: parseInt(ev, 10),
              level: parseInt(lv, 10),
              specializeLevel: parseInt(spec, 10),
            },
          });
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          toast(`已修改 ${btn.dataset.boxEdit}`, "ok");
          searchBoxChars();
        } catch (e) {
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          toast(e.message, "err");
        }
      });
    });
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(e.message, "err");
  }
}

export async function exportSave() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/player/export${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    const text = JSON.stringify(data, null, 2);
    $("save-json-textarea").value = text;
    syncImportControlsForFormat(true, "openbachelors_player_export_v1");
    const blob = new Blob([text], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `arknightscs_${reqPlayer || "save"}_${Math.floor(Date.now() / 1000)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast("存档已导出", "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`导出失败: ${e.message}`, "err");
  }
}

export function getImportSections() {
  const sections = {};
  document.querySelectorAll("[data-import-sec]").forEach((el) => {
    sections[el.dataset.importSec] = !!el.checked;
  });
  return sections;
}

export function isFullRestoreOnlyFormat(fmt) {
  return fmt === "openbachelors_player_export_v1" || fmt === "openbachelors_v1" || fmt === "raw_delta";
}

export function isFullRestoreOnlyPayload(parsed) {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  if (isFullRestoreOnlyFormat(parsed.format)) return true;
  if (
    !parsed.user &&
    !parsed.data &&
    parsed.modified &&
    typeof parsed.modified === "object" &&
    parsed.deleted &&
    typeof parsed.deleted === "object"
  ) {
    return true;
  }
  return false;
}

export function syncImportControlsForFormat(fullOnly, fmtName = "") {
  const modeSel = $("import-mode-select");
  const notice = $("import-full-only-notice");
  if (modeSel) {
    const mergeOpt = [...modeSel.options].find((o) => o.value === "merge");
    if (mergeOpt) mergeOpt.disabled = Boolean(fullOnly);
    if (fullOnly) modeSel.value = "strict";
  }
  document.querySelectorAll("[data-import-sec]").forEach((el) => {
    if (fullOnly) {
      el.checked = true;
      el.disabled = true;
    } else {
      el.disabled = false;
    }
  });
  if (notice) {
    if (fullOnly) {
      const label = fmtName ? ` (${fmtName})` : "";
      notice.textContent =
        `警告：当前存档格式${label}仅支持 strict 整档覆盖还原（会替换完整 delta / pending_delta / 扩展数据），已锁定为 strict 并禁用局部分区与 merge 模式。`;
      notice.classList.remove("hidden");
    } else {
      notice.textContent = "";
      notice.classList.add("hidden");
    }
  }
}

export function renderImportPreview(prev) {
  const box = $("import-preview-box");
  if (!box) return;
  const fullOnly = Boolean(prev && (prev.full_restore_only || isFullRestoreOnlyFormat(prev.format)));
  state.lastImportPreview = prev || null;
  syncImportControlsForFormat(fullOnly, prev && prev.format);
  box.classList.remove("hidden");
  const chanMap = { bilibili: "B服", official: "官服", private: "私服存档", unknown: "未标注" };
  const fullOnlyWarn = fullOnly
    ? `<div style="margin-top:6px;color:#fb7185;"><strong>整档覆盖限制</strong>: 该格式仅支持 <code>strict</code> 全量还原，不可使用 <code>merge</code> 或局部分区导入。</div>`
    : "";
  const warnHtml = (prev.warnings && prev.warnings.length)
    ? `<div style="margin-top:6px;color:#fbbf24;">告警 (${prev.warnings.length}): ${esc(prev.warnings.slice(0, 5).join(" | "))}</div>`
    : "";
  box.innerHTML =
    `<div><b>格式</b>: <code>${esc(prev.format)}</code> · <b>渠道</b>: ${esc(chanMap[prev.channel] || prev.channel)} · <b>推荐模式</b>: <code>${esc(prev.recommended_mode)}</code></div>` +
    `<div><b>博士</b>: ${esc(prev.nickname || "-")} (Lv.${esc(prev.level ?? "-")} · UID ${esc(prev.uid || "-")}) · <b>干员</b>: ${esc(prev.char_count)} · <b>皮肤</b>: ${esc(prev.skin_count)} · <b>编队</b>: ${esc(prev.squad_count)} · <b>关卡</b>: ${esc(prev.stage_count)} · <b>肉鸽</b>: ${prev.has_rlv2 ? "有" : "无"}</div>` +
    fullOnlyWarn +
    warnHtml;
}

export async function previewImportFromText(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    const fullOnlyLocal = isFullRestoreOnlyPayload(parsed);
    const mode = fullOnlyLocal ? "strict" : ($("import-mode-select") ? $("import-mode-select").value : "strict");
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

export async function loadImportBackups() {
  const sel = $("import-backup-select");
  if (!sel) return;
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const targetPid = ($("import-target-player") && $("import-target-player").value.trim()) || reqPlayer;
    const data = await api(`/api/admin/player/import/backups${qp({ player_id: targetPid })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    const list = data.backups || [];
    if (!list.length) {
      sel.innerHTML = `<option value="">(暂无导入备份)</option>`;
      return;
    }
    sel.innerHTML = list
      .map((b) => `<option value="${esc(b.id)}">${esc(b.id)} · ${esc(fmtTime(b.created_at))} · ${esc(b.reason)}</option>`)
      .join("");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    sel.innerHTML = `<option value="">(读取备份失败)</option>`;
  }
}

export async function restoreSelectedBackup() {
  const sel = $("import-backup-select");
  const bakId = sel ? sel.value : "";
  if (!bakId) {
    toast("请先选择要回滚的备份", "err");
    return;
  }
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  const targetPid = ($("import-target-player") && $("import-target-player").value.trim()) || reqPlayer;
  try {
    await api(`/api/admin/player/import/backups/${encodeURIComponent(bakId)}/restore${qp({ player_id: targetPid })}`, {
      method: "POST",
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`已回滚至备份 ${bakId}`, "ok");
    await hooks.refreshAll?.();
    await loadImportBackups();
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`回滚失败: ${e.message}`, "err");
  }
}

export async function importSaveFromText(rawText) {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const parsed = JSON.parse(rawText);
    const mode = $("import-mode-select") ? $("import-mode-select").value : "strict";
    const sections = getImportSections();
    const prev = await api("/api/admin/player/import/preview", {
      method: "POST",
      body: { data: parsed, mode: isFullRestoreOnlyPayload(parsed) ? "strict" : mode, sections },
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    const fullOnly = Boolean(prev.full_restore_only || isFullRestoreOnlyFormat(prev.format));
    if (fullOnly) {
      const hasUnchecked = Object.values(sections).some((v) => !v);
      renderImportPreview(prev);
      if (mode !== "strict" || hasUnchecked) {
        toast(
          `格式 ${prev.format} 仅支持 strict 整档覆盖还原，已自动切换为 strict；请确认后再次点击「确认导入」。`,
          "err"
        );
        return;
      }
    } else {
      syncImportControlsForFormat(false);
    }

    const effectiveMode = fullOnly ? "strict" : mode;
    const effectiveSections = fullOnly
      ? Object.fromEntries(Object.keys(sections).map((k) => [k, true]))
      : sections;
    const targetPid = ($("import-target-player") && $("import-target-player").value.trim()) || reqPlayer;
    const res = await api("/api/admin/player/import", {
      method: "POST",
      body: {
        player_id: reqPlayer,
        target_player_id: targetPid || undefined,
        mode: effectiveMode,
        sections: effectiveSections,
        create_backup: true,
        data: parsed,
      },
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    const warnSuffix = (res.warnings && res.warnings.length) ? `（告警 ${res.warnings.length} 条）` : "";
    toast(`导入成功 [${res.format}/${res.mode}] -> ${res.player_id}${warnSuffix}`, "ok");
    if (targetPid && targetPid !== state.playerId) {
      state.playerId = targetPid;
      bumpPlayerEpoch();
    }
    await hooks.refreshAll?.();
    await loadImportBackups();
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`导入失败: ${e.message}`, "err");
  }
}

// -------------------------------------------------------------------------
// Gacha Simulator & Sandbox V2 / V3
// -------------------------------------------------------------------------
export function parseIdList(raw) {
  return String(raw || "")
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}


export function renderGachaStats(stats) {
  if (!stats) return;
  $("gacha-stat-pity6").textContent = stats.pity_6 ?? 0;
  $("gacha-stat-total").textContent = stats.total_pulls ?? 0;
  $("gacha-stat-6star").textContent = stats.six_star_count ?? 0;
  $("gacha-stat-5star").textContent = stats.five_star_count ?? 0;
}

export function selectGachaPool(poolId) {
  const pool = poolId ? state.gachaPools.find((p) => (p.pool_id || p.id) === poolId) || null : null;
  const resolvedId = pool ? (pool.pool_id || pool.id) : "";
  state.selectedPoolId = resolvedId;
  if ($("gacha-selected-pool-tag")) {
    $("gacha-selected-pool-tag").textContent = pool ? (pool.name || resolvedId) : "未选卡池";
  }
  const detail = $("gacha-pool-detail");
  if (detail) {
    if (pool) {
      const rule = pool.rule_type || pool.ruleType || "--";
      const up6 = (pool.up_6 || pool.up6 || []).join(", ");
      const up5 = (pool.up_5 || pool.up5 || []).join(", ");
      detail.innerHTML =
        `<div><b>已选卡池:</b> ${esc(pool.name || resolvedId)} <code class="mono">${esc(resolvedId)}</code> · <span class="tag">${esc(rule)}</span></div>` +
        (up6 ? `<div class="small-meta">6★ UP: <span class="mono accent-gold">${esc(up6)}</span></div>` : "") +
        (up5 ? `<div class="small-meta">5★ UP: <span class="mono accent-amber">${esc(up5)}</span></div>` : "");
    } else {
      detail.textContent = "请先从左侧列表点击选择一个卡池。";
    }
  }
  const canPull = Boolean(pool && resolvedId);
  if ($("btn-gacha-pull-1")) $("btn-gacha-pull-1").disabled = !canPull;
  if ($("btn-gacha-pull-10")) $("btn-gacha-pull-10").disabled = !canPull;
  document.querySelectorAll("#gacha-pool-list .pool-row").forEach((el) => {
    el.classList.toggle("selected", Boolean(resolvedId) && el.dataset.poolId === resolvedId);
  });
}

export async function loadGachaPools() {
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
      selectGachaPool("");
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

    if (state.selectedPoolId) {
      selectGachaPool(state.selectedPoolId);
    } else if (!q && !ruleType && pools.length) {
      selectGachaPool(pools[0].pool_id || pools[0].id || "");
    } else {
      selectGachaPool("");
    }
  } catch (e) {
    state.gachaPools = [];
    selectGachaPool("");
    list.innerHTML = `<div class="empty-cell">加载卡池失败: ${esc(e.message)}</div>`;
  }
}

export async function doGachaPull(count) {
  const validPool = state.selectedPoolId && state.gachaPools.some((p) => (p.pool_id || p.id) === state.selectedPoolId);
  if (!validPool) {
    selectGachaPool("");
    toast("请先从当前卡池列表中选择一个有效卡池", "err");
    return;
  }
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const customUp6 = parseIdList($("gacha-custom-up6").value);
    const customUp5 = parseIdList($("gacha-custom-up5").value);
    const payload = {
      player_id: reqPlayer,
      pool_id: state.selectedPoolId,
      count,
      custom_up_6: customUp6.length ? customUp6 : null,
      custom_up_5: customUp5.length ? customUp5 : null,
      apply_to_box: $("gacha-apply-to-box").checked,
    };
    const res = await api("/api/admin/gacha/pull", { method: "POST", body: payload });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
          <div class="op-stars">${"★".repeat(clampStars(stars))}</div>
          <div class="gacha-name">${esc(name)}</div>
          <div class="item-sub mono">${esc(cid)}${prof ? ` · ${esc(prof)}` : ""}</div>
        </div>`;
      })
      .join("");

    const sixCnt = results.filter((r) => normalizeStars(r) >= 6).length;
    toast(`完成 ${count} 抽${sixCnt ? ` — 恭喜获得 ${sixCnt} 名 6★！` : ""}`, "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`抽卡失败: ${e.message}`, "err");
  }
}

export async function resetGachaPity() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const res = await api("/api/admin/gacha/reset-pity", {
      method: "POST",
      body: { player_id: reqPlayer },
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    if (res.stats) {
      renderGachaStats(res.stats);
    } else {
      $("gacha-stat-pity6").textContent = "0";
    }
    toast("已重置保底水位", "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`重置保底失败: ${e.message}`, "err");
  }
}

export function resetSandboxUi() {
  if ($("sandbox-status-tag")) {
    $("sandbox-status-tag").textContent = "--";
    $("sandbox-status-tag").className = "tag mono";
  }
  if ($("sb-day")) $("sb-day").textContent = "0 / 0";
  if ($("sb-ap")) $("sb-ap").textContent = "0 / 0";
  if ($("sb-baselv")) $("sb-baselv").textContent = "0";
  if ($("sb-mode")) $("sb-mode").textContent = "--";
  if ($("sb-counts")) $("sb-counts").textContent = "0 / 0 / 0";
  if ($("sb-v3-summary")) $("sb-v3-summary").textContent = "V3 摘要: --";
  ["sb-in-day", "sb-in-ap", "sb-in-max-ap", "sb-in-base-lv", "sb-in-explore-mode"].forEach((id) => {
    const el = $(id);
    if (el) el.value = "";
  });
}

export function renderSandboxState(raw) {
  resetSandboxUi();
  if (!raw || typeof raw !== "object") return;
  const root = raw.state && typeof raw.state === "object" ? raw.state : raw;
  const v2 = root.v2 && typeof root.v2 === "object" ? root.v2 : root;
  const v3 = root.v3 && typeof root.v3 === "object" ? root.v3 : (root.v3_summary ?? null);

  const day = v2.day ?? 0;
  const maxDay = v2.maxDay ?? v2.max_day ?? 0;
  const ap = v2.ap ?? 0;
  const maxAp = v2.maxAp ?? v2.max_ap ?? 0;
  const baseLv = v2.baseLv ?? v2.base_lv ?? 0;
  const hasExplore = v2.exploreMode !== undefined || v2.explore_mode !== undefined;
  const exploreBool = Boolean(v2.exploreMode ?? v2.explore_mode);
  const active =
    root.active !== false &&
    (day > 0 || maxDay > 0 || baseLv > 0 || (v2.zone_count ?? 0) > 0 || (v2.material_count ?? 0) > 0);

  $("sandbox-status-tag").textContent = active ? (root.version || "SANDBOX_V2") : "INACTIVE";
  $("sandbox-status-tag").className = active ? "tag tag-emerald mono" : "tag mono";
  $("sb-day").textContent = `${day} / ${maxDay}`;
  $("sb-ap").textContent = `${ap} / ${maxAp}`;
  $("sb-baselv").textContent = String(baseLv);
  $("sb-mode").textContent = hasExplore ? (exploreBool ? "开启 (true)" : "关闭 (false)") : "--";
  $("sb-counts").textContent = `${v2.material_count ?? 0} / ${v2.craft_count ?? 0} / ${v2.boss_kill_count ?? 0}`;

  const summaryParts = [];
  if (v2.zone_count != null) {
    summaryParts.push(`V2 区域: ${v2.unlocked_zone_count ?? 0}/${v2.zone_count}`);
  }
  if (v3 && typeof v3 === "object") {
    summaryParts.push(
      `V3 摘要: 基地 Lv.${v3.baseLv ?? v3.base_lv ?? 0} · 模式 ${v3.mode || "--"} · 货币/陷阱 ${v3.material_count ?? 0}/${v3.craft_count ?? 0}`
    );
  } else if (typeof v3 === "string" && v3) {
    summaryParts.push(`V3 摘要: ${v3}`);
  } else {
    summaryParts.push("V3 摘要: --");
  }
  $("sb-v3-summary").textContent = summaryParts.join(" | ");

  $("sb-in-day").value = v2.day != null ? String(v2.day) : "";
  $("sb-in-ap").value = v2.ap != null ? String(v2.ap) : "";
  $("sb-in-max-ap").value = (v2.maxAp ?? v2.max_ap) != null ? String(v2.maxAp ?? v2.max_ap) : "";
  $("sb-in-base-lv").value = (v2.baseLv ?? v2.base_lv) != null ? String(v2.baseLv ?? v2.base_lv) : "";
  $("sb-in-explore-mode").value = hasExplore ? String(exploreBool) : "";
}

export async function loadSandboxState() {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/sandbox/state${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    renderSandboxState(data);
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    resetSandboxUi();
    $("sandbox-status-tag").textContent = "ERR";
    $("sb-v3-summary").textContent = `加载生息演算失败: ${e.message}`;
  }
}

export async function mutateSandbox(overrideBody) {
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    let body = overrideBody;
    if (!body) {
      body = { player_id: reqPlayer };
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
      const modeVal = $("sb-in-explore-mode").value.trim().toLowerCase();
      if (modeVal === "true") {
        body.explore_mode = true;
      } else if (modeVal === "false") {
        body.explore_mode = false;
      }
    } else {
      body = { ...body, player_id: reqPlayer };
    }
    const res = await api("/api/admin/sandbox/mutate", { method: "POST", body });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    renderSandboxState(res.state || res);
    toast("生息演算状态已更新", "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`修改生息演算失败: ${e.message}`, "err");
  }
}

export async function loadSandboxSnapshots() {
  const list = $("sb-snap-list");
  if (!list) return;
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/sandbox/snapshots${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
        const mutEpoch = state.playerEpoch;
        const mutPlayer = state.playerId;
        try {
          const res = await api(
            `/api/admin/sandbox/snapshots/${encodeURIComponent(btn.dataset.sbRestore)}/restore`,
            { method: "POST", body: { player_id: mutPlayer } }
          );
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          renderSandboxState(res.state || res);
          toast("已恢复生息演算快照", "ok");
        } catch (e) {
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          toast(`恢复快照失败: ${e.message}`, "err");
        }
      });
    });

    list.querySelectorAll("[data-sb-delete]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mutEpoch = state.playerEpoch;
        const mutPlayer = state.playerId;
        try {
          await api(
            `/api/admin/sandbox/snapshots/${encodeURIComponent(btn.dataset.sbDelete)}${qp({ player_id: mutPlayer })}`,
            { method: "DELETE" }
          );
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          toast("已删除生息演算快照", "ok");
          loadSandboxSnapshots();
        } catch (e) {
          if (isStalePlayerEpoch(mutEpoch, mutPlayer)) return;
          toast(`删除快照失败: ${e.message}`, "err");
        }
      });
    });
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    list.innerHTML = `<div class="empty-cell">加载快照失败: ${esc(e.message)}</div>`;
  }
}

export async function createSandboxSnapshot() {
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
export async function loadSlots() {
  const list = $("slots-list");
  const cnt = $("slots-cnt-tag");
  if (!list) return;
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/slots${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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
          await hooks.refreshAll?.();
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

export async function saveSlot() {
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

export async function createPresetSlot(preset) {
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

export function fmtBytes(bytes) {
  if (!bytes && bytes !== 0) return "--";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export async function loadIllustsState() {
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

export async function updateIllustConfig(patch, msg) {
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

export async function uploadIllustPng() {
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
export const DEFAULT_OPMOD_PARAMS = {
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

export function stripScheme(raw) {
  const s = String(raw == null ? "" : raw).trim();
  const idx = s.indexOf("://");
  return idx >= 0 ? s.slice(idx + 3) : s;
}


export function fmtOpStars(op) {
  if (!op) return "";
  const stars = clampStars(normalizeStars(op));
  return `${stars}★`;
}

export function extractBaseStats(op) {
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

export function extractSkills(op) {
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

export function readModFormValues() {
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

export function writeModFormValues(mod) {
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

export function computeModdedStats(base, mod) {
  const aspd = Math.max(10, 100 + safeNum(mod.atk_speed_add, 0));
  const effectiveAttackInterval = Number(((base.baseAttackTime * 100) / aspd).toFixed(3));
  const resRaw = base.magicResistance + safeNum(mod.res_add, 0);
  return {
    maxHp: Math.max(1, Math.round(base.maxHp * Math.max(0.05, safeNum(mod.hp_mult, 1)))),
    atk: Math.max(0, Math.round(base.atk * Math.max(0, safeNum(mod.atk_mult, 1)))),
    def: Math.max(0, Math.round(base.def * Math.max(0, safeNum(mod.def_mult, 1)))),
    magicResistance: Number(Math.max(0, Math.min(100, resRaw)).toFixed(2)),
    cost: Math.max(0, Math.round(base.cost + safeNum(mod.cost_delta, 0))),
    blockCnt: Math.max(0, Math.round(base.blockCnt + safeNum(mod.block_add, 0))),
    effectiveAttackInterval,
    respawnTime: Math.max(1, Math.round(base.respawnTime * Math.max(0.05, safeNum(mod.respawn_mult, 1)))),
  };
}

export function renderModPreview() {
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

export function selectModOperator(op) {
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

export function renderModOperatorList() {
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

export function normalizeModMap(raw) {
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

export function fmtModBadges(mod) {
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

export async function searchModOperators(silent = false) {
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

export async function loadActiveMods(silent = false) {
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

    const loaderOn = Boolean(
      data.mod_loader_enabled ?? data.loader_enabled ?? data.ab_loader_enabled ?? data.enabled ?? false
    );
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

export async function saveOperatorMod(preset = null) {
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

export async function deleteOperatorMod(cid) {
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

export async function resetAllMods() {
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

export function exportModsJson() {
  const out = { mods: state.activeMods || {} };
  $("opmod-json-textarea").value = JSON.stringify(out, null, 2);
  toast("已导出当前魔改 JSON 到文本框", "ok");
}

export async function importModsJson() {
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

export async function toggleModLoader(enabled) {
  const prev = Boolean(state.modLoaderEnabled);
  try {
    const res = await api("/api/admin/mods/toggle-loader", {
      method: "POST",
      body: { enabled: Boolean(enabled) },
    });
    const actual = Boolean(res.mod_loader_enabled ?? res.loader_enabled ?? res.enabled ?? enabled);
    state.modLoaderEnabled = actual;
    $("opmod-loader-enabled").checked = actual;
    const loaderTag = $("opmod-loader-tag");
    if (loaderTag) {
      loaderTag.textContent = actual ? "AB 加载器: ON" : "AB 加载器: OFF";
      loaderTag.className = actual ? "tag tag-emerald" : "tag";
    }
    toast(`AB .dat Mod 加载器已${actual ? "开启" : "关闭"}`, "ok");
    await loadActiveMods(true);
  } catch (e) {
    $("opmod-loader-enabled").checked = prev;
    toast(`切换加载器失败: ${e.message}`, "err");
  }
}

export async function loadReplays(silent = false) {
  const tbody = $("replay-tbody");
  if (!tbody) return;
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/replays${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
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

export async function exportReplay(stageId) {
  if (!stageId) return;
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  try {
    const data = await api(`/api/admin/replays/${encodeURIComponent(stageId)}${qp({ player_id: reqPlayer })}`);
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    $("replay-stage-input").value = stageId;
    const decoded = data && (data.decoded ?? data.replay ?? data.battle_replay ?? data.battleReplay ?? data);
    $("replay-json-textarea").value = typeof decoded === "string"
      ? decoded
      : JSON.stringify(decoded, null, 2);
    toast(`已导出录像: ${stageId}`, "ok");
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`导出录像失败: ${e.message}`, "err");
  }
}

export async function importReplay() {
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
  const reqEpoch = state.playerEpoch;
  const reqPlayer = state.playerId;
  const body = { player_id: reqPlayer };
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (_) {
    parsed = null;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
    if (typeof parsed.encoded === "string" && parsed.encoded.trim()) {
      body.encoded = parsed.encoded.trim();
    } else if (typeof parsed.battleReplay === "string" && parsed.battleReplay.trim()) {
      body.encoded = parsed.battleReplay.trim();
    } else if (typeof parsed.battle_replay === "string" && parsed.battle_replay.trim()) {
      body.encoded = parsed.battle_replay.trim();
    } else if (parsed.decoded && typeof parsed.decoded === "object" && !Array.isArray(parsed.decoded)) {
      body.decoded = parsed.decoded;
    } else if (parsed.replay && typeof parsed.replay === "object" && !Array.isArray(parsed.replay)) {
      body.decoded = parsed.replay;
    } else {
      body.decoded = parsed;
    }
  } else if (typeof parsed === "string" && parsed.trim()) {
    body.encoded = parsed.trim();
  } else {
    body.encoded = raw;
  }

  try {
    await api(`/api/admin/replays/${encodeURIComponent(stageId)}`, {
      method: "POST",
      body,
    });
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`已导入代理录像: ${stageId}`, "ok");
    await loadReplays(true);
  } catch (e) {
    if (isStalePlayerEpoch(reqEpoch, reqPlayer)) return;
    toast(`导入录像失败: ${e.message}`, "err");
  }
}

export async function deleteReplay(stageId) {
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

export async function loadTopologyStatus(silent = false) {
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

export async function loadLanInfo(silent = false) {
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

export function loadModSandboxAll() {
  Promise.allSettled([
    loadActiveMods(true),
    searchModOperators(true),
    loadReplays(true),
    loadTopologyStatus(true),
    loadLanInfo(true),
  ]);
}
