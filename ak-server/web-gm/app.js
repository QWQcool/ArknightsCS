/* ArknightsCS Web GM SPA — ES Module Bootstrap Entrypoint (Layer 4) */
import {
  state,
  $,
  toast,
  safeNum,
  hooks,
  bumpPlayerEpoch,
  isStalePlayerEpoch,
} from "./js/core.js";
import {
  loadStatus,
  syncSeasonDropdowns,
  loadSeasons,
  quickUnlockStages,
  quickMaxCurrencies,
  saveConfig,
  clearRlv2Ui,
  loadRlv2State,
  applyProperties,
  applyModuleProperties,
  maxAllSquad,
  grantTickets,
  freeShopRefresh,
  loadRlv2Endings,
  loadPresets,
  saveCurrentAsCustomPreset,
  searchCatalog,
  loadSnapshots,
  createSnapshot,
  loadSpecialOps,
} from "./js/rlv2.js";
import {
  buildTrainerToggles,
  loadTrainer,
  updateTrainer,
  clearPlayerGameplayUi,
  searchBoxChars,
  exportSave,
  syncImportControlsForFormat,
  previewImportFromText,
  loadImportBackups,
  restoreSelectedBackup,
  importSaveFromText,
  loadGachaPools,
  doGachaPull,
  resetGachaPity,
  loadSandboxState,
  mutateSandbox,
  loadSandboxSnapshots,
  createSandboxSnapshot,
  loadSlots,
  saveSlot,
  createPresetSlot,
  fmtBytes,
  loadIllustsState,
  updateIllustConfig,
  uploadIllustPng,
  renderModPreview,
  searchModOperators,
  loadActiveMods,
  saveOperatorMod,
  deleteOperatorMod,
  resetAllMods,
  exportModsJson,
  importModsJson,
  toggleModLoader,
  loadReplays,
  importReplay,
  loadTopologyStatus,
  loadLanInfo,
  loadModSandboxAll,
} from "./js/trainer_gameplay.js";
import {
  studioCreateStarterPack,
  studioCurrentZone,
  studioReadPackInputsToState,
  studioRenderLegend,
  studioRenderSvg,
  studioOnSvgPointerMove,
  studioOnSvgPointerUp,
  studioRenderEditor,
  studioAddNode,
  studioDeleteSelectedNode,
  studioAutoLayout,
  loadStudioPacks,
  selectStudioPack,
  saveStudioPack,
  deleteStudioPack,
  exportStudioPack,
  importStudioPackFile,
  applyStudioPackToRun,
  searchStudioStages,
  loadStudioRules,
  saveStudioRules,
  loadStudioTechTree,
  updateStudioTechTree,
  loadReports,
  clearReports,
  loadStudioSummary,
} from "./js/studio_core.js";
import {
  STUDIO_CHAR_STAT_FIELDS,
  studioNextChoiceId,
  studioCreateStarterStory,
  studioCurrentScene,
  studioReadStoryMetaToState,
  studioSyncStoryEntrySelect,
  studioRenderSceneList,
  studioRenderChoicesEditor,
  studioRenderStoryEditor,
  loadStudioStories,
  selectStudioStory,
  saveStudioStory,
  deleteStudioStory,
  activateStudioStory,
  exportStudioStory,
  importStudioStoryFile,
  studioInsertVarIntoBody,
  openStudioStoryPreview,
  closeStudioStoryPreview,
  studioCreateStarterChar,
  studioRenderCharEditor,
  studioReadCharInputsToState,
  loadStudioIllustOptions,
  loadStudioChars,
  selectStudioChar,
  saveStudioChar,
  deleteStudioChar,
  exportStudioChar,
  importStudioCharFile,
  searchStudioCharBaseOps,
  searchStudioSkills,
  applyStudioCharPrototype,
  exportStudioBundle,
  validateStudioBundle,
  importStudioBundle,
} from "./js/studio_s3_s4.js";
import {
  studioCreateStarterLevel,
  studioReadLevelMetaToState,
  studioResizeLevelGrid,
  studioCurrentRoute,
  studioRenderLevelStats,
  studioRenderLevelModeAndPalette,
  studioRenderLevelRouteSvg,
  studioRenderRouteSidebar,
  studioInvalidateSimCache,
  studioUpdateSimMaxT,
  studioRenderLevelSimFrame,
  studioStopLevelSim,
  studioToggleLevelSimPlay,
  studioResetLevelSim,
  studioRenderSpawnsTable,
  searchStudioEnemies,
  studioRenderLevelEditor,
  loadStudioLevels,
  selectStudioLevel,
  saveStudioLevel,
  deleteStudioLevel,
  exportStudioLevel,
  importStudioLevelFile,
  importOfficialLevelFile,
  exportOfficialLevelData,
  bindStudioLevelToCarrier,
  searchStudioLevelStages,
  loadSimulatorBridgeConfig,
  saveSimulatorBridgeConfig,
  probeSimulatorBridge,
  openExternalSimulator,
  exportArksimV2Json,
  copyArksimV2Json,
  writeLevelToSimulatorDir,
  importArksimV2File,
} from "./js/studio_s5_level.js";

function initTabs() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.tab;
      document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-panel").forEach((p) => {
        p.classList.toggle("active", p.id === `tab-${target}`);
      });
      if (target !== "studio") {
        hooks.stopLevelSim?.();
      }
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
    return true;
  } catch (e) {
    toast(`刷新失败: ${e.message}`, "err");
    return false;
  }
}

function bindEvents() {
  $("player-select").addEventListener("change", async (e) => {
    const nextPlayer = e.target.value;
    state.playerId = nextPlayer;
    const reqEpoch = bumpPlayerEpoch();
    clearRlv2Ui();
    clearPlayerGameplayUi();
    closeStudioStoryPreview();

    const tasks = [loadRlv2State(), loadSnapshots()];
    if ($("tab-gacha-sandbox").classList.contains("active")) {
      tasks.push(loadSandboxState(), loadSandboxSnapshots());
    }
    if ($("tab-slots-illusts").classList.contains("active")) {
      tasks.push(loadSlots());
    }
    if ($("tab-mod-sandbox").classList.contains("active")) {
      tasks.push(loadReplays(true));
    }
    if ($("tab-trainer") && $("tab-trainer").classList.contains("active")) {
      tasks.push(searchBoxChars(), loadImportBackups());
    }
    if ($("tab-studio") && $("tab-studio").classList.contains("active")) {
      tasks.push(loadReports(true), loadStudioSummary(true));
    }
    await Promise.allSettled(tasks);
    if (isStalePlayerEpoch(reqEpoch, nextPlayer)) return;
    toast(`已切换至存档玩家: ${state.playerId}`, "ok");
  });

  $("btn-refresh-all").addEventListener("click", async () => {
    const ok = await refreshAll();
    if (ok) toast("已同步最新状态", "ok");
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
  $("save-json-textarea").addEventListener("input", () => {
    state.lastImportPreview = null;
    syncImportControlsForFormat(false);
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
  $("btn-studio-refresh-packs").addEventListener("click", () => loadStudioPacks(false, "", true));
  $("studio-pack-select").addEventListener("change", (e) => selectStudioPack(e.target.value));
  $("btn-studio-new-pack").addEventListener("click", () => {
    state.studioPack = studioCreateStarterPack();
    state.studioPackOriginalId = "";
    state.studioDirty.pack = true;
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
    $(id).addEventListener("change", () => studioReadPackInputsToState(true));
  });
  $("studio-pack-id").addEventListener("input", () => studioReadPackInputsToState(true));

  $("btn-studio-add-zone").addEventListener("click", () => {
    if (!state.studioPack) state.studioPack = studioCreateStarterPack();
    const maxZoneIdx = state.studioPack.zones.reduce((m, z) => Math.max(m, Number(z.zone_index) || 0), 0);
    const nextNum = maxZoneIdx + 1;
    state.studioPack.zones.push({
      zone_index: nextNum,
      name: "",
      nodes: [{ id: "2", x: 0, y: 2, type: "BATTLE", zone_end: true, stage: "", next: [] }],
    });
    state.studioZoneIdx = state.studioPack.zones.length - 1;
    state.studioSelectedNodeId = "2";
    state.studioDirty.pack = true;
    studioRenderEditor();
  });
  $("btn-studio-del-zone").addEventListener("click", () => {
    if (!state.studioPack || state.studioPack.zones.length <= 1) {
      toast("至少保留 1 层 Zone", "err");
      return;
    }
    state.studioPack.zones.splice(state.studioZoneIdx, 1);
    state.studioZoneIdx = Math.max(0, state.studioZoneIdx - 1);
    state.studioSelectedNodeId = "";
    state.studioLinkSourceId = "";
    state.studioDirty.pack = true;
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
    state.studioDirty.pack = true;
    studioRenderSvg();
  });
  $("studio-ins-zone-end").addEventListener("change", (e) => {
    const zone = studioCurrentZone();
    const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;
    if (!node) return;
    node.zone_end = e.target.checked;
    state.studioDirty.pack = true;
    studioRenderSvg();
  });
  $("studio-ins-stage").addEventListener("input", (e) => {
    const zone = studioCurrentZone();
    const node = zone ? zone.nodes.find((n) => n.id === state.studioSelectedNodeId) : null;
    if (!node) return;
    node.stage = e.target.value.trim();
    state.studioDirty.pack = true;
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
  $("btn-studio-story-refresh").addEventListener("click", () => loadStudioStories(false, "", true));
  $("studio-story-select").addEventListener("change", (e) => selectStudioStory(e.target.value));
  $("btn-studio-story-activate").addEventListener("click", () => activateStudioStory("current"));
  $("btn-studio-story-deactivate").addEventListener("click", () => activateStudioStory("__none__"));
  $("btn-studio-story-new").addEventListener("click", () => {
    state.studioStory = studioCreateStarterStory();
    state.studioStoryOriginalId = "";
    state.studioDirty.story = true;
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
        studioReadStoryMetaToState(true);
        studioRenderSceneList();
      });
    }
  );
  $("studio-story-id").addEventListener("input", () => studioReadStoryMetaToState(true));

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
    state.studioDirty.story = true;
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
    state.studioDirty.story = true;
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
      state.studioDirty.story = true;
      $("studio-scene-cur-badge").textContent = nextId;
      studioSyncStoryEntrySelect();
      studioRenderSceneList();
      studioRenderChoicesEditor(sc);
    }
  });
  $("studio-scene-carrier").addEventListener("input", (e) => {
    const sc = studioCurrentScene();
    if (sc) {
      sc.carrier_scene_id = e.target.value.trim();
      state.studioDirty.story = true;
    }
  });
  $("studio-scene-title").addEventListener("input", (e) => {
    const sc = studioCurrentScene();
    if (!sc) return;
    sc.title = e.target.value;
    state.studioDirty.story = true;
    studioSyncStoryEntrySelect();
    studioRenderSceneList();
  });
  $("studio-scene-body").addEventListener("input", (e) => {
    const sc = studioCurrentScene();
    if (sc) {
      sc.body = e.target.value;
      state.studioDirty.story = true;
    }
  });
  $("studio-story-var-chips").querySelectorAll("[data-insert-var]").forEach((btn) => {
    btn.addEventListener("click", () => studioInsertVarIntoBody(btn.dataset.insertVar));
  });
  $("btn-studio-choice-add").addEventListener("click", () => {
    const sc = studioCurrentScene();
    if (!sc) return;
    sc.choices = Array.isArray(sc.choices) ? sc.choices : [];
    const { choice_id, num } = studioNextChoiceId(sc);
    sc.choices.push({
      choice_id,
      label: `选项 ${num}`,
      desc: "",
      hint: "",
      next_scene_id: "",
      cond: { min_gold: 0, min_hope: 0, min_hp: 0, require_flag: "" },
      effects: [],
    });
    state.studioDirty.story = true;
    studioRenderSceneList();
    studioRenderChoicesEditor(sc);
  });

  // Tab 10 S3: Custom Operator Prototype Workshop
  $("btn-studio-char-refresh").addEventListener("click", () => loadStudioChars(false, "", true));
  $("studio-char-select").addEventListener("change", (e) => selectStudioChar(e.target.value));
  $("btn-studio-char-new").addEventListener("click", () => {
    state.studioChar = studioCreateStarterChar();
    state.studioCharOriginalId = "";
    state.studioDirty.char = true;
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
    state.studioDirty.char = true;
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
    $(id).addEventListener("change", () => studioReadCharInputsToState(true));
  });
  $("studio-char-id").addEventListener("input", () => studioReadCharInputsToState(true));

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
  $("btn-studio-level-refresh").addEventListener("click", () => loadStudioLevels(false, "", true));
  $("studio-level-select").addEventListener("change", (e) => selectStudioLevel(e.target.value));
  $("btn-studio-level-new").addEventListener("click", () => {
    studioStopLevelSim();
    state.studioLevelSim.t = 0;
    studioInvalidateSimCache();
    state.studioLevel = studioCreateStarterLevel();
    state.studioLevelOriginalId = "";
    state.studioDirty.level = true;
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
    $(id).addEventListener("change", () => studioReadLevelMetaToState(true));
  });
  $("studio-level-id").addEventListener("input", () => studioReadLevelMetaToState(true));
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
    state.studioLevel.routes.push({ motion_mode: "WALK", start: null, end: null, checkpoints: [] });
    state.studioSelectedRouteIdx = state.studioLevel.routes.length - 1;
    state.studioDirty.level = true;
    studioRenderRouteSidebar();
    studioRenderLevelModeAndPalette();
    studioRenderLevelRouteSvg();
    studioRenderSpawnsTable();
    studioRenderLevelStats();
  });
  $("studio-route-motion").addEventListener("change", (e) => {
    const rt = studioCurrentRoute();
    if (!rt) return;
    rt.motion_mode = e.target.value === "FLY" ? "FLY" : "WALK";
    state.studioDirty.level = true;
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
    state.studioDirty.level = true;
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
    const delIdx = state.studioSelectedRouteIdx;
    lv.routes.splice(delIdx, 1);
    state.studioSelectedRouteIdx = Math.max(0, delIdx - 1);
    lv.spawns.forEach((sp) => {
      if (sp.route_index > delIdx) {
        sp.route_index -= 1;
      } else if (sp.route_index === delIdx) {
        sp.route_index = Math.min(delIdx, lv.routes.length - 1);
      }
      if (sp.route_index >= lv.routes.length) {
        sp.route_index = lv.routes.length - 1;
      }
    });
    state.studioDirty.level = true;
    studioRenderRouteSidebar();
    studioRenderLevelModeAndPalette();
    studioRenderLevelRouteSvg();
    studioRenderSpawnsTable();
    studioUpdateSimMaxT();
  });

  $("btn-studio-enemy-search").addEventListener("click", searchStudioEnemies);
  $("studio-enemy-type").addEventListener("change", searchStudioEnemies);
  $("studio-enemy-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") searchStudioEnemies();
  });
  $("btn-studio-spawn-add").addEventListener("click", () => {
    if (!state.studioLevel) state.studioLevel = studioCreateStarterLevel();
    state.studioLevel.spawns.push({
      id: `sp_${String(state.studioLevel.spawns.length + 1).padStart(2, "0")}`,
      wave: 0,
      at: 2.0,
      enemy_id: "enemy_1007_slime",
      count: 3,
      interval: 2.0,
      route_index: Math.max(0, Math.min(state.studioLevel.routes.length - 1, state.studioSelectedRouteIdx)),
      mods: {
        hp_mult: 1.0,
        atk_mult: 1.0,
        def_mult: 1.0,
        ms_mult: 1.0,
      },
    });
    state.studioDirty.level = true;
    studioRenderSpawnsTable();
  });
  $("btn-studio-spawn-sort").addEventListener("click", () => {
    if (!state.studioLevel) return;
    state.studioLevel.spawns.sort((a, b) => a.wave - b.wave || a.at - b.at);
    state.studioDirty.level = true;
    studioRenderSpawnsTable();
    toast("已按波次与出怪时间排序", "ok");
  });
  $("btn-studio-spawn-clear").addEventListener("click", () => {
    if (!state.studioLevel) return;
    state.studioLevel.spawns = [];
    state.studioDirty.level = true;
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

hooks.refreshAll = refreshAll;
hooks.loadStudioAll = loadStudioAll;
hooks.stopLevelSim = studioStopLevelSim;

initTabs();
buildTrainerToggles();
bindEvents();
refreshAll();
