/* ArknightsCS Web GM — Studio S3 Story & Char Workshops + S4 Bundle Hub (Layer 3) */
import {
  state,
  $,
  esc,
  toast,
  api,
  qp,
  safeNum,
  hooks,
} from "./core.js";
import { loadRlv2State } from "./rlv2.js";
import {
  currentPlayer,
  studioDownloadJson,
  loadStudioSummary,
  studioUpdateStoryActiveBadge,
} from "./studio_core.js";

// -------------------------------------------------------------------------
// Tab 10: Summary Strip, Sub-Nav, S3 Story & Char Workshops, S4 Bundle Audit
// -------------------------------------------------------------------------
export const STUDIO_STORY_EFFECT_TYPES = [
  { value: "add_gold", label: "add_gold (源石锭 +/-)", numeric: true, placeholder: "如 10 或 -5" },
  { value: "add_hope", label: "add_hope (希望 +/-)", numeric: true, placeholder: "如 2 或 -1" },
  { value: "add_hp", label: "add_hp (生命 +/-)", numeric: true, placeholder: "如 3 或 -2" },
  { value: "add_shield", label: "add_shield (护盾 +/-)", numeric: true, placeholder: "如 5" },
  { value: "grant_relic", label: "grant_relic (指定藏品 ID)", numeric: false, placeholder: "如 rogue_5_relic_1" },
  { value: "grant_random_relic", label: "grant_random_relic (随机藏品)", numeric: true, placeholder: "数量，默认 1" },
  { value: "grant_special_op", label: "grant_special_op (特殊干员 ID)", numeric: false, placeholder: "如 char_600_cpn" },
  { value: "set_flag", label: "set_flag (设置剧情标记)", numeric: false, placeholder: "如 flag_met_archive" },
];

export const STUDIO_CHAR_STAT_FIELDS = [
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

export function studioNextChoiceId(sc) {
  const existing = new Set(
    (sc && Array.isArray(sc.choices) ? sc.choices : []).map((c) => String((c && c.choice_id) || ""))
  );
  const base = (sc && sc.scene_id) || "scene";
  let n = 1;
  while (existing.has(`c_${base}_${n}`)) n++;
  return { choice_id: `c_${base}_${n}`, num: n };
}

// --- S3: Story & Event Workshop ---
export function studioCloneStory(raw) {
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
            const effType = String(eObj.type || "add_gold");
            if (effType === "set_flag") {
              const hasExplicitFlag = eObj.flag != null || eObj.key != null;
              const flagName = String(
                eObj.flag ?? eObj.key ?? (typeof eObj.value === "string" ? eObj.value : "")
              ).trim();
              const flagVal = hasExplicitFlag && eObj.value !== undefined ? Boolean(eObj.value) : true;
              return {
                type: "set_flag",
                flag: flagName,
                value: flagName,
                flag_value: flagVal,
              };
            }
            let val;
            if (effType === "grant_relic") {
              val = eObj.relic_id ?? eObj.id ?? eObj.value ?? "";
            } else if (effType === "grant_random_relic") {
              val = eObj.count ?? eObj.value ?? 1;
            } else if (effType === "grant_special_op") {
              val = eObj.char_id ?? eObj.id ?? eObj.value ?? "";
            } else {
              val = eObj.value ?? eObj.amount ?? 0;
            }
            return {
              type: effType,
              value: String(val),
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
    carrier_scene_id: String(src.carrier_scene_id || ""),
    builtin: Boolean(src.builtin ?? src.is_builtin),
    entry_scene_id: entry,
    scenes,
  };
}

export function studioCreateStarterStory() {
  const suffix = Date.now().toString(36).slice(-4);
  return {
    schema: "akstory/v1",
    id: `story_${suffix}`,
    name: `自制剧情 ${suffix.toUpperCase()}`,
    theme: "rogue_5",
    desc: "自定义分支事件示例",
    carrier_scene_id: "",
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
              { type: "set_flag", flag: "archive_opened", value: "archive_opened", flag_value: true },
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

export function studioCurrentScene() {
  const st = state.studioStory;
  if (!st || !Array.isArray(st.scenes) || !st.scenes.length) return null;
  const idx = Math.max(0, Math.min(st.scenes.length - 1, state.studioSelectedSceneIdx));
  state.studioSelectedSceneIdx = idx;
  return st.scenes[idx];
}

export function studioUpdateStoryDeleteBtn() {
  const delBtn = $("btn-studio-story-delete");
  const st = state.studioStory;
  if (!delBtn || !st) return;
  const origId = state.studioStoryOriginalId || "";
  const curId = String(st.id || "").trim();
  const canDelete = Boolean(origId && !st.builtin && curId === origId);
  delBtn.disabled = !canDelete;
  if (st.builtin) {
    delBtn.title = "内置剧情不可删除，可修改 ID 后另存为自制剧情";
  } else if (!origId) {
    delBtn.title = "未保存的剧情草稿不可删除";
  } else if (curId !== origId) {
    delBtn.title = `ID 已修改（原持久化对象为 ${origId}），恢复原 ID 后方可删除`;
  } else {
    delBtn.title = `删除当前自制剧情 (${origId})`;
  }
}

export function studioReadStoryMetaToState(markDirty = true) {
  const st = state.studioStory;
  if (!st) return;
  st.id = $("studio-story-id").value.trim();
  st.name = $("studio-story-name").value.trim() || "未命名剧情";
  st.theme = $("studio-story-theme").value || "rogue_5";
  st.desc = $("studio-story-desc").value.trim();
  st.entry_scene_id = $("studio-story-entry").value || (st.scenes[0] ? st.scenes[0].scene_id : "");
  if (markDirty) state.studioDirty.story = true;
  studioUpdateStoryDeleteBtn();
}

export function studioRenderStorySelect() {
  const sel = $("studio-story-select");
  if (!sel) return;
  const curId = state.studioStoryOriginalId || (state.studioStory ? state.studioStory.id : "");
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

export function studioSyncStoryEntrySelect() {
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

export function studioRenderStoryMeta() {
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

  studioUpdateStoryDeleteBtn();
  studioUpdateStoryActiveBadge();
}

export function studioRenderSceneList() {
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

export function studioRenderChoicesEditor(sc) {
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
              if (ef.type === "set_flag") {
                const flagName = ef.flag ?? ef.value ?? "";
                const isTrue = ef.flag_value !== false;
                return `<div class="studio-effect-row" data-eff-idx="${eIdx}">
                  <select class="input input-sm mono" data-ef-field="type" data-c-idx="${cIdx}" data-e-idx="${eIdx}">${typeOpts}</select>
                  <input type="text" class="input input-sm mono" data-ef-field="flag" data-c-idx="${cIdx}" data-e-idx="${eIdx}" value="${esc(flagName)}" placeholder="${esc(def.placeholder)}" />
                  <select class="input input-sm mono" data-ef-field="flag_value" data-c-idx="${cIdx}" data-e-idx="${eIdx}" style="width:92px;flex:0 0 auto;">
                    <option value="true" ${isTrue ? "selected" : ""}>true</option>
                    <option value="false" ${!isTrue ? "selected" : ""}>false</option>
                  </select>
                  <button type="button" class="btn btn-rose btn-sm" data-rm-effect="${cIdx}:${eIdx}" title="删除此效果">×</button>
                </div>`;
              }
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
      if (ch) {
        ch[el.dataset.chField] = el.value;
        state.studioDirty.story = true;
      }
    });
  });
  box.querySelectorAll("[data-cond-field]").forEach((el) => {
    el.addEventListener("input", () => {
      const ch = sc.choices[Number(el.dataset.cIdx)];
      if (!ch) return;
      ch.cond = ch.cond || {};
      const key = el.dataset.condField;
      ch.cond[key] = key === "require_flag" ? el.value.trim() : Math.max(0, Math.round(safeNum(el.value, 0)));
      state.studioDirty.story = true;
    });
  });
  box.querySelectorAll("[data-ef-field]").forEach((el) => {
    const evt = el.tagName === "SELECT" ? "change" : "input";
    el.addEventListener(evt, () => {
      const ch = sc.choices[Number(el.dataset.cIdx)];
      const ef = ch && ch.effects && ch.effects[Number(el.dataset.eIdx)];
      if (!ef) return;
      const field = el.dataset.efField;
      if (field === "flag") {
        ef.flag = el.value;
        ef.value = el.value;
      } else if (field === "flag_value") {
        ef.flag_value = el.value !== "false";
      } else {
        ef[field] = el.value;
      }
      state.studioDirty.story = true;
      if (field === "type") {
        if (ef.type === "set_flag") {
          ef.flag = String(ef.flag ?? ef.value ?? "");
          ef.flag_value = ef.flag_value !== false;
        }
        studioRenderChoicesEditor(sc);
      }
    });
  });
  box.querySelectorAll("[data-rm-choice]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.rmChoice);
      sc.choices.splice(idx, 1);
      state.studioDirty.story = true;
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
      state.studioDirty.story = true;
      studioRenderChoicesEditor(sc);
    });
  });
  box.querySelectorAll("[data-rm-effect]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [ci, ei] = btn.dataset.rmEffect.split(":").map(Number);
      const ch = sc.choices[ci];
      if (ch && Array.isArray(ch.effects)) {
        ch.effects.splice(ei, 1);
        state.studioDirty.story = true;
        studioRenderChoicesEditor(sc);
      }
    });
  });
}

export function studioRenderSceneEditor() {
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

export function studioRenderStoryEditor() {
  studioRenderStorySelect();
  studioRenderStoryMeta();
  studioRenderSceneList();
  studioRenderSceneEditor();
}

export function studioBuildStoryPayload() {
  studioReadStoryMetaToState(false);
  const st = state.studioStory;
  const payload = {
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
          const rawVal = String(ef.value == null ? "" : ef.value).trim();
          if (ef.type === "set_flag") {
            const flagName = String(ef.flag ?? ef.value ?? "").trim();
            return { type: "set_flag", flag: flagName, value: ef.flag_value !== false };
          }
          if (ef.type === "grant_relic") {
            return { type: "grant_relic", relic_id: rawVal };
          }
          if (ef.type === "grant_random_relic") {
            const num = Number(rawVal);
            return { type: "grant_random_relic", count: rawVal !== "" && Number.isFinite(num) ? num : 1 };
          }
          if (ef.type === "grant_special_op") {
            return { type: "grant_special_op", char_id: rawVal };
          }
          const num = Number(rawVal);
          return { type: ef.type, value: rawVal !== "" && Number.isFinite(num) ? num : 0 };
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
  if (st.carrier_scene_id && String(st.carrier_scene_id).trim()) {
    payload.carrier_scene_id = String(st.carrier_scene_id).trim();
  }
  return payload;
}

export async function loadStudioStories(silent = false, selectId = "", forceReload = false) {
  try {
    const data = await api("/api/admin/studio/stories");
    const list = Array.isArray(data) ? data : data.stories || data.items || [];
    state.studioStories = list;
    if (data.active_story_id !== undefined) {
      state.studioActiveStoryId = String(data.active_story_id || "");
    }
    if (!selectId && state.studioDirty.story && state.studioStory) {
      if (!forceReload) {
        studioRenderStorySelect();
        studioUpdateStoryActiveBadge();
        return;
      }
      if (!window.confirm("当前剧情草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
        studioRenderStorySelect();
        studioUpdateStoryActiveBadge();
        return;
      }
    }
    const wantedId = selectId || state.studioStoryOriginalId || (state.studioStory && state.studioStory.id) || "";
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
      state.studioStoryOriginalId = String(state.studioStory.id || "");
      state.studioDirty.story = false;
    } else if (!state.studioStory) {
      state.studioStory = studioCreateStarterStory();
      state.studioStoryOriginalId = "";
      state.studioDirty.story = false;
    }
    state.studioSelectedSceneIdx = Math.min(state.studioSelectedSceneIdx, Math.max(0, state.studioStory.scenes.length - 1));
    studioRenderStoryEditor();
  } catch (e) {
    if (!state.studioStory) {
      state.studioStory = studioCreateStarterStory();
      state.studioStoryOriginalId = "";
      studioRenderStoryEditor();
    }
    if (!silent) toast(`加载剧情包失败: ${e.message}`, "err");
  }
}

export async function selectStudioStory(storyId) {
  if (!storyId) return;
  if (state.studioDirty.story && state.studioStory && String(storyId) !== String(state.studioStoryOriginalId)) {
    if (!window.confirm("当前剧情草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
      studioRenderStorySelect();
      return;
    }
  }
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
  state.studioStoryOriginalId = String(state.studioStory.id || "");
  state.studioDirty.story = false;
  state.studioSelectedSceneIdx = 0;
  studioRenderStoryEditor();
}

export async function saveStudioStory() {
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
    state.studioStoryOriginalId = String(savedId);
    state.studioDirty.story = false;
    toast(`已保存剧情包: ${savedId}`, "ok");
    await loadStudioStories(true, savedId, true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`保存剧情失败: ${e.message}`, "err");
  }
}

export async function deleteStudioStory() {
  studioReadStoryMetaToState(false);
  const st = state.studioStory;
  const origId = state.studioStoryOriginalId || "";
  if (!st || !origId) {
    toast("当前剧情草稿尚未保存，无法删除", "err");
    return;
  }
  if (st.builtin) {
    toast("内置剧情不可删除，可修改 ID 后另存为自制剧情", "err");
    return;
  }
  if (String(st.id || "").trim() !== origId) {
    toast(`ID 已被修改（原对象: ${origId}），请先恢复原 ID 或重新选择后再删除`, "err");
    return;
  }
  try {
    await api(`/api/admin/studio/stories/${encodeURIComponent(origId)}`, { method: "DELETE" });
    toast(`已删除剧情包: ${origId}`, "ok");
    state.studioStory = null;
    state.studioStoryOriginalId = "";
    state.studioDirty.story = false;
    state.studioSelectedSceneIdx = 0;
    await loadStudioStories(true, "", true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`删除剧情失败: ${e.message}`, "err");
  }
}

export async function activateStudioStory(storyId) {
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

export function exportStudioStory() {
  const payload = studioBuildStoryPayload();
  studioDownloadJson(payload, `${payload.id || "custom_story"}.akstory.json`);
}

export function importStudioStoryFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const cloned = studioCloneStory(parsed);
      cloned.builtin = false;
      if (!cloned.id) cloned.id = `story_imp_${Date.now().toString(36).slice(-4)}`;
      state.studioStory = cloned;
      state.studioStoryOriginalId = "";
      state.studioDirty.story = true;
      state.studioSelectedSceneIdx = 0;
      studioRenderStoryEditor();
      toast(`已导入剧情 ${cloned.name}，记得点击「保存剧情」`, "ok");
    } catch (e) {
      toast(`导入剧情失败（无效 JSON）: ${e.message}`, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}

export function studioInsertVarIntoBody(token) {
  const sc = studioCurrentScene();
  const ta = $("studio-scene-body");
  if (!sc || !ta) return;
  const start = ta.selectionStart ?? ta.value.length;
  const end = ta.selectionEnd ?? ta.value.length;
  ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
  sc.body = ta.value;
  state.studioDirty.story = true;
  ta.focus();
  const nextPos = start + token.length;
  ta.setSelectionRange(nextPos, nextPos);
}

export async function openStudioStoryPreview() {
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

export function closeStudioStoryPreview() {
  const modal = $("studio-story-preview-modal");
  if (modal) modal.classList.add("hidden");
}

// --- S3: Custom Operator Prototype Workshop ---
export function studioCloneChar(raw, opts = {}) {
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
    .map((sk, idx) => {
      if (typeof sk === "string") {
        const sid = sk.trim();
        if (!sid) {
          if (opts.strictSkills) throw new Error(`grafted_skills[${idx}] 不能为空字符串`);
          return null;
        }
        return { skill_id: sid, name: sid, char_id: "", char_name: "" };
      }
      if (sk && typeof sk === "object") {
        const sid = String(sk.skill_id || sk.skillId || sk.id || "").trim();
        if (!sid) {
          if (opts.strictSkills) throw new Error(`grafted_skills[${idx}] 缺少有效的 skill_id / skillId`);
          return null;
        }
        return {
          skill_id: sid,
          name: String(sk.name || sk.skill_name || sid),
          char_id: String(sk.char_id || sk.owner_id || ""),
          char_name: String(sk.char_name || sk.owner_name || ""),
        };
      }
      if (opts.strictSkills) throw new Error(`grafted_skills[${idx}] 格式非法`);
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

export function studioCreateStarterChar() {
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

export function studioRenderCharSelect() {
  const sel = $("studio-char-select");
  if (!sel) return;
  const curId = state.studioCharOriginalId || (state.studioChar ? state.studioChar.id : "");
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

export function studioSyncCharIllustSelect() {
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

export function studioRenderGraftedSkills() {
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
      state.studioDirty.char = true;
      studioRenderGraftedSkills();
    });
  });
}

export function studioUpdateCharDeleteBtn() {
  const delBtn = $("btn-studio-char-delete");
  const c = state.studioChar;
  if (!delBtn || !c) return;
  const origId = state.studioCharOriginalId || "";
  const curId = String(c.id || "").trim();
  const canDelete = Boolean(origId && !c.builtin && curId === origId);
  delBtn.disabled = !canDelete;
  if (c.builtin) {
    delBtn.title = "内置原型不可删除，可修改 ID 后另存";
  } else if (!origId) {
    delBtn.title = "未保存的原型草稿不可删除";
  } else if (curId !== origId) {
    delBtn.title = `ID 已修改（原持久化对象为 ${origId}），恢复原 ID 后方可删除`;
  } else {
    delBtn.title = `删除当前自制原型 (${origId})`;
  }
}

export function studioRenderCharEditor() {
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
  studioUpdateCharDeleteBtn();
  studioRenderGraftedSkills();
}

export function studioReadCharInputsToState(markDirty = true) {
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
  if (markDirty) state.studioDirty.char = true;
  studioUpdateCharDeleteBtn();
}

export function studioBuildCharPayload() {
  studioReadCharInputsToState(false);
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
    grafted_skills: (c.grafted_skills || []).slice(0, 3).map((s) => (typeof s === "string" ? s : s.skill_id)).filter(Boolean),
  };
}

export async function loadStudioIllustOptions(silent = true) {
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

export async function loadStudioChars(silent = false, selectId = "", forceReload = false) {
  try {
    const data = await api("/api/admin/studio/chars");
    const list = Array.isArray(data) ? data : data.chars || data.items || [];
    state.studioChars = list;
    if (!selectId && state.studioDirty.char && state.studioChar) {
      if (!forceReload) {
        studioRenderCharSelect();
        return;
      }
      if (!window.confirm("当前干员原型草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
        studioRenderCharSelect();
        return;
      }
    }
    const wantedId = selectId || state.studioCharOriginalId || (state.studioChar && state.studioChar.id) || "";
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
      state.studioCharOriginalId = String(state.studioChar.id || "");
      state.studioDirty.char = false;
    } else if (!state.studioChar) {
      state.studioChar = studioCreateStarterChar();
      state.studioCharOriginalId = "";
      state.studioDirty.char = false;
    }
    studioRenderCharEditor();
  } catch (e) {
    if (!state.studioChar) {
      state.studioChar = studioCreateStarterChar();
      state.studioCharOriginalId = "";
      studioRenderCharEditor();
    }
    if (!silent) toast(`加载干员原型失败: ${e.message}`, "err");
  }
}

export async function selectStudioChar(charId) {
  if (!charId) return;
  if (state.studioDirty.char && state.studioChar && String(charId) !== String(state.studioCharOriginalId)) {
    if (!window.confirm("当前干员原型草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
      studioRenderCharSelect();
      return;
    }
  }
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
  state.studioCharOriginalId = String(state.studioChar.id || "");
  state.studioDirty.char = false;
  studioRenderCharEditor();
}

export async function saveStudioChar() {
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
    state.studioCharOriginalId = String(savedId);
    state.studioDirty.char = false;
    toast(`已保存干员原型: ${savedId}`, "ok");
    await loadStudioChars(true, savedId, true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`保存干员原型失败: ${e.message}`, "err");
  }
}

export async function deleteStudioChar() {
  studioReadCharInputsToState(false);
  const c = state.studioChar;
  const origId = state.studioCharOriginalId || "";
  if (!c || !origId) {
    toast("当前干员原型草稿尚未保存，无法删除", "err");
    return;
  }
  if (c.builtin) {
    toast("内置原型不可删除，可修改 ID 后另存", "err");
    return;
  }
  if (String(c.id || "").trim() !== origId) {
    toast(`ID 已被修改（原对象: ${origId}），请先恢复原 ID 或重新选择后再删除`, "err");
    return;
  }
  try {
    await api(`/api/admin/studio/chars/${encodeURIComponent(origId)}`, { method: "DELETE" });
    toast(`已删除干员原型: ${origId}`, "ok");
    state.studioChar = null;
    state.studioCharOriginalId = "";
    state.studioDirty.char = false;
    await loadStudioChars(true, "", true);
    loadStudioSummary(true);
  } catch (e) {
    toast(`删除干员原型失败: ${e.message}`, "err");
  }
}

export function exportStudioChar() {
  const payload = studioBuildCharPayload();
  studioDownloadJson(payload, `${payload.id || "custom_char"}.akchar.json`);
}

export function importStudioCharFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || "{}"));
      const cloned = studioCloneChar(parsed, { strictSkills: true });
      cloned.builtin = false;
      if (!cloned.id) cloned.id = `char_imp_${Date.now().toString(36).slice(-4)}`;
      state.studioChar = cloned;
      state.studioCharOriginalId = "";
      state.studioDirty.char = true;
      studioRenderCharEditor();
      toast(`已导入干员原型 ${cloned.custom_name || cloned.id}，记得点击「保存原型」`, "ok");
    } catch (e) {
      toast(`导入干员原型失败: ${e.message}`, "err");
    }
  };
  reader.readAsText(file, "utf-8");
}

export async function searchStudioCharBaseOps() {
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
        if (state.studioChar) {
          state.studioChar.base_char_id = cid;
          state.studioDirty.char = true;
        }
        $("studio-char-base-id").value = cid;
        toast(`已选择载体干员: ${cid}`, "ok");
      });
    });
  } catch (e) {
    resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">检索失败: ${esc(e.message)}</div>`;
  }
}

export async function searchStudioSkills() {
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
        const cid = sk.owner_char_id || sk.char_id || sk.owner_id || "";
        const owner = sk.char_name || sk.owner_name || cid;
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
        state.studioDirty.char = true;
        studioRenderGraftedSkills();
        toast(`已添加嫁接技能: ${btn.dataset.skName || sid}`, "ok");
      });
    });
  } catch (e) {
    resBox.innerHTML = `<div class="muted small-meta studio-stage-empty">技能检索失败: ${esc(e.message)}</div>`;
  }
}

export async function applyStudioCharPrototype() {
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
    const flags = [];
    if (typeof res.illust_bound === "boolean") flags.push(`立绘绑定:${res.illust_bound ? "是" : "否"}`);
    if (typeof res.box_injected === "boolean") flags.push(`干员箱注入:${res.box_injected ? "是" : "否"}`);
    if (typeof res.rlv2_injected === "boolean") flags.push(`肉鸽注入:${res.rlv2_injected ? "是" : "否"}`);
    const baseText = res.message || actions || `已应用干员原型 ${c.custom_name || c.id}`;
    const summaryText = flags.length ? `${baseText} (${flags.join(" · ")})` : baseText;
    if (resBox) {
      resBox.classList.remove("hidden");
      resBox.textContent = `应用成功：${summaryText}`;
    }
    toast(`已应用: ${summaryText}`, "ok");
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
export async function exportStudioBundle() {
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
      const payload = (bundleObj && bundleObj.payload) || {};
      const omitted = [];
      if (!body.include_mods && !Object.prototype.hasOwnProperty.call(payload, "operator_mods")) omitted.push("mods");
      if (!body.include_tech && !Object.prototype.hasOwnProperty.call(payload, "tech_tree_enabled_ids")) omitted.push("tech");
      if (!body.include_rules && !Object.prototype.hasOwnProperty.call(payload, "runtime_rules")) omitted.push("rules");
      const counts = res.counts || (bundleObj && bundleObj.counts) || null;
      const cStr = counts && typeof counts === "object"
        ? Object.entries(counts)
            .map(([k, v]) => `${k}=${v == null ? "未包含" : v}`)
            .join(" · ")
        : "";
      const omStr = omitted.length ? ` | 未包含区段: ${omitted.join(", ")}` : "";
      metaEl.classList.remove("hidden");
      metaEl.textContent = `已导出 ${res.filename || safeFile}${sha ? ` | SHA256: ${sha.slice(0, 16)}...` : ""}${cStr ? ` | ${cStr}` : ""}${omStr}`;
    }
  } catch (e) {
    toast(`导出整合包失败: ${e.message}`, "err");
  }
}

export function studioParseBundleTextarea() {
  const raw = $("studio-bundle-textarea").value.trim();
  if (!raw) throw new Error("请先粘贴或读取 .akbundle.json 内容");
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === "object" && parsed.bundle && typeof parsed.bundle === "object" && !parsed.schema) {
    return parsed.bundle;
  }
  return parsed;
}

export function studioSummarizeBundleImport(res) {
  const imp = (res && res.imported && typeof res.imported === "object") ? res.imported : {};
  const skp = (res && res.skipped && typeof res.skipped === "object") ? res.skipped : {};
  const listKeys = ["roguelike_packs", "story_packs", "custom_chars", "custom_levels", "operator_mods"];
  let totalImported = 0;
  let totalSkipped = 0;
  const rows = [];
  listKeys.forEach((k) => {
    const ic = Array.isArray(imp[k]) ? imp[k].length : 0;
    const sc = Array.isArray(skp[k]) ? skp[k].length : 0;
    totalImported += ic;
    totalSkipped += sc;
    rows.push([k, `导入 ${ic} / 跳过 ${sc}`]);
  });
  if (Object.prototype.hasOwnProperty.call(imp, "tech_tree_updated")) {
    rows.push(["tech_tree", imp.tech_tree_updated ? "已更新" : "未变更/未包含"]);
  }
  if (Object.prototype.hasOwnProperty.call(imp, "runtime_rules_updated")) {
    rows.push(["runtime_rules", imp.runtime_rules_updated ? "已更新" : "未变更/未包含"]);
  }
  return { totalImported, totalSkipped, rows };
}

export function studioRenderBundleAudit(res, isImport = false) {
  const box = $("studio-bundle-audit");
  if (!box) return;
  box.classList.remove("hidden");
  const a = (res && res.audit) || res || {};
  const valid =
    res && res.ok !== undefined
      ? Boolean(res.ok)
      : a.ok !== undefined
      ? Boolean(a.ok)
      : res && res.valid !== undefined
      ? Boolean(res.valid)
      : Boolean(a.valid);
  const shaOk = a.sha256_ok !== undefined ? a.sha256_ok : res.sha256_ok;
  const shaBadge =
    shaOk === true
      ? '<span class="tag tag-emerald mono">SHA256 OK</span>'
      : shaOk === false
      ? '<span class="tag tag-rose mono">SHA256 MISMATCH</span>'
      : '<span class="tag mono">SHA256 未校验</span>';

  let countsHtml = "";
  if (isImport && valid && !res.dry_run && (res.imported || res.skipped)) {
    const summary = studioSummarizeBundleImport(res);
    countsHtml = `<div class="report-kpi-grid">${summary.rows
      .map(
        ([k, v]) =>
          `<div class="stat-pill"><span class="stat-label">${esc(k)}</span><span class="stat-val mono accent-cyan" style="font-size:13px;">${esc(v)}</span></div>`
      )
      .join("")}</div>`;
  } else {
    const counts = res.counts || a.counts || res.summary || a.summary || {};
    const countItems = counts && typeof counts === "object" ? Object.entries(counts) : [];
    countsHtml = countItems.length
      ? `<div class="report-kpi-grid">${countItems
          .map(
            ([k, v]) =>
              `<div class="stat-pill"><span class="stat-label">${esc(k)}</span><span class="stat-val mono accent-cyan">${esc(v == null ? "未包含" : v)}</span></div>`
          )
          .join("")}</div>`
      : "";
  }

  const renderList = (title, items, cls) => {
    if (!Array.isArray(items) || !items.length) {
      return `<div class="studio-audit-list ok"><strong>${esc(title)} (0)</strong><span class="muted">无异常</span></div>`;
    }
    return `<div class="studio-audit-list ${cls}"><strong>${esc(title)} (${items.length})</strong>${items
      .map((it) => `<div>• ${esc(typeof it === "string" ? it : JSON.stringify(it))}</div>`)
      .join("")}</div>`;
  };

  const errors = a.errors || res.errors || [];
  const conflicts = a.conflicts || res.conflicts || [];
  const missingRefs = a.missing_refs || res.missing_refs || [];
  const warnings = a.warnings || res.warnings || [];
  const reloadTag = res.reloaded === true
    ? '<span class="tag tag-cyan mono">已热重载</span>'
    : res.reload_queued === true
    ? '<span class="tag tag-amber mono">热重载已排队</span>'
    : "";
  box.innerHTML = `
    <div class="inline-group">
      <span class="tag ${valid ? "tag-emerald" : "tag-rose"} mono">${isImport ? "IMPORT" : "AUDIT"}: ${valid ? "VALID" : "INVALID"}</span>
      ${shaBadge}
      ${res.mode ? `<span class="tag tag-amber mono">mode=${esc(res.mode)}</span>` : ""}
      ${reloadTag}
    </div>
    ${countsHtml}
    ${renderList("阻断错误 (errors)", errors, "err")}
    ${renderList("冲突列表 (conflicts)", conflicts, "warn")}
    ${renderList("缺失引用 (missing_refs)", missingRefs, "err")}
    ${renderList("警告信息 (warnings)", warnings, "warn")}
  `;
}

export async function validateStudioBundle() {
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
    const failed = !res.ok;
    toast(failed ? "审计发现阻断问题，请查看下方详情" : "整合包校验完成", failed ? "err" : "ok");
  } catch (e) {
    toast(`校验整合包失败: ${e.message}`, "err");
  }
}

export async function importStudioBundle() {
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
    if (!res.ok) {
      toast("整合包审计未通过，未执行导入，请查看下方详情", "err");
      return;
    }
    const sum = studioSummarizeBundleImport(res);
    const reloadSuffix = res.reloaded === true
      ? "，已热重载"
      : res.reload_queued === true
      ? "，热重载命令已排队"
      : "";
    toast(`整合包导入完成 (${mode}：导入 ${sum.totalImported} 项，跳过 ${sum.totalSkipped} 项${reloadSuffix})`, "ok");
    hooks.loadStudioAll?.();
  } catch (e) {
    toast(`导入整合包失败: ${e.message}`, "err");
  }
}
