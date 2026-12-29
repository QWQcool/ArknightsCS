/* Studio S3 Story & Encounter Pack Types, Constants & Payload Builders */

import { safeNum } from "../../api/client";

export const STORY_TEMPLATE_VARS = [
  { token: "{{captain}}", key: "captain", label: "队长名" },
  { token: "{{gold}}", key: "gold", label: "源石锭" },
  { token: "{{hope}}", key: "hope", label: "希望" },
  { token: "{{hp}}", key: "hp", label: "目标生命" },
  { token: "{{shield}}", key: "shield", label: "护盾" },
  { token: "{{zone}}", key: "zone", label: "当前层" },
  { token: "{{theme}}", key: "theme", label: "主题 ID" },
] as const;

export const DEFAULT_PREVIEW_CONTEXT: Record<string, string | number> = {
  captain: "博士",
  gold: 12,
  hope: 4,
  hp: 10,
  shield: 0,
  zone: "1000",
  theme: "rogue_5",
};

export interface StoryEffectTypeDef {
  value: string;
  label: string;
  numeric: boolean;
  placeholder: string;
}

export const STORY_EFFECT_TYPES: StoryEffectTypeDef[] = [
  { value: "add_gold", label: "add_gold (源石锭 +/-)", numeric: true, placeholder: "如 10 或 -5" },
  { value: "add_hope", label: "add_hope (希望 +/-)", numeric: true, placeholder: "如 2 或 -1" },
  { value: "add_hp", label: "add_hp (生命 +/-)", numeric: true, placeholder: "如 3 或 -2" },
  { value: "add_shield", label: "add_shield (护盾 +/-)", numeric: true, placeholder: "如 5" },
  { value: "grant_relic", label: "grant_relic (指定藏品 ID)", numeric: false, placeholder: "如 rogue_5_relic_1" },
  { value: "grant_random_relic", label: "grant_random_relic (随机藏品)", numeric: true, placeholder: "数量，默认 1" },
  { value: "grant_special_op", label: "grant_special_op (特殊干员 ID)", numeric: false, placeholder: "如 char_618_acrbot" },
  { value: "set_flag", label: "set_flag (设置剧情标记)", numeric: false, placeholder: "如 opened_vault" },
];

export interface StoryEffectDraft {
  type: string;
  value: string;
  flag?: string;
  flag_value?: boolean;
}

export interface StoryChoiceCond {
  min_gold: number;
  min_hope: number;
  min_hp: number;
  require_flag: string;
}

export interface StoryChoiceDraft {
  choice_id: string;
  label: string;
  desc: string;
  hint: string;
  next_scene_id: string;
  cond: StoryChoiceCond;
  effects: StoryEffectDraft[];
}

export interface StorySceneDraft {
  scene_id: string;
  carrier_scene_id: string;
  title: string;
  body: string;
  choices: StoryChoiceDraft[];
}

export interface StoryPackDraft {
  schema: string;
  id: string;
  name: string;
  theme: string;
  desc: string;
  carrier_scene_id: string;
  builtin: boolean;
  entry_scene_id: string;
  scenes: StorySceneDraft[];
}

export interface StorySummaryItem {
  id: string;
  name?: string;
  theme?: string;
  builtin?: boolean;
  is_builtin?: boolean;
  scenes?: unknown[];
  [key: string]: unknown;
}

export function nextChoiceId(sc: StorySceneDraft): { choice_id: string; num: number } {
  const existing = new Set((sc.choices || []).map((c) => String(c.choice_id || "")));
  const base = sc.scene_id || "scene";
  let n = 1;
  while (existing.has(`c_${base}_${n}`)) n++;
  return { choice_id: `c_${base}_${n}`, num: n };
}

export function nextSceneId(scenes: StorySceneDraft[]): string {
  const existing = new Set(scenes.map((s) => String(s.scene_id || "")));
  let n = scenes.length + 1;
  while (existing.has(`scene_${n}`)) n++;
  return `scene_${n}`;
}

export function cloneStory(raw: unknown): StoryPackDraft {
  const src = raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const rawScenes = Array.isArray(src.scenes) ? src.scenes : [];
  const scenes: StorySceneDraft[] = rawScenes.map((sc: any, sIdx: number) => {
    const sObj = sc && typeof sc === "object" ? sc : {};
    const choicesRaw = Array.isArray(sObj.choices) ? sObj.choices : [];
    return {
      scene_id: String(sObj.scene_id || sObj.id || `scene_${sIdx + 1}`),
      carrier_scene_id: String(sObj.carrier_scene_id || ""),
      title: String(sObj.title || ""),
      body: String(sObj.body || sObj.text || ""),
      choices: choicesRaw.map((ch: any, cIdx: number) => {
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
          effects: effRaw.map((ef: any) => {
            const eObj = ef && typeof ef === "object" ? ef : {};
            const effType = String(eObj.type || "add_gold");
            if (effType === "set_flag") {
              const hasExplicitFlag = eObj.flag != null || eObj.key != null;
              const flagName = String(
                eObj.flag ?? eObj.key ?? (typeof eObj.value === "string" ? eObj.value : ""),
              ).trim();
              const flagVal = hasExplicitFlag && eObj.value !== undefined ? Boolean(eObj.value) : true;
              return {
                type: "set_flag",
                flag: flagName,
                value: flagName,
                flag_value: flagVal,
              };
            }
            let val: unknown;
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

export function createStarterStory(): StoryPackDraft {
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

export function buildStoryPayload(st: StoryPackDraft) {
  const payload: Record<string, any> = {
    schema: st.schema || "akstory/v1",
    id: st.id.trim(),
    name: st.name.trim() || "未命名剧情",
    theme: st.theme || "rogue_5",
    desc: st.desc.trim(),
    description: st.desc.trim(),
    entry_scene_id: st.entry_scene_id || (st.scenes[0] ? st.scenes[0].scene_id : ""),
    scenes: (st.scenes || []).map((sc) => ({
      scene_id: sc.scene_id.trim(),
      carrier_scene_id: sc.carrier_scene_id.trim(),
      title: sc.title || "",
      body: sc.body || "",
      choices: (sc.choices || []).map((ch) => {
        const cond: Record<string, number | string> = {};
        if (safeNum(ch.cond.min_gold, 0) > 0) cond.min_gold = Math.round(safeNum(ch.cond.min_gold, 0));
        if (safeNum(ch.cond.min_hope, 0) > 0) cond.min_hope = Math.round(safeNum(ch.cond.min_hope, 0));
        if (safeNum(ch.cond.min_hp, 0) > 0) cond.min_hp = Math.round(safeNum(ch.cond.min_hp, 0));
        if (ch.cond.require_flag.trim()) cond.require_flag = ch.cond.require_flag.trim();
        const effects = (ch.effects || []).map((ef) => {
          const rawVal = String(ef.value ?? "").trim();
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
          choice_id: ch.choice_id.trim(),
          label: ch.label || "",
          desc: ch.desc || "",
          hint: ch.hint || "",
          next_scene_id: (ch.next_scene_id || "").trim(),
          cond,
          effects,
        };
      }),
    })),
  };
  if (st.carrier_scene_id.trim()) {
    payload.carrier_scene_id = st.carrier_scene_id.trim();
  }
  return payload;
}

const TEMPLATE_KEYS = new Set(["captain", "gold", "hope", "hp", "shield", "zone", "theme"]);

export interface RenderedSegment {
  text: string;
  token?: string;
}

/**
 * Splits template string into plain & substituted token segments matching server render_story_template.
 */
export function interpolateSegments(
  text: string,
  ctx: Record<string, string | number>,
): RenderedSegment[] {
  const raw = String(text || "");
  if (!raw.includes("{{")) return [{ text: raw }];
  const out: RenderedSegment[] = [];
  const re = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    if (match.index > last) {
      out.push({ text: raw.slice(last, match.index) });
    }
    const key = match[1];
    if (TEMPLATE_KEYS.has(key) && ctx[key] !== undefined && ctx[key] !== null) {
      out.push({ text: String(ctx[key]), token: key });
    } else {
      out.push({ text: match[0] });
    }
    last = re.lastIndex;
  }
  if (last < raw.length) {
    out.push({ text: raw.slice(last) });
  }
  return out;
}

export function renameStoryScene(
  story: StoryPackDraft,
  sceneIdx: number,
  nextRawId: string,
  previousRefId?: string,
): StoryPackDraft {
  const safeIdx = Math.max(0, Math.min(story.scenes.length - 1, sceneIdx));
  const target = story.scenes[safeIdx];
  if (!target) return story;

  const fromId = String(previousRefId ?? target.scene_id ?? "").trim();
  const toId = String(nextRawId ?? "").trim();
  const shouldRewriteRefs = Boolean(fromId && toId && fromId !== toId);

  const scenes = story.scenes.map((sc, idx) => {
    const updatedSceneId = idx === safeIdx ? nextRawId : sc.scene_id;
    const updatedChoices = shouldRewriteRefs
      ? sc.choices.map((ch) =>
          (ch.next_scene_id || "").trim() === fromId
            ? { ...ch, next_scene_id: toId }
            : ch,
        )
      : sc.choices;
    return {
      ...sc,
      scene_id: updatedSceneId,
      choices: updatedChoices,
    };
  });

  let entry = story.entry_scene_id;
  if (shouldRewriteRefs && (entry || "").trim() === fromId) {
    entry = toId;
  }
  return { ...story, entry_scene_id: entry, scenes };
}

export function deleteStoryScene(
  story: StoryPackDraft,
  sceneIdx: number,
): { story: StoryPackDraft; removedSid: string; clearedRefs: number } {
  const safeIdx = Math.max(0, Math.min(story.scenes.length - 1, sceneIdx));
  const removedSid = String(story.scenes[safeIdx]?.scene_id || "").trim();
  let clearedRefs = 0;

  const nextScenes = story.scenes
    .filter((_, idx) => idx !== safeIdx)
    .map((sc) => ({
      ...sc,
      choices: sc.choices.map((ch) => {
        if (removedSid && (ch.next_scene_id || "").trim() === removedSid) {
          clearedRefs += 1;
          return { ...ch, next_scene_id: "" };
        }
        return ch;
      }),
    }));

  const nextEntry =
    removedSid && (story.entry_scene_id || "").trim() === removedSid
      ? nextScenes[0]?.scene_id || ""
      : story.entry_scene_id;

  return {
    story: { ...story, entry_scene_id: nextEntry, scenes: nextScenes },
    removedSid,
    clearedRefs,
  };
}

export function formatEffectSummary(ef: StoryEffectDraft): { label: string; tone: "emerald" | "crimson" | "cyan" | "amber" | "neutral" } {
  const n = Number(ef.value);
  switch (ef.type) {
    case "add_gold":
      return { label: `源石锭 ${n >= 0 ? `+${n}` : n}`, tone: n >= 0 ? "amber" : "crimson" };
    case "add_hope":
      return { label: `希望 ${n >= 0 ? `+${n}` : n}`, tone: n >= 0 ? "cyan" : "crimson" };
    case "add_hp":
      return { label: `生命 ${n >= 0 ? `+${n}` : n}`, tone: n >= 0 ? "emerald" : "crimson" };
    case "add_shield":
      return { label: `护盾 ${n >= 0 ? `+${n}` : n}`, tone: "cyan" };
    case "grant_relic":
      return { label: `藏品 ${ef.value || "?"}`, tone: "amber" };
    case "grant_random_relic":
      return { label: `随机藏品 ×${Number.isFinite(n) && n > 0 ? n : 1}`, tone: "amber" };
    case "grant_special_op":
      return { label: `特干 ${ef.value || "?"}`, tone: "emerald" };
    case "set_flag": {
      const fName = ef.flag || ef.value || "?";
      const val = ef.flag_value !== false ? "true" : "false";
      return { label: `旗标 ${fName}=${val}`, tone: "neutral" };
    }
    default:
      return { label: `${ef.type}: ${ef.value}`, tone: "neutral" };
  }
}
