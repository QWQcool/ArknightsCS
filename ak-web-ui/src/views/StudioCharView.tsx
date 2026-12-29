import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FilePlus2,
  Gauge,
  Image as ImageIcon,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, downloadJson, fmtNum, qp, readFileAsText, safeNum } from "../api/client";
import {
  getPortraitIndex,
  resolvePortraitUrl,
  validateCharCombo,
  type PortraitIndexResp,
  type PortraitTransform,
  type ValidateCharComboResp,
} from "../api/extApi";
import { useApp } from "../store/appStore";
import {
  Badge,
  Banner,
  Button,
  Field,
  Input,
  OperatorClassIcon,
  PageHeader,
  Panel,
  RangeSlider,
  Select,
  ToggleSwitch,
} from "../components";

interface GraftedSkillItem {
  skill_id: string;
  name: string;
  char_id: string;
  char_name: string;
}

interface CustomCharStats {
  enabled: boolean;
  note: string;
  hp_mult: number;
  atk_mult: number;
  def_mult: number;
  res_add: number;
  cost_delta: number;
  block_add: number;
  atk_speed_add: number;
  respawn_mult: number;
  sp_cost_mult: number;
  init_sp_add: number;
}

type NumericStatKey = Exclude<keyof CustomCharStats, "enabled" | "note">;

interface CustomCharDraft {
  schema: string;
  id: string;
  custom_name: string;
  title: string;
  desc: string;
  base_char_id: string;
  illust_png: string;
  builtin: boolean;
  stats: CustomCharStats;
  grafted_skills: GraftedSkillItem[];
}

interface CharSummaryItem {
  id: string;
  custom_name?: string;
  name?: string;
  builtin?: boolean;
  is_builtin?: boolean;
  stats?: unknown;
  stat_overrides?: unknown;
  [key: string]: unknown;
}

interface BaseOpSearchItem {
  char_id: string;
  name: string;
  profession: string;
}

interface SkillSearchItem {
  skill_id: string;
  name: string;
  char_id: string;
  char_name: string;
  desc: string;
}

interface StatFieldConfig {
  key: NumericStatKey;
  label: string;
  def: number;
  sliderMin: number;
  sliderMax: number;
  hardMin: number;
  hardMax: number;
  step: number;
  unit: string;
  isInt?: boolean;
  presets?: number[];
}

const STAT_FIELDS: StatFieldConfig[] = [
  { key: "hp_mult", label: "生命倍率", def: 1, sliderMin: 0.1, sliderMax: 10, hardMin: 0.1, hardMax: 50, step: 0.1, unit: "×", presets: [1, 1.5, 2, 3, 5] },
  { key: "atk_mult", label: "攻击倍率", def: 1, sliderMin: 0.1, sliderMax: 10, hardMin: 0.1, hardMax: 50, step: 0.1, unit: "×", presets: [1, 1.5, 2, 3, 5] },
  { key: "def_mult", label: "防御倍率", def: 1, sliderMin: 0.1, sliderMax: 10, hardMin: 0.1, hardMax: 50, step: 0.1, unit: "×", presets: [1, 1.5, 2, 3] },
  { key: "res_add", label: "法抗增减", def: 0, sliderMin: -50, sliderMax: 100, hardMin: -50, hardMax: 100, step: 5, unit: "", presets: [0, 20, 50, 80] },
  { key: "cost_delta", label: "费用增减", def: 0, sliderMin: -30, sliderMax: 20, hardMin: -99, hardMax: 99, step: 1, unit: "", isInt: true, presets: [-10, -5, -2, 0] },
  { key: "block_add", label: "阻挡增减", def: 0, sliderMin: -5, sliderMax: 15, hardMin: -5, hardMax: 99, step: 1, unit: "", isInt: true, presets: [0, 1, 2, 5] },
  { key: "atk_speed_add", label: "攻速加成", def: 0, sliderMin: -50, sliderMax: 300, hardMin: -50, hardMax: 500, step: 5, unit: "", presets: [0, 30, 80, 150] },
  { key: "respawn_mult", label: "再部署倍率", def: 1, sliderMin: 0.05, sliderMax: 3, hardMin: 0.05, hardMax: 5, step: 0.05, unit: "×", presets: [0.1, 0.25, 0.5, 1] },
  { key: "sp_cost_mult", label: "技力消耗倍率", def: 1, sliderMin: 0.05, sliderMax: 3, hardMin: 0.05, hardMax: 5, step: 0.05, unit: "×", presets: [0.1, 0.25, 0.5, 1] },
  { key: "init_sp_add", label: "初始技力加成", def: 0, sliderMin: 0, sliderMax: 100, hardMin: 0, hardMax: 200, step: 1, unit: "", isInt: true, presets: [0, 10, 30, 80] },
];

const DEFAULT_STATS: CustomCharStats = {
  enabled: true,
  note: "",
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
};

const EFFECTIVE_STAT_LABELS: Record<string, string> = {
  max_hp: "最终生命",
  hp: "最终生命",
  atk: "最终攻击",
  def: "最终防御",
  magic_res: "最终法抗",
  magic_resistance: "最终法抗",
  res: "最终法抗",
  cost: "部署费用",
  block_cnt: "阻挡数",
  block: "阻挡数",
  attack_speed: "攻击速度",
  atk_speed: "攻击速度",
  respawn_time: "再部署(s)",
  respawn: "再部署(s)",
  base_attack_time: "攻击间隔(s)",
  dps: "估算 DPS",
  est_dps: "估算 DPS",
  sp_cost_mult: "技力消耗倍率",
  init_sp_add: "初始技力+",
};

function tierToneFor(
  tierLabel: string,
  powerScore: number,
): { badge: "emerald" | "cyan" | "amber" | "crimson"; barColor: string } {
  if (tierLabel.includes("失控") || powerScore >= 800) {
    return { badge: "crimson", barColor: "var(--accent-crimson)" };
  }
  if (tierLabel.includes("超模") || tierLabel.includes("破格") || powerScore >= 550) {
    return { badge: "amber", barColor: "var(--accent-amber)" };
  }
  if (tierLabel.includes("特化") || tierLabel.includes("高难") || powerScore >= 300) {
    return { badge: "cyan", barColor: "var(--accent-cyan)" };
  }
  return { badge: "emerald", barColor: "var(--accent-emerald)" };
}

function buildAvatarTransformStyle(t?: PortraitTransform): React.CSSProperties | undefined {
  if (!t) return undefined;
  const tx = Math.max(-18, Math.min(18, Math.round((Number(t.offset_x) || 0) * 0.12)));
  const ty = Math.max(-18, Math.min(18, Math.round((Number(t.offset_y) || 0) * 0.12)));
  const sc = Math.max(0.85, Math.min(1.8, Number(t.scale) || 1));
  const sx = t.flip_x ? -sc : sc;
  if (tx === 0 && ty === 0 && sx === 1 && sc === 1) return undefined;
  return {
    transform: `translate(${tx}px, ${ty}px) scale(${sx}, ${sc})`,
  };
}

function cloneChar(raw: unknown, opts: { strictSkills?: boolean } = {}): CustomCharDraft {
  const src = raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const statsSrc = src.stats || src.stat_overrides || src.mods || {};
  const stats: CustomCharStats = {
    ...DEFAULT_STATS,
    enabled: statsSrc.enabled !== undefined ? Boolean(statsSrc.enabled) : true,
    note: typeof statsSrc.note === "string" ? statsSrc.note : "",
  };
  STAT_FIELDS.forEach((f) => {
    stats[f.key] = safeNum(statsSrc[f.key] ?? src[f.key], f.def);
  });

  const rawSkills = Array.isArray(src.grafted_skills)
    ? src.grafted_skills
    : Array.isArray(src.skills)
      ? src.skills
      : [];
  const grafted_skills: GraftedSkillItem[] = [];
  rawSkills.forEach((sk: any, idx: number) => {
    if (typeof sk === "string") {
      const sid = sk.trim();
      if (!sid) {
        if (opts.strictSkills) throw new Error(`grafted_skills[${idx}] 不能为空字符串`);
        return;
      }
      grafted_skills.push({ skill_id: sid, name: sid, char_id: "", char_name: "" });
      return;
    }
    if (sk && typeof sk === "object") {
      const sid = String(sk.skill_id || sk.skillId || sk.id || "").trim();
      if (!sid) {
        if (opts.strictSkills) throw new Error(`grafted_skills[${idx}] 缺少有效的 skill_id / skillId`);
        return;
      }
      grafted_skills.push({
        skill_id: sid,
        name: String(sk.name || sk.skill_name || sid),
        char_id: String(sk.char_id || sk.owner_id || ""),
        char_name: String(sk.char_name || sk.owner_name || ""),
      });
      return;
    }
    if (opts.strictSkills) throw new Error(`grafted_skills[${idx}] 格式非法`);
  });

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
    grafted_skills: grafted_skills.slice(0, 3),
  };
}

function createStarterChar(): CustomCharDraft {
  const suffix = Date.now().toString(36).slice(-4);
  return cloneChar({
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

function buildCharPayload(c: CustomCharDraft) {
  return {
    schema: c.schema || "akchar/v1",
    id: c.id.trim(),
    custom_name: c.custom_name.trim() || c.id.trim(),
    name: c.custom_name.trim() || c.id.trim(),
    title: c.title.trim(),
    desc: c.desc.trim(),
    description: c.desc.trim(),
    base_char_id: c.base_char_id.trim(),
    illust_png: c.illust_png || "",
    stats: {
      ...c.stats,
      enabled: Boolean(c.stats.enabled),
      note: String(c.stats.note ?? ""),
    },
    grafted_skills: c.grafted_skills
      .slice(0, 3)
      .map((s) => s.skill_id)
      .filter(Boolean),
  };
}

export default function StudioCharView() {
  const { playerId, refreshTick, toast, setViewDirty } = useApp();

  const [chars, setChars] = useState<CharSummaryItem[]>([]);
  const [draft, setDraft] = useState<CustomCharDraft>(() => createStarterChar());
  const [originalId, setOriginalId] = useState<string>("");
  const [dirty, setDirty] = useState<boolean>(false);
  const [illustList, setIllustList] = useState<string[]>([]);

  // Ext 4b: Local Portrait Index & Avatar Fallback State
  const [portraitIndex, setPortraitIndex] = useState<PortraitIndexResp | null>(null);
  const [failedPortraitUrl, setFailedPortraitUrl] = useState<string>("");
  const [baseProfession, setBaseProfession] = useState<string>("CASTER");

  // Ext 4c: Skill/Stat Combo Validator State
  const [comboValidating, setComboValidating] = useState<boolean>(false);
  const [comboResult, setComboResult] = useState<ValidateCharComboResp | null>(null);
  const [comboStale, setComboStale] = useState<boolean>(false);
  const [autoValidate, setAutoValidate] = useState<boolean>(false);
  const comboSeqRef = useRef<number>(0);

  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [applying, setApplying] = useState<boolean>(false);

  // Base operator search
  const [baseQuery, setBaseQuery] = useState<string>("");
  const [baseResults, setBaseResults] = useState<BaseOpSearchItem[]>([]);
  const [baseSearching, setBaseSearching] = useState<boolean>(false);
  const [baseSearchedOnce, setBaseSearchedOnce] = useState<boolean>(false);

  // Skill search
  const [skillQuery, setSkillQuery] = useState<string>("");
  const [skillResults, setSkillResults] = useState<SkillSearchItem[]>([]);
  const [skillSearching, setSkillSearching] = useState<boolean>(false);
  const [skillSearchedOnce, setSkillSearchedOnce] = useState<boolean>(false);

  // Apply options & feedback
  const [optSyncMods, setOptSyncMods] = useState<boolean>(true);
  const [optBindIllust, setOptBindIllust] = useState<boolean>(true);
  const [optInjectBox, setOptInjectBox] = useState<boolean>(true);
  const [optInjectRlv2, setOptInjectRlv2] = useState<boolean>(true);
  const [applyBanner, setApplyBanner] = useState<{ tone: "ok" | "danger"; text: string } | null>(null);

  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dirtyRef = useRef<boolean>(false);
  const originalIdRef = useRef<string>("");
  const draftIdRef = useRef<string>("");
  const draftRevRef = useRef<number>(0);

  dirtyRef.current = dirty;
  originalIdRef.current = originalId;
  draftIdRef.current = draft.id;

  const invalidateCombo = useCallback((clearResult = false) => {
    comboSeqRef.current += 1;
    setComboValidating(false);
    if (clearResult) {
      setComboResult(null);
      setComboStale(false);
    } else {
      setComboStale(true);
    }
  }, []);

  useEffect(() => {
    setViewDirty("studio-char", dirty);
  }, [dirty, setViewDirty]);

  useEffect(() => {
    return () => setViewDirty("studio-char", false);
  }, [setViewDirty]);

  const deleteGuard = useMemo(() => {
    const curId = draft.id.trim();
    const canDelete = Boolean(originalId && !draft.builtin && curId === originalId);
    let title = `删除当前自制原型 (${originalId})`;
    if (draft.builtin) {
      title = "内置原型不可删除，可修改 ID 后另存";
    } else if (!originalId) {
      title = "未保存的原型草稿不可删除";
    } else if (curId !== originalId) {
      title = `ID 已修改（原持久化对象为 ${originalId}），恢复原 ID 后方可删除`;
    }
    return { canDelete, title };
  }, [draft.builtin, draft.id, originalId]);

  const modifiedStatCount = useMemo(
    () => STAT_FIELDS.filter((f) => Math.abs(draft.stats[f.key] - f.def) > 1e-6).length,
    [draft.stats],
  );

  // Resolve portrait URL & transform for current draft (explicit illust_png first, then char_map)
  const resolvedPortrait = useMemo(() => {
    const txMap = portraitIndex?.transforms ?? {};
    const charEntry = portraitIndex?.char_map?.[draft.base_char_id.trim()];

    if (draft.illust_png.trim()) {
      const fn = draft.illust_png.trim();
      const url = `/api/admin/illusts/file/${encodeURIComponent(fn)}`;
      const tx = txMap[fn] || txMap[`illust_${draft.base_char_id.trim()}_2`] || charEntry?.transform;
      return { url, label: fn, transform: tx };
    }
    if (charEntry) {
      const url = resolvePortraitUrl(charEntry);
      if (url) {
        return {
          url,
          label: charEntry.filename || draft.base_char_id,
          transform: charEntry.transform || txMap[charEntry.filename],
        };
      }
    }
    return null;
  }, [draft.illust_png, draft.base_char_id, portraitIndex]);

  useEffect(() => {
    setFailedPortraitUrl("");
  }, [resolvedPortrait?.url]);

  const loadIllusts = useCallback(
    async (silent = true) => {
      try {
        const [data, pIndex] = await Promise.all([
          api<any>("/api/admin/illusts/state"),
          getPortraitIndex().catch(() => null),
        ]);
        const files = data.files || data.images || data.illusts || [];
        setIllustList(
          files
            .map((f: any) => (typeof f === "string" ? f : String(f.filename || f.name || "")))
            .filter(Boolean),
        );
        if (pIndex) setPortraitIndex(pIndex);
      } catch (e: any) {
        if (!silent) toast(`加载立绘列表失败: ${e.message}`, "err");
      }
    },
    [toast],
  );

  const loadChars = useCallback(
    async (silent = false, selectId = "", forceReload = false, expectedRev?: number) => {
      setLoadingList(true);
      try {
        const data = await api<any>("/api/admin/studio/chars");
        const list: CharSummaryItem[] = Array.isArray(data)
          ? data
          : data.chars || data.items || [];
        setChars(list);

        if (expectedRev !== undefined && draftRevRef.current !== expectedRev) {
          return;
        }

        if (!selectId && dirtyRef.current) {
          if (!forceReload) return;
          if (!window.confirm("当前干员原型草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
            return;
          }
        }

        const wantedId = selectId || originalIdRef.current || draftIdRef.current || "";
        let chosen: any = list.find((c) => String(c.id) === String(wantedId)) || list[0] || null;
        if (chosen) {
          if (!chosen.stats && !chosen.stat_overrides) {
            try {
              const full = await api<any>(`/api/admin/studio/chars/${encodeURIComponent(chosen.id)}`);
              chosen = full.char || full;
            } catch {
              // Fallback
            }
          }
          if (expectedRev !== undefined && draftRevRef.current !== expectedRev) {
            return;
          }
          draftRevRef.current += 1;
          invalidateCombo(true);
          const cloned = cloneChar(chosen);
          setDraft(cloned);
          setOriginalId(cloned.id);
          setDirty(false);
        }
      } catch (e: any) {
        if (!silent) toast(`加载干员原型失败: ${e.message}`, "err");
      } finally {
        setLoadingList(false);
      }
    },
    [invalidateCombo, toast],
  );

  useEffect(() => {
    void loadChars(true);
    void loadIllusts(true);
  }, [refreshTick, loadChars, loadIllusts]);

  const runComboValidation = useCallback(
    async (targetDraft: CustomCharDraft, silent = false) => {
      const baseId = targetDraft.base_char_id.trim();
      if (!baseId) {
        if (!silent) toast("请先填写载体干员 ID (base_char_id)", "warn");
        return;
      }
      const reqDraftRev = draftRevRef.current;
      const reqSeq = ++comboSeqRef.current;
      setComboValidating(true);
      try {
        const res = await validateCharCombo({
          base_char_id: baseId,
          name: targetDraft.custom_name.trim() || targetDraft.id.trim(),
          skills: targetDraft.grafted_skills.map((s) => s.skill_id).filter(Boolean),
          stats: { ...targetDraft.stats },
        });
        if (reqSeq !== comboSeqRef.current || draftRevRef.current !== reqDraftRev) return;
        setComboResult(res);
        setComboStale(false);
        const effProf = res.effective_stats?.profession;
        if (typeof effProf === "string" && effProf.trim()) {
          setBaseProfession(effProf.trim());
        }
        if (!silent) {
          toast(
            res.valid
              ? `组合校验通过 · 强度评分 ${Math.round(res.power_score)} (${res.tier_label})`
              : `组合校验发现 ${res.errors.length} 项错误`,
            res.valid ? "ok" : "err",
          );
        }
      } catch (e: any) {
        if (reqSeq !== comboSeqRef.current || draftRevRef.current !== reqDraftRev) return;
        if (!silent) toast(`强度评估失败: ${e.message}`, "err");
      } finally {
        if (reqSeq === comboSeqRef.current) setComboValidating(false);
      }
    },
    [toast],
  );

  // Optional debounced auto-validation when toggled on
  useEffect(() => {
    if (!autoValidate || !draft.base_char_id.trim()) return;
    const timer = window.setTimeout(() => {
      void runComboValidation(draft, true);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [autoValidate, draft.base_char_id, draft.stats, draft.grafted_skills, draft.custom_name, runComboValidation]);

  const handleSelectChar = async (targetId: string) => {
    if (!targetId) return;
    if (dirty && String(targetId) !== String(originalId)) {
      if (!window.confirm("当前干员原型草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
        return;
      }
    }
    let found: any = chars.find((c) => String(c.id) === String(targetId));
    if (!found || (!found.stats && !found.stat_overrides)) {
      try {
        const full = await api<any>(`/api/admin/studio/chars/${encodeURIComponent(targetId)}`);
        found = full.char || full;
      } catch (e: any) {
        toast(`读取干员原型失败: ${e.message}`, "err");
        return;
      }
    }
    draftRevRef.current += 1;
    invalidateCombo(true);
    const cloned = cloneChar(found);
    setDraft(cloned);
    setOriginalId(cloned.id);
    setDirty(false);
    setApplyBanner(null);
  };

  const handleNewChar = () => {
    if (dirty && !window.confirm("当前原型有未保存修改，新建将覆盖草稿，是否继续？")) return;
    draftRevRef.current += 1;
    invalidateCombo(true);
    setDraft(createStarterChar());
    setOriginalId("");
    setDirty(true);
    setApplyBanner(null);
    toast("已新建自制干员原型草稿", "ok");
  };

  const handleSaveChar = async () => {
    const payload = buildCharPayload(draft);
    if (!payload.id) {
      toast("请填写原型 ID (id)", "err");
      return;
    }
    if (!payload.base_char_id) {
      toast("请填写或选择载体干员 ID (base_char_id)", "err");
      return;
    }
    const savedRev = draftRevRef.current;
    setSaving(true);
    try {
      const res = await api<any>("/api/admin/studio/chars", { method: "POST", body: payload });
      const savedId = String((res.char && res.char.id) || res.id || payload.id);
      setOriginalId(savedId);
      toast(`已保存干员原型: ${savedId}`, "ok");
      if (draftRevRef.current === savedRev) {
        setDirty(false);
        await loadChars(true, savedId, true, savedRev);
      } else {
        await loadChars(true, "", false, savedRev);
      }
    } catch (e: any) {
      toast(`保存干员原型失败: ${e.message}`, "err");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteChar = async () => {
    if (!originalId) {
      toast("当前干员原型草稿尚未保存，无法删除", "err");
      return;
    }
    if (draft.builtin) {
      toast("内置原型不可删除，可修改 ID 后另存", "err");
      return;
    }
    if (draft.id.trim() !== originalId) {
      toast(`ID 已被修改（原对象: ${originalId}），请先恢复原 ID 后再删除`, "err");
      return;
    }
    if (!window.confirm(`确定删除干员原型「${draft.custom_name || originalId}」吗？`)) return;
    try {
      await api(`/api/admin/studio/chars/${encodeURIComponent(originalId)}`, { method: "DELETE" });
      toast(`已删除干员原型: ${originalId}`, "ok");
      draftRevRef.current += 1;
      invalidateCombo(true);
      setOriginalId("");
      setDirty(false);
      await loadChars(true, "", true);
    } catch (e: any) {
      toast(`删除干员原型失败: ${e.message}`, "err");
    }
  };

  const handleExportChar = () => {
    const payload = buildCharPayload(draft);
    const filename = `${payload.id || "custom_char"}.akchar.json`;
    downloadJson(filename, payload);
    toast(`已导出 ${filename}`, "ok");
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      const parsed = JSON.parse(text || "{}");
      const cloned = cloneChar(parsed, { strictSkills: true });
      cloned.builtin = false;
      if (!cloned.id) cloned.id = `char_imp_${Date.now().toString(36).slice(-4)}`;
      draftRevRef.current += 1;
      invalidateCombo(true);
      setDraft(cloned);
      setOriginalId("");
      setDirty(true);
      toast(`已导入干员原型 ${cloned.custom_name || cloned.id}，记得点击「保存」`, "ok");
    } catch (e: any) {
      toast(`导入干员原型失败: ${e.message}`, "err");
    }
  };

  const handleSearchBaseOps = async () => {
    setBaseSearching(true);
    setBaseSearchedOnce(true);
    try {
      const data = await api<any>(`/api/admin/mods/operators${qp({ q: baseQuery.trim(), limit: 30 })}`);
      const ops = Array.isArray(data) ? data : data.operators || data.items || data.data || [];
      setBaseResults(
        ops.slice(0, 30).map((op: any) => ({
          char_id: String(op.char_id || op.charId || op.id || ""),
          name: String(op.name || op.char_id || ""),
          profession: String(op.profession || ""),
        })),
      );
    } catch (e: any) {
      toast(`检索载体干员失败: ${e.message}`, "err");
    } finally {
      setBaseSearching(false);
    }
  };

  const handleSearchSkills = async () => {
    setSkillSearching(true);
    setSkillSearchedOnce(true);
    try {
      const data = await api<any>(`/api/admin/studio/skills${qp({ q: skillQuery.trim(), limit: 40 })}`);
      const list = Array.isArray(data) ? data : data.skills || data.items || [];
      setSkillResults(
        list.slice(0, 40).map((sk: any) => ({
          skill_id: String(sk.skill_id || sk.skillId || sk.id || ""),
          name: String(sk.name || sk.skill_name || sk.skill_id || ""),
          char_id: String(sk.owner_char_id || sk.char_id || sk.owner_id || ""),
          char_name: String(sk.char_name || sk.owner_name || sk.owner_char_id || ""),
          desc: String(sk.desc || sk.description || ""),
        })),
      );
    } catch (e: any) {
      toast(`检索技能失败: ${e.message}`, "err");
    } finally {
      setSkillSearching(false);
    }
  };

  const handleAddSkill = (sk: SkillSearchItem) => {
    if (draft.grafted_skills.some((x) => x.skill_id === sk.skill_id)) {
      toast(`技能 ${sk.skill_id} 已在嫁接列表中`, "err");
      return;
    }
    if (draft.grafted_skills.length >= 3) {
      toast("最多嫁接 3 个技能，请先移除一个", "err");
      return;
    }
    draftRevRef.current += 1;
    invalidateCombo(false);
    setDraft((prev) => ({
      ...prev,
      grafted_skills: [
        ...prev.grafted_skills,
        {
          skill_id: sk.skill_id,
          name: sk.name || sk.skill_id,
          char_id: sk.char_id,
          char_name: sk.char_name,
        },
      ],
    }));
    setDirty(true);
    toast(`已添加嫁接技能: ${sk.name || sk.skill_id}`, "ok");
  };

  const handleApplyPrototype = async () => {
    const targetId = originalId || draft.id.trim();
    if (!targetId) {
      toast("请先选择或保存一个干员原型", "err");
      return;
    }
    if (!originalId || dirty || draft.id.trim() !== originalId) {
      if (
        !window.confirm(
          "当前干员原型存在未保存修改或尚未保存，应用将使用服务端已持久化版本。是否继续？",
        )
      ) {
        return;
      }
    }
    setApplying(true);
    try {
      const res = await api<any>(`/api/admin/studio/chars/${encodeURIComponent(targetId)}/apply`, {
        method: "POST",
        body: {
          player_id: playerId,
          sync_mods: optSyncMods,
          bind_illust: optBindIllust,
          inject_box: optInjectBox,
          inject_rlv2: optInjectRlv2,
        },
      });
      const actions = Array.isArray(res.actions) ? res.actions.join(" / ") : "";
      const flags: string[] = [];
      if (typeof res.illust_bound === "boolean") flags.push(`立绘绑定:${res.illust_bound ? "是" : "否"}`);
      if (typeof res.box_injected === "boolean") flags.push(`干员箱注入:${res.box_injected ? "是" : "否"}`);
      if (typeof res.rlv2_injected === "boolean") flags.push(`肉鸽注入:${res.rlv2_injected ? "是" : "否"}`);
      const baseText = res.message || actions || `已应用干员原型 ${draft.custom_name || targetId}`;
      const summaryText = flags.length ? `${baseText} (${flags.join(" · ")})` : baseText;
      setApplyBanner({ tone: "ok", text: `应用成功：${summaryText}` });
      toast(`已应用: ${summaryText}`, "ok");
    } catch (e: any) {
      setApplyBanner({ tone: "danger", text: `应用失败：${e.message}` });
      toast(`应用干员原型失败: ${e.message}`, "err");
    } finally {
      setApplying(false);
    }
  };

  const updateField = <K extends keyof CustomCharDraft>(key: K, val: CustomCharDraft[K]) => {
    draftRevRef.current += 1;
    if (key === "base_char_id" || key === "custom_name" || key === "id") {
      invalidateCombo(false);
    }
    setDraft((prev) => ({ ...prev, [key]: val }));
    setDirty(true);
  };

  const updateStat = (key: NumericStatKey, rawVal: number, cfg: StatFieldConfig) => {
    const clamped = Math.max(cfg.hardMin, Math.min(cfg.hardMax, rawVal));
    const val = cfg.isInt ? Math.round(clamped) : Number(clamped.toFixed(2));
    draftRevRef.current += 1;
    invalidateCombo(false);
    setDraft((prev) => ({ ...prev, stats: { ...prev.stats, [key]: val } }));
    setDirty(true);
  };

  const illustNotInList = Boolean(draft.illust_png && !illustList.includes(draft.illust_png));
  const showPortraitImg = Boolean(resolvedPortrait?.url && failedPortraitUrl !== resolvedPortrait.url);

  const effectiveStatEntries = useMemo(() => {
    if (!comboResult?.effective_stats) return [];
    return Object.entries(comboResult.effective_stats).filter(
      ([k, v]) => v !== null && v !== undefined && v !== "" && k !== "profession" && k !== "name",
    );
  }, [comboResult]);

  const clampedScore = Math.max(0, Math.min(999, Math.round(Number(comboResult?.power_score ?? 0))));
  const scorePct = Math.min(100, (clampedScore / 999) * 100);
  const comboTierMeta = comboResult
    ? tierToneFor(comboResult.tier_label, clampedScore)
    : null;

  return (
    <div className="flex flex-col gap-4 pb-6">
      <PageHeader
        code="STUDIO // S3 PROTOTYPE FOUNDRY"
        title="自定义干员工坊"
        subtitle="基于任意载体干员配置自定义名称、立绘、十维数值倍率与跨干员 3 技能嫁接 (.akchar.json)，支持组合强度评估与一键写入仓库/空降肉鸽队伍。"
        badge={
          <div className="flex items-center gap-1.5">
            <Badge tone={draft.builtin ? "amber" : "emerald"}>
              {draft.builtin ? "内置模板" : "自制原型"}
            </Badge>
            {dirty && <Badge tone="yellow">未保存</Badge>}
          </div>
        }
        actions={
          <div className="flex items-center gap-1.5 flex-wrap">
            <Select
              aria-label="选择自定义干员原型"
              compact
              value={originalId || draft.id}
              onChange={(e) => void handleSelectChar(e.target.value)}
              className="!w-[235px]"
            >
              {!chars.length && <option value="">(暂无干员原型)</option>}
              {chars.map((c) => {
                const isBuiltin = Boolean(c.builtin ?? c.is_builtin);
                const id = String(c.id || "");
                const nm = c.custom_name || c.name || id;
                return (
                  <option key={id} value={id}>
                    {`${isBuiltin ? "[内置]" : "[自制]"} ${nm} (${id})`}
                  </option>
                );
              })}
              {!originalId && draft.id && (
                <option value={draft.id}>{`[草稿] ${draft.custom_name || draft.id}`}</option>
              )}
            </Select>
            <Button variant="secondary" size="sm" onClick={handleNewChar}>
              <FilePlus2 size={12} />
              新建
            </Button>
            <Button variant="cyan" size="sm" loading={saving} onClick={() => void handleSaveChar()}>
              <Save size={12} />
              保存
            </Button>
            <Button
              variant="danger"
              size="sm"
              disabled={!deleteGuard.canDelete}
              title={deleteGuard.title}
              onClick={() => void handleDeleteChar()}
            >
              <Trash2 size={12} />
            </Button>
            <Button variant="ghost" size="sm" onClick={handleExportChar}>
              <Download size={12} />
              导出
            </Button>
            <Button variant="ghost" size="sm" onClick={() => importInputRef.current?.click()}>
              <Upload size={12} />
              导入
            </Button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                void handleImportFile(e.target.files?.[0] || null);
                e.target.value = "";
              }}
            />
            <Button
              variant="ghost"
              size="sm"
              loading={loadingList}
              onClick={() => void loadChars(false, "", true)}
              title="刷新干员原型"
            >
              <RefreshCw size={12} />
            </Button>
          </div>
        }
      />

      {/* Prototype Identity Strip with Local Portrait Thumbnail (Ext 4b) */}
      <div className="ak-panel ak-reticle px-4 py-3 flex items-center justify-between gap-4 flex-wrap border-l-[3px] border-l-[var(--accent-yellow)]">
        <div className="flex items-center gap-3.5 min-w-0">
          {showPortraitImg && resolvedPortrait ? (
            <div className="relative w-14 h-14 shrink-0 overflow-hidden bg-[var(--bg-inset)] border border-[var(--accent-cyan-border)] rounded-[2px]">
              <img
                src={resolvedPortrait.url}
                alt={draft.custom_name || draft.base_char_id}
                onError={() => setFailedPortraitUrl(resolvedPortrait.url)}
                className="w-full h-full object-cover"
                style={buildAvatarTransformStyle(resolvedPortrait.transform)}
              />
              <span className="absolute bottom-0 inset-x-0 bg-[var(--bg-panel)]/85 text-center ak-mono text-[8px] leading-tight text-[var(--accent-cyan)] py-[1px]">
                本地立绘
              </span>
            </div>
          ) : (
            <div
              className="w-14 h-14 shrink-0 flex flex-col items-center justify-center gap-1 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] text-[var(--text-primary)]"
              title={`载体干员: ${draft.base_char_id || "--"}`}
            >
              <OperatorClassIcon profession={baseProfession} size={22} />
              <span className="ak-mono text-[8.5px] text-[var(--text-dim)] leading-none">
                PROTOTYPE
              </span>
            </div>
          )}

          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[16px] font-bold text-[var(--text-primary)]">
                {draft.custom_name || draft.id || "未命名原型"}
              </span>
              {draft.title && <Badge tone="neutral">{draft.title}</Badge>}
              <span className="ak-mono text-[11px] text-[var(--accent-cyan)]">
                BASE: {draft.base_char_id || "--"}
              </span>
            </div>
            <div className="text-[12px] text-[var(--text-muted)] mt-0.5 truncate max-w-2xl">
              {draft.desc || "填写设定说明、自定义属性与跨干员技能嫁接方案"}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap ak-mono text-[11px]">
          <Badge tone={modifiedStatCount > 0 ? "yellow" : "neutral"}>
            属性覆盖 {modifiedStatCount}/10
          </Badge>
          <Badge tone={draft.grafted_skills.length > 0 ? "cyan" : "neutral"}>
            嫁接技能 {draft.grafted_skills.length}/3
          </Badge>
          <Badge tone={showPortraitImg ? "emerald" : "neutral"}>
            <ImageIcon size={10} />
            {draft.illust_png || (showPortraitImg ? resolvedPortrait?.label : "原版立绘")}
          </Badge>
        </div>
      </div>

      {/* Main 2-Column Configuration Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Left: Identity & Base Carrier */}
        <Panel title="身份与载体设定" code="IDENTITY & CARRIER" bodyClassName="flex flex-col gap-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="原型 ID (id)" htmlFor="studio-char-id">
              <Input
                id="studio-char-id"
                mono
                value={draft.id}
                onChange={(e) => updateField("id", e.target.value)}
                placeholder="custom_amiya_alt"
              />
            </Field>
            <Field label="自定义名称 (custom_name)" htmlFor="studio-char-name">
              <Input
                id="studio-char-name"
                value={draft.custom_name}
                onChange={(e) => updateField("custom_name", e.target.value)}
                placeholder="如：过载暴躁铁皮"
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="干员称号 (title)" htmlFor="studio-char-title">
              <Input
                id="studio-char-title"
                value={draft.title}
                onChange={(e) => updateField("title", e.target.value)}
                placeholder="如：战术验证机"
              />
            </Field>
            <Field label="自定义立绘 (illust_png)" htmlFor="studio-char-illust">
              <div className="flex items-center gap-1.5">
                <Select
                  id="studio-char-illust"
                  mono
                  value={draft.illust_png}
                  onChange={(e) => updateField("illust_png", e.target.value)}
                >
                  <option value="">(不绑定立绘)</option>
                  {illustList.map((fn) => (
                    <option key={fn} value={fn}>
                      {fn}
                    </option>
                  ))}
                  {illustNotInList && (
                    <option value={draft.illust_png}>{`${draft.illust_png} (当前值)`}</option>
                  )}
                </Select>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => void loadIllusts(false)}
                  title="刷新立绘文件列表"
                >
                  <RefreshCw size={12} />
                </Button>
              </div>
            </Field>
          </div>

          <Field label="设定说明 (desc)" htmlFor="studio-char-desc">
            <Input
              id="studio-char-desc"
              value={draft.desc}
              onChange={(e) => updateField("desc", e.target.value)}
              placeholder="简介、玩法定位或实验说明"
            />
          </Field>

          <Field label="载体干员 ID (base_char_id)" hint="必填" htmlFor="studio-char-base-id">
            <Input
              id="studio-char-base-id"
              mono
              value={draft.base_char_id}
              onChange={(e) => updateField("base_char_id", e.target.value)}
              placeholder="如：char_002_amiya"
            />
          </Field>

          {/* Base Operator Search */}
          <div className="flex flex-col gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
            <div className="flex gap-1.5">
              <Input
                compact
                value={baseQuery}
                onChange={(e) => setBaseQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSearchBaseOps();
                }}
                placeholder="搜索干员名或 char_id（如 暴躁铁皮 / 史尔特尔 / amiya）..."
              />
              <Button
                variant="secondary"
                size="sm"
                loading={baseSearching}
                onClick={() => void handleSearchBaseOps()}
              >
                <Search size={12} />
                查干员
              </Button>
            </div>
            <div className="max-h-[175px] overflow-y-auto ak-scroll border border-[var(--border-default)] bg-[var(--bg-inset)] rounded-[2px] divide-y divide-[var(--border-subtle)]">
              {baseResults.length > 0 ? (
                baseResults.map((op) => (
                  <button
                    key={op.char_id}
                    type="button"
                    onClick={() => {
                      updateField("base_char_id", op.char_id);
                      if (op.profession) setBaseProfession(op.profession);
                      toast(`已绑定载体干员: ${op.name} (${op.char_id})`, "ok");
                    }}
                    className="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <OperatorClassIcon profession={op.profession} size={14} boxed />
                      <span className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                        {op.name}
                      </span>
                    </span>
                    <span className="ak-mono text-[10.5px] text-[var(--text-dim)] shrink-0">
                      {op.char_id}
                    </span>
                  </button>
                ))
              ) : (
                <div className="px-3 py-4 text-center text-[11.5px] text-[var(--text-dim)]">
                  {baseSearchedOnce ? "未找到匹配干员" : "输入关键词或点击「查干员」检索载体干员"}
                </div>
              )}
            </div>
          </div>
        </Panel>

        {/* Right: 10-Axis Stat Sliders */}
        <Panel
          title="属性覆盖参数"
          code="STATS OVERRIDE"
          actions={
            <div className="flex items-center gap-2.5 flex-wrap">
              <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                <ToggleSwitch
                  checked={draft.stats.enabled}
                  accent="cyan"
                  ariaLabel="启用数值覆盖"
                  onChange={(next) => {
                    draftRevRef.current += 1;
                    invalidateCombo(false);
                    setDraft((prev) => ({ ...prev, stats: { ...prev.stats, enabled: next } }));
                    setDirty(true);
                  }}
                />
                <span>{draft.stats.enabled ? "已启用覆盖" : "覆盖已暂停"}</span>
              </label>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  draftRevRef.current += 1;
                  invalidateCombo(false);
                  setDraft((prev) => ({
                    ...prev,
                    stats: {
                      ...DEFAULT_STATS,
                      enabled: prev.stats.enabled,
                      note: prev.stats.note,
                    },
                  }));
                  setDirty(true);
                  toast("已恢复默认属性参数", "ok");
                }}
              >
                <RotateCcw size={11} />
                恢复默认
              </Button>
            </div>
          }
          bodyClassName="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-3"
        >
          {STAT_FIELDS.map((f) => {
            const val = draft.stats[f.key];
            const isModified = Math.abs(val - f.def) > 1e-6;
            const sliderVal = Math.max(f.sliderMin, Math.min(f.sliderMax, val));
            return (
              <div
                key={f.key}
                className={`p-2.5 rounded-[2px] border transition-colors ${
                  isModified
                    ? "bg-[var(--bg-elevated)] border-[var(--accent-cyan-border)]"
                    : "bg-[var(--bg-inset)]/55 border-[var(--border-subtle)]"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    {f.label}
                  </span>
                  <Input
                    type="number"
                    mono
                    compact
                    step={f.step}
                    min={f.hardMin}
                    max={f.hardMax}
                    value={val}
                    onChange={(e) => updateStat(f.key, safeNum(e.target.value, f.def), f)}
                    className="!w-[74px] !h-[24px] text-right !text-[11.5px]"
                  />
                </div>
                <RangeSlider
                  value={sliderVal}
                  min={f.sliderMin}
                  max={f.sliderMax}
                  step={f.step}
                  unit={f.unit}
                  presets={f.presets}
                  onChange={(nextVal) => updateStat(f.key, nextVal, f)}
                />
              </div>
            );
          })}
        </Panel>
      </div>

      {/* Cross-Operator Skill Grafting (Max 3 Slots) */}
      <Panel
        title="跨干员技能嫁接"
        code={`GRAFTING · ${draft.grafted_skills.length} / 3`}
        subtitle="支持从任意干员技能库嫁接最多 3 个技能到当前原型"
        accent="cyan"
        bodyClassName="flex flex-col gap-3"
      >
        {/* 3 Visual Skill Slots */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {[0, 1, 2].map((slotIdx) => {
            const sk = draft.grafted_skills[slotIdx];
            if (!sk) {
              return (
                <div
                  key={slotIdx}
                  className="p-3 border border-dashed border-[var(--border-default)] bg-[var(--bg-inset)]/45 rounded-[2px] flex items-center justify-between text-[11.5px] text-[var(--text-dim)]"
                >
                  <span className="ak-mono">SKILL SLOT 0{slotIdx + 1}</span>
                  <span>空槽位</span>
                </div>
              );
            }
            return (
              <div
                key={`${sk.skill_id}-${slotIdx}`}
                className="relative p-3 pl-3.5 bg-[var(--bg-elevated)] border border-[var(--accent-cyan-border)] rounded-[2px] flex items-start justify-between gap-2"
              >
                <div className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--accent-cyan)]" />
                <div className="min-w-0">
                  <div className="ak-mono text-[9.5px] text-[var(--accent-cyan)]">
                    SLOT 0{slotIdx + 1}
                  </div>
                  <div className="text-[13px] font-semibold text-[var(--text-primary)] truncate mt-0.5">
                    {sk.name || sk.skill_id}
                  </div>
                  <div className="ak-mono text-[10.5px] text-[var(--text-muted)] truncate mt-0.5">
                    {sk.char_name ? `${sk.char_name} · ` : ""}
                    {sk.skill_id}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    draftRevRef.current += 1;
                    invalidateCombo(false);
                    setDraft((prev) => ({
                      ...prev,
                      grafted_skills: prev.grafted_skills.filter((_, idx) => idx !== slotIdx),
                    }));
                    setDirty(true);
                  }}
                  title="移除此技能"
                  className="p-1 text-[var(--text-dim)] hover:text-[var(--accent-crimson)] cursor-pointer shrink-0"
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>

        {/* Skill Search Box */}
        <div className="flex gap-1.5">
          <Input
            compact
            value={skillQuery}
            onChange={(e) => setSkillQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSearchSkills();
            }}
            placeholder="搜索技能名 / skill_id / 所属干员名（如 真银斩 / 黄昏 / skchr_）..."
          />
          <Button
            variant="secondary"
            size="sm"
            loading={skillSearching}
            onClick={() => void handleSearchSkills()}
          >
            <Sparkles size={12} />
            查技能
          </Button>
        </div>

        <div className="max-h-[190px] overflow-y-auto ak-scroll border border-[var(--border-default)] bg-[var(--bg-inset)] rounded-[2px] divide-y divide-[var(--border-subtle)]">
          {skillResults.length > 0 ? (
            skillResults.map((sk) => {
              const alreadyAdded = draft.grafted_skills.some((x) => x.skill_id === sk.skill_id);
              return (
                <button
                  key={sk.skill_id}
                  type="button"
                  disabled={alreadyAdded}
                  title={sk.desc}
                  onClick={() => handleAddSkill(sk)}
                  className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <div className="min-w-0">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                      {sk.name}
                    </span>
                    {sk.char_name && (
                      <span className="text-[11px] text-[var(--text-muted)] ml-2">
                        {sk.char_name}
                      </span>
                    )}
                    {sk.desc && (
                      <div className="text-[11px] text-[var(--text-dim)] truncate mt-0.5 max-w-2xl">
                        {sk.desc}
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">
                      {sk.skill_id}
                    </span>
                    {alreadyAdded && <Badge tone="emerald">已添加</Badge>}
                  </div>
                </button>
              );
            })
          ) : (
            <div className="px-3 py-5 text-center text-[11.5px] text-[var(--text-dim)]">
              {skillSearchedOnce
                ? "未找到匹配技能"
                : "输入关键词或点击「查技能」检索可嫁接技能"}
            </div>
          )}
        </div>
      </Panel>

      {/* Ext 4c: Skill & Stat Combo Strength Validator */}
      <Panel
        title="技能与数值组合强度评估器 (Combo Validator)"
        code="COMBO VALIDATOR"
        subtitle="实时校验载体干员与嫁接技能合法性、估算最终属性与综合强度评级"
        accent="emerald"
        actions={
          <div className="flex items-center gap-2.5 flex-wrap">
            <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)] cursor-pointer">
              <ToggleSwitch
                checked={autoValidate}
                accent="cyan"
                onChange={setAutoValidate}
                ariaLabel="修改参数时自动评估强度"
              />
              <span>自动评估</span>
            </label>
            <Button
              variant="cyan"
              size="sm"
              loading={comboValidating}
              onClick={() => void runComboValidation(draft, false)}
            >
              <ShieldCheck size={13} />
              校验当前组合 & 评估强度
            </Button>
          </div>
        }
        bodyClassName="flex flex-col gap-3"
      >
        {!comboResult ? (
          <div className="px-4 py-6 text-center border border-dashed border-[var(--border-default)] bg-[var(--bg-inset)]/55 rounded-[2px] flex flex-col items-center gap-2">
            <Gauge size={22} className="text-[var(--text-dim)]" />
            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
              尚未运行组合强度评估
            </div>
            <div className="text-[11.5px] text-[var(--text-muted)] max-w-lg">
              点击右上角「校验当前组合 &amp; 评估强度」检查载体干员、十维数值倍率与嫁接技能的合法性，预览 SP 回转与综合战力评分 (0~999)。
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            {/* Top Status + Power Score Gauge */}
            <div className="grid grid-cols-1 lg:grid-cols-[260px_minmax(0,1fr)] gap-3 items-stretch">
              <div className="p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col justify-between gap-2">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <Badge tone={comboResult.valid ? "emerald" : "crimson"}>
                    {comboResult.valid ? (
                      <CheckCircle2 size={10} />
                    ) : (
                      <AlertTriangle size={10} />
                    )}
                    {comboResult.valid ? "组合有效 · VALID" : "组合非法 · ERROR"}
                  </Badge>
                  {comboTierMeta && (
                    <Badge tone={comboTierMeta.badge}>{comboResult.tier_label}</Badge>
                  )}
                  {comboStale && <Badge tone="yellow">参数已变 · 待重评</Badge>}
                </div>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)]">综合强度评分</span>
                  <div className="ak-mono">
                    <span className="text-[24px] font-bold text-[var(--text-primary)]">
                      {clampedScore}
                    </span>
                    <span className="text-[11px] text-[var(--text-dim)]"> / 999</span>
                  </div>
                </div>
              </div>

              <div className="p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col justify-center gap-2">
                <div className="flex items-center justify-between text-[11px] ak-mono text-[var(--text-muted)]">
                  <span>POWER SCORE GAUGE</span>
                  <span>
                    0 ─── 标准均衡 ─── 300 ─── 高难特化 ─── 550 ─── 破格超模 ─── 800 ─── 失控
                  </span>
                </div>
                <div className="relative h-4 w-full bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[1px] overflow-hidden">
                  <div
                    className="h-full transition-all duration-300"
                    style={{
                      width: `${scorePct.toFixed(1)}%`,
                      backgroundColor: comboTierMeta?.barColor || "var(--accent-cyan)",
                    }}
                  />
                  {/* Threshold tick lines */}
                  <span className="absolute top-0 bottom-0 left-[30%] w-[1px] bg-[var(--bg-panel)]/70" />
                  <span className="absolute top-0 bottom-0 left-[55%] w-[1px] bg-[var(--bg-panel)]/70" />
                  <span className="absolute top-0 bottom-0 left-[80%] w-[1px] bg-[var(--bg-panel)]/70" />
                </div>
                <div className="flex items-center justify-between ak-mono text-[10px] text-[var(--text-dim)]">
                  <span>0</span>
                  <span>300</span>
                  <span>550</span>
                  <span>800</span>
                  <span>999</span>
                </div>
              </div>
            </div>

            {/* Effective Stats Summary */}
            {effectiveStatEntries.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  生效属性预估 (Effective Stats)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                  {effectiveStatEntries.map(([k, v]) => (
                    <div
                      key={k}
                      className="px-2.5 py-2 bg-[var(--bg-inset)]/70 border border-[var(--border-subtle)] rounded-[2px]"
                    >
                      <div className="text-[10px] text-[var(--text-dim)] truncate">
                        {EFFECTIVE_STAT_LABELS[k] || k}
                      </div>
                      <div className="ak-mono text-[13px] font-bold text-[var(--text-primary)] mt-0.5 truncate">
                        {typeof v === "number"
                          ? Number.isInteger(v)
                            ? String(v)
                            : fmtNum(v, 2)
                          : String(v)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Skill Preview Chips */}
            {comboResult.skill_previews.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11.5px] font-semibold text-[var(--text-secondary)]">
                  技能回转预览 (Skill Previews)
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                  {comboResult.skill_previews.map((sp, idx) => {
                    const effSp = sp.effective_sp_cost ?? sp.sp_cost;
                    const effInit = sp.effective_init_sp ?? sp.init_sp;
                    return (
                      <div
                        key={`${sp.skill_id}-${idx}`}
                        className={`p-2.5 bg-[var(--bg-elevated)] border rounded-[2px] space-y-1 ${
                          sp.valid === false
                            ? "border-[var(--accent-crimson-border)]"
                            : "border-[var(--accent-cyan-border)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                            {sp.name || sp.skill_id}
                          </span>
                          <Badge tone={sp.valid === false ? "crimson" : "cyan"}>
                            {sp.valid === false ? "无效" : `S${idx + 1}`}
                          </Badge>
                        </div>
                        <div className="ak-mono text-[10px] text-[var(--text-dim)] truncate">
                          {sp.owner_name ? `${sp.owner_name} · ` : ""}
                          {sp.skill_id}
                        </div>
                        <div className="flex items-center gap-2.5 flex-wrap ak-mono text-[10.5px] pt-1 border-t border-[var(--border-subtle)] text-[var(--text-secondary)]">
                          <span>
                            SP消耗:{" "}
                            <strong className="text-[var(--accent-yellow)]">
                              {effSp !== undefined ? fmtNum(effSp, 0) : "--"}
                            </strong>
                          </span>
                          {effInit !== undefined && (
                            <span>初始: {fmtNum(effInit, 0)}</span>
                          )}
                          <span>
                            持续:{" "}
                            {sp.duration !== undefined
                              ? sp.duration > 0
                                ? `${fmtNum(sp.duration, 1)}s`
                                : "瞬发/永续"
                              : "--"}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Warnings & Errors Callouts */}
            {(comboResult.errors.length > 0 || comboResult.warnings.length > 0) && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {comboResult.errors.length > 0 && (
                  <div className="p-3 rounded-[2px] border bg-[var(--accent-crimson-soft)] border-[var(--accent-crimson-border)] space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--accent-crimson)]">
                      <AlertTriangle size={13} />
                      <span>阻断错误 ({comboResult.errors.length})</span>
                    </div>
                    <ul className="m-0 pl-4 text-[11.5px] text-[var(--text-primary)] space-y-1 ak-mono">
                      {comboResult.errors.map((err, i) => (
                        <li key={i}>{err}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {comboResult.warnings.length > 0 && (
                  <div className="p-3 rounded-[2px] border bg-[var(--accent-amber-soft)] border-[var(--accent-amber-border)] space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--accent-amber)]">
                      <AlertTriangle size={13} />
                      <span>平衡性警告 ({comboResult.warnings.length})</span>
                    </div>
                    <ul className="m-0 pl-4 text-[11.5px] text-[var(--text-primary)] space-y-1 ak-mono">
                      {comboResult.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Panel>

      {/* 1-Click Apply Bar */}
      <Panel title="一键部署到存档与对局" code="APPLY PIPELINE" accent="yellow">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 flex-1 min-w-[260px]">
            {[
              { label: "同步数值魔改", hint: "sync_mods", val: optSyncMods, set: setOptSyncMods },
              { label: "绑定立绘并热重载", hint: "bind_illust", val: optBindIllust, set: setOptBindIllust },
              { label: "写入干员仓库", hint: "inject_box", val: optInjectBox, set: setOptInjectBox },
              { label: "空降当前肉鸽队", hint: "inject_rlv2", val: optInjectRlv2, set: setOptInjectRlv2 },
            ].map((opt) => (
              <div
                key={opt.hint}
                className="flex items-center justify-between gap-2 px-3 py-2 bg-[var(--bg-inset)]/70 border border-[var(--border-default)] rounded-[2px]"
              >
                <div className="min-w-0">
                  <div className="text-[12px] font-medium text-[var(--text-primary)] truncate">
                    {opt.label}
                  </div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">{opt.hint}</div>
                </div>
                <ToggleSwitch
                  checked={opt.val}
                  onChange={opt.set}
                  accent="yellow"
                  ariaLabel={opt.label}
                />
              </div>
            ))}
          </div>

          <Button
            variant="primary"
            size="md"
            chamfer
            loading={applying}
            onClick={() => void handleApplyPrototype()}
          >
            <Play size={13} />
            一键应用干员原型
          </Button>
        </div>

        {applyBanner && (
          <Banner tone={applyBanner.tone} className="mt-3">
            {applyBanner.text}
          </Banner>
        )}
      </Panel>
    </div>
  );
}
