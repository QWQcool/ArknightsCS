import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowRight,
  Clock,
  Edit3,
  History,
  Plus,
  RefreshCw,
  Save,
  Sparkles,
  Trash2,
  Workflow,
  Zap,
} from "lucide-react";
import { fmtTime, safeNum } from "../../api/client";
import {
  THEME_LABELS,
  createDirectorTriggerFromTemplate,
  deleteDirectorTrigger,
  fireDirectorTrigger,
  listDirectorTriggers,
  saveDirectorTrigger,
  toggleDirectorTrigger,
  type DirectorEndingOption,
  type DirectorTriggerAction,
  type DirectorTriggerActionKind,
  type DirectorTriggerEvent,
  type DirectorTriggerLogEntry,
  type DirectorTriggerRule,
  type StoryPickerItem,
} from "../../api/directorApi";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  Panel,
  Select,
  ToggleSwitch,
} from "../../components";
import { useApp } from "../../store/appStore";
import { STUDIO_NODE_TYPE_LIST } from "./mapTypes";

const EVENT_LABELS: Record<string, string> = {
  run_start: "开局踏入首层 (run_start)",
  enter_zone: "踏入新楼层 (enter_zone)",
  battle_win: "战斗凯旋结算 (battle_win)",
  node_complete: "非战斗节点完成 (node_complete)",
  manual_fire: "Web GM 手动试触发",
};

const ACTION_KIND_LABELS: Record<DirectorTriggerActionKind, string> = {
  grant_rewards: "发放资源 / 藏品 / 招募券 (grant_rewards)",
  trigger_story: "激活 S3 自制剧情包 (trigger_story)",
  apply_zone_preset: "自动编排指定层预设拓扑 (apply_zone_preset)",
  splice_shortcut: "热插拔隐藏支线捷径 (splice_shortcut)",
  set_ending: "切换本局目标结局 (set_ending)",
  banner_note: "导演剧本播报提示 (banner_note)",
};

const PRESET_KEY_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "official_boon_garden", label: "奇遇福利花园 (official_boon_garden)" },
  { id: "official_trade_haven", label: "商贸奇遇休整线 (official_trade_haven)" },
  { id: "official_diamond", label: "经典菱形双路 (official_diamond)" },
  { id: "official_wide_explore", label: "三线宽域探索 (official_wide_explore)" },
  { id: "official_elite_gauntlet", label: "高危精英走廊 (official_elite_gauntlet)" },
  { id: "official_boss_express", label: "速通直击 Boss 线 (official_boss_express)" },
];

function summarizeWhen(rule: DirectorTriggerRule): string {
  const w = rule.when;
  const parts: string[] = [EVENT_LABELS[w.event] || w.event];
  if (w.zone != null) parts.push(`第 ${w.zone} 层`);
  if (w.node_type) parts.push(`节点=${w.node_type}`);
  if (w.stage_id) parts.push(`关卡=${w.stage_id}`);
  if (w.min_gold != null) parts.push(`锭≥${w.min_gold}`);
  if (w.min_hope != null) parts.push(`希望≥${w.min_hope}`);
  if (w.has_relic) parts.push(`持藏品:${w.has_relic}`);
  if (w.missing_relic) parts.push(`缺藏品:${w.missing_relic}`);
  return parts.join(" · ");
}

function summarizeAction(act: DirectorTriggerAction): string {
  if (act.kind === "grant_rewards") {
    const items: string[] = [];
    if (act.gold) items.push(`锭${act.gold > 0 ? "+" : ""}${act.gold}`);
    if (act.hope) items.push(`希望${act.hope > 0 ? "+" : ""}${act.hope}`);
    if (act.hp) items.push(`生命${act.hp > 0 ? "+" : ""}${act.hp}`);
    if (act.shield) items.push(`盾${act.shield > 0 ? "+" : ""}${act.shield}`);
    if (act.relics?.length) items.push(`藏品×${act.relics.length}`);
    if (act.tickets?.length) items.push(`券×${act.tickets.length}`);
    return `奖励(${items.join("/") || "无"})`;
  }
  if (act.kind === "trigger_story") {
    return `触发剧情(${act.story_pack_id || "--"})`;
  }
  if (act.kind === "apply_zone_preset") {
    return `重编第 ${act.target_zone ?? 2} 层(${act.preset_key || "official_diamond"})`;
  }
  if (act.kind === "splice_shortcut") {
    return `热插捷径(${act.template || "boss_shortcut"}${act.clear_run_on_win ? "·打完即通" : ""})`;
  }
  if (act.kind === "set_ending") {
    return `切结局(${act.ending_id || "--"})`;
  }
  return `播报「${act.text || ""}」`;
}

function makeDefaultAction(kind: DirectorTriggerActionKind): DirectorTriggerAction {
  switch (kind) {
    case "grant_rewards":
      return { kind: "grant_rewards", gold: 15, hope: 4, hp: 0, shield: 0, relics: [], tickets: [] };
    case "trigger_story":
      return { kind: "trigger_story", story_pack_id: "" };
    case "apply_zone_preset":
      return {
        kind: "apply_zone_preset",
        target_zone: 3,
        preset_key: "official_boon_garden",
        boss_stage_id: "",
        ending_id: "",
      };
    case "splice_shortcut":
      return {
        kind: "splice_shortcut",
        template: "boss_shortcut",
        clear_run_on_win: true,
        bonus_gold: 20,
        bonus_hope: 6,
      };
    case "set_ending":
      return { kind: "set_ending", ending_id: "" };
    case "banner_note":
      return { kind: "banner_note", text: "导演剧本已生效！" };
  }
}

function makeBlankRuleDraft(): DirectorTriggerRule {
  const slug = `trg_custom_${Date.now().toString(36).slice(-6)}`;
  return {
    id: slug,
    name: "自定义条件剧本触发器",
    enabled: true,
    theme: "",
    once_per_run: true,
    description: "",
    when: {
      event: "enter_zone",
      zone: 2,
      stage_id: "",
      node_type: "",
      has_relic: "",
      missing_relic: "",
      min_gold: null,
      min_hope: null,
    },
    then: [
      { kind: "grant_rewards", gold: 15, hope: 4 },
      { kind: "banner_note", text: "导演剧本触发：空投补给已送达！" },
    ],
  };
}

export interface DirectorTriggersPanelProps {
  playerId: string;
  refreshTick: number;
  liveActive: boolean;
  liveTheme?: string;
  liveTriggerLog?: DirectorTriggerLogEntry[];
  liveFiredTriggers?: string[];
  stories: StoryPickerItem[];
  endings: DirectorEndingOption[];
  onFired?: () => void;
}

export const DirectorTriggersPanel: React.FC<DirectorTriggersPanelProps> = ({
  playerId,
  refreshTick,
  liveActive,
  liveTriggerLog,
  liveFiredTriggers,
  stories,
  endings,
  onFired,
}) => {
  const { toast } = useApp();

  const [rules, setRules] = useState<DirectorTriggerRule[]>([]);
  const [templates, setTemplates] = useState<DirectorTriggerRule[]>([]);
  const [apiTriggerLog, setApiTriggerLog] = useState<DirectorTriggerLogEntry[]>([]);
  const [apiFiredIds, setApiFiredIds] = useState<string[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [busyKey, setBusyKey] = useState<string>("");

  // Editor Modal State
  const [editorOpen, setEditorOpen] = useState<boolean>(false);
  const [isCreatingNew, setIsCreatingNew] = useState<boolean>(true);
  const [draft, setDraft] = useState<DirectorTriggerRule>(() => makeBlankRuleDraft());

  const loadTriggers = useCallback(
    async (silent = true) => {
      setLoading(true);
      try {
        const res = await listDirectorTriggers(playerId || undefined);
        setRules(res.rules);
        setTemplates(res.templates);
        setApiTriggerLog(res.trigger_log);
        setApiFiredIds(res.fired_triggers);
      } catch (e: any) {
        if (!silent) toast(`读取剧本触发器失败: ${e.message}`, "err");
      } finally {
        setLoading(false);
      }
    },
    [playerId, toast],
  );

  useEffect(() => {
    void loadTriggers(true);
  }, [loadTriggers, refreshTick]);

  const effectiveLog = useMemo(() => {
    const src =
      liveActive && Array.isArray(liveTriggerLog) && liveTriggerLog.length >= apiTriggerLog.length
        ? liveTriggerLog
        : apiTriggerLog;
    return [...src].reverse();
  }, [liveActive, liveTriggerLog, apiTriggerLog]);

  const firedSet = useMemo(() => {
    const s = new Set<string>(apiFiredIds);
    if (liveActive && Array.isArray(liveFiredTriggers)) {
      liveFiredTriggers.forEach((id) => s.add(id));
    }
    return s;
  }, [liveActive, liveFiredTriggers, apiFiredIds]);

  const handleInstantiateTemplate = async (templateId: string) => {
    setBusyKey(`tpl-${templateId}`);
    try {
      const res = await createDirectorTriggerFromTemplate(templateId);
      setRules(res.rules);
      toast(`已一键载入剧本规则「${res.rule.name}」`, "ok");
    } catch (e: any) {
      toast(`载入模板失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleToggleRule = async (ruleId: string, enabled: boolean) => {
    setBusyKey(`toggle-${ruleId}`);
    try {
      const res = await toggleDirectorTrigger(ruleId, enabled);
      setRules(res.rules);
      toast(enabled ? "已启用剧本触发器" : "已停用剧本触发器", "ok");
    } catch (e: any) {
      toast(`切换触发器状态失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleDeleteRule = async (rule: DirectorTriggerRule) => {
    if (!window.confirm(`确定删除条件剧本触发器「${rule.name} (${rule.id})」吗？`)) return;
    setBusyKey(`del-${rule.id}`);
    try {
      const res = await deleteDirectorTrigger(rule.id);
      setRules(res.rules);
      toast(`已删除触发器「${rule.name}」`, "ok");
    } catch (e: any) {
      toast(`删除触发器失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleFireNow = async (rule: DirectorTriggerRule) => {
    if (!liveActive) {
      toast("当前无进行中的肉鸽对局，进入对局后即可一键试触发", "warn");
      return;
    }
    setBusyKey(`fire-${rule.id}`);
    try {
      const res = await fireDirectorTrigger(rule.id, playerId || undefined, true);
      setApiTriggerLog(res.trigger_log);
      setApiFiredIds(res.fired_triggers);
      toast(
        `⚡ 已试触发「${rule.name}」${res.entry?.summary ? ` · ${res.entry.summary}` : ""}`,
        "ok",
      );
      onFired?.();
    } catch (e: any) {
      toast(`试触发失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const openCreateModal = () => {
    setIsCreatingNew(true);
    setDraft(makeBlankRuleDraft());
    setEditorOpen(true);
  };

  const openEditModal = (rule: DirectorTriggerRule) => {
    setIsCreatingNew(false);
    setDraft({
      ...rule,
      when: { ...rule.when },
      then: rule.then.map((a) => ({
        ...a,
        relics: a.relics ? [...a.relics] : undefined,
        tickets: a.tickets ? [...a.tickets] : undefined,
      })),
    });
    setEditorOpen(true);
  };

  const updateActionAt = (index: number, patch: Partial<DirectorTriggerAction>) => {
    setDraft((prev) => ({
      ...prev,
      then: prev.then.map((act, idx) => (idx === index ? { ...act, ...patch } : act)),
    }));
  };

  const replaceActionKindAt = (index: number, nextKind: DirectorTriggerActionKind) => {
    const defAct = makeDefaultAction(nextKind);
    if (nextKind === "trigger_story" && stories[0]?.id) {
      defAct.story_pack_id = stories[0].id;
    }
    if (nextKind === "set_ending" && endings[0]?.id) {
      defAct.ending_id = endings[0].id;
    }
    setDraft((prev) => ({
      ...prev,
      then: prev.then.map((act, idx) => (idx === index ? defAct : act)),
    }));
  };

  const handleSaveRule = async () => {
    const cleanedId = draft.id.trim();
    const cleanedName = draft.name.trim();
    if (!cleanedId) {
      toast("请填写合法的规则 ID（字母数字下划线连字符）", "warn");
      return;
    }
    if (!cleanedName) {
      toast("请填写剧本规则名称", "warn");
      return;
    }
    if (draft.then.length === 0) {
      toast("请至少配置 1 项执行动作 (Then)", "warn");
      return;
    }

    const payload: DirectorTriggerRule = {
      id: cleanedId,
      name: cleanedName,
      enabled: draft.enabled,
      theme: draft.theme,
      once_per_run: draft.once_per_run,
      description: draft.description.trim(),
      when: {
        event: draft.when.event,
        zone: draft.when.zone ?? null,
        stage_id: draft.when.stage_id?.trim() || undefined,
        node_type: draft.when.node_type?.trim() || undefined,
        has_relic: draft.when.has_relic?.trim() || undefined,
        missing_relic: draft.when.missing_relic?.trim() || undefined,
        min_gold: draft.when.min_gold ?? null,
        min_hope: draft.when.min_hope ?? null,
      },
      then: draft.then.map((act) => {
        if (act.kind === "grant_rewards") {
          return {
            kind: "grant_rewards",
            gold: Math.round(safeNum(act.gold, 0)),
            hope: Math.round(safeNum(act.hope, 0)),
            hp: Math.round(safeNum(act.hp, 0)),
            shield: Math.round(safeNum(act.shield, 0)),
            relics: (act.relics || []).map((s) => s.trim()).filter(Boolean),
            tickets: (act.tickets || []).map((s) => s.trim()).filter(Boolean),
          };
        }
        if (act.kind === "trigger_story") {
          return {
            kind: "trigger_story",
            story_pack_id: (act.story_pack_id || "").trim(),
          };
        }
        if (act.kind === "apply_zone_preset") {
          return {
            kind: "apply_zone_preset",
            target_zone: Math.max(1, Math.min(9, Math.round(safeNum(act.target_zone, 2)))),
            preset_key: act.preset_key || "official_boon_garden",
            boss_stage_id: act.boss_stage_id?.trim() || undefined,
            ending_id: act.ending_id?.trim() || undefined,
          };
        }
        if (act.kind === "splice_shortcut") {
          return {
            kind: "splice_shortcut",
            template: act.template || "boss_shortcut",
            target_zone:
              act.target_zone != null && act.target_zone > 0
                ? Math.max(1, Math.min(9, Math.round(act.target_zone)))
                : undefined,
            clear_run_on_win: Boolean(act.clear_run_on_win),
            bonus_gold: Math.max(0, Math.round(safeNum(act.bonus_gold, 0))),
            bonus_hope: Math.max(0, Math.round(safeNum(act.bonus_hope, 0))),
            boss_stage_id: act.boss_stage_id?.trim() || undefined,
            ending_id: act.ending_id?.trim() || undefined,
          };
        }
        if (act.kind === "set_ending") {
          return {
            kind: "set_ending",
            ending_id: (act.ending_id || "").trim(),
          };
        }
        return {
          kind: "banner_note",
          text: (act.text || "").trim(),
        };
      }),
    };

    setBusyKey("save-rule");
    try {
      const res = await saveDirectorTrigger(payload);
      setRules(res.rules);
      setEditorOpen(false);
      toast(`已保存剧本触发器「${res.rule.name}」`, "ok");
    } catch (e: any) {
      toast(`保存触发器失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  return (
    <Panel
      title="条件剧本触发器 · SCRIPTED TRIGGERS"
      code={`2C-1 // ${rules.filter((r) => r.enabled).length}/${rules.length} ARMED`}
      accent="cyan"
      reticle
      actions={
        <div className="flex items-center gap-2 flex-wrap">
          {liveActive ? (
            <Badge tone="emerald">对局联动监听中</Badge>
          ) : (
            <Badge tone="neutral">预编排模式 · 开局自动生效</Badge>
          )}
          <Button variant="primary" size="xs" chamfer onClick={openCreateModal}>
            <Plus size={11} />
            新建剧本触发规则
          </Button>
          <Button
            variant="secondary"
            size="xs"
            loading={loading}
            onClick={() => void loadTriggers(false)}
          >
            <RefreshCw size={11} />
          </Button>
        </div>
      }
      bodyClassName="flex flex-col gap-3.5"
    >
      {/* 1. Built-in One-Click Template Cards */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
            <Sparkles size={12} className="text-[var(--accent-yellow)]" />
            <span>官方一键剧本模板 (1-Click Scripted Templates)</span>
          </span>
          <span className="text-[10.5px] text-[var(--text-dim)]">
            点击一键载入并持久化至 director_triggers.json
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {templates.map((tpl) => {
            const alreadyInstalled = rules.some((r) => r.id === tpl.id);
            const isBusy = busyKey === `tpl-${tpl.id}`;
            return (
              <div
                key={tpl.id}
                className="p-2.5 bg-[var(--bg-inset)]/75 border border-[var(--border-default)] hover:border-[var(--border-strong)] rounded-[2px] flex flex-col justify-between gap-2 transition-colors"
              >
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                      {tpl.name}
                    </span>
                    {alreadyInstalled && <Badge tone="emerald">已载入</Badge>}
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)] leading-snug">
                    {tpl.description}
                  </div>
                  <div className="ak-mono text-[10px] text-[var(--accent-cyan)] mt-0.5 truncate">
                    WHEN {summarizeWhen(tpl)}
                  </div>
                </div>
                <Button
                  variant={alreadyInstalled ? "secondary" : "cyan"}
                  size="xs"
                  loading={isBusy}
                  onClick={() => void handleInstantiateTemplate(tpl.id)}
                  className="w-full"
                >
                  <Plus size={11} />
                  {alreadyInstalled ? "再载入一份副本" : "一键载入此剧本"}
                </Button>
              </div>
            );
          })}
        </div>
      </div>

      {/* 2. Configured Rules List + Live Trigger Log Split */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px] gap-3 items-start pt-2 border-t border-[var(--border-subtle)]">
        {/* Left: Configured Rules List */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <Workflow size={12} className="text-[var(--accent-cyan)]" />
              <span>已部署条件触发规则 ({rules.length})</span>
            </span>
          </div>

          {rules.length === 0 ? (
            <EmptyState
              icon={<Workflow size={22} />}
              title="暂未配置条件剧本规则"
              description="点击上方任意一键模板卡片或右上角「新建剧本触发规则」，即可在进层、战斗凯旋或完成节点时自动空投补给、热插 Boss 捷径或重编下层拓扑。"
            />
          ) : (
            <div className="flex flex-col gap-2">
              {rules.map((rule) => {
                const firedInRun = firedSet.has(rule.id);
                return (
                  <div
                    key={rule.id}
                    className={`p-2.5 rounded-[2px] border flex flex-col gap-2 transition-colors ${
                      rule.enabled
                        ? "bg-[var(--bg-elevated)]/70 border-[var(--border-default)]"
                        : "bg-[var(--bg-inset)]/40 border-[var(--border-subtle)] opacity-75"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 min-w-0 flex-wrap">
                        <ToggleSwitch
                          checked={rule.enabled}
                          accent="cyan"
                          ariaLabel={`启用 ${rule.name}`}
                          disabled={busyKey === `toggle-${rule.id}`}
                          onChange={(v) => void handleToggleRule(rule.id, v)}
                        />
                        <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                          {rule.name}
                        </span>
                        <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                          #{rule.id}
                        </span>
                        <Badge tone="neutral">
                          {rule.theme ? THEME_LABELS[rule.theme] || rule.theme : "全主题通用"}
                        </Badge>
                        {rule.once_per_run && <Badge tone="amber">每局1次</Badge>}
                        {firedInRun && <Badge tone="emerald">本局已触发</Badge>}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Button
                          variant="primary"
                          size="xs"
                          chamfer
                          disabled={!liveActive}
                          loading={busyKey === `fire-${rule.id}`}
                          onClick={() => void handleFireNow(rule)}
                          title={
                            liveActive
                              ? "立即对当前进行中的肉鸽对局执行此剧本动作链"
                              : "进入肉鸽对局后即可立即试触发"
                          }
                        >
                          <Zap size={11} />
                          ⚡ 立即试触发
                        </Button>
                        <Button variant="secondary" size="xs" onClick={() => openEditModal(rule)}>
                          <Edit3 size={11} />
                          编辑
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          loading={busyKey === `del-${rule.id}`}
                          onClick={() => void handleDeleteRule(rule)}
                        >
                          <Trash2 size={11} />
                        </Button>
                      </div>
                    </div>

                    {/* Visual When -> Then summary strip */}
                    <div className="px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] flex items-center gap-2 flex-wrap text-[11px]">
                      <Badge tone="cyan">WHEN</Badge>
                      <span className="text-[var(--text-secondary)] font-medium">
                        {summarizeWhen(rule)}
                      </span>
                      <ArrowRight size={12} className="text-[var(--text-dim)] shrink-0" />
                      <Badge tone="yellow">THEN</Badge>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {rule.then.map((act, ai) => (
                          <span
                            key={`${rule.id}-act-${ai}`}
                            className="px-1.5 py-0.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] text-[10.5px] text-[var(--text-primary)]"
                          >
                            {summarizeAction(act)}
                          </span>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right: Live Run Fired Scripted Triggers Log Feed */}
        <div className="p-2.5 bg-[var(--bg-inset)]/70 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
          <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-subtle)]">
            <span className="text-[11.5px] font-semibold text-[var(--text-primary)] inline-flex items-center gap-1.5">
              <History size={12} className="text-[var(--accent-amber)]" />
              <span>本局已触发剧本日志</span>
            </span>
            <Badge tone={effectiveLog.length > 0 ? "emerald" : "neutral"}>
              {effectiveLog.length} 条
            </Badge>
          </div>

          {effectiveLog.length === 0 ? (
            <div className="py-6 px-3 text-center text-[11px] text-[var(--text-dim)]">
              {liveActive
                ? "当前对局尚未触发剧本记录；满足条件或点击「⚡ 立即试触发」后将实时滚动记录在此。"
                : "进入肉鸽对局后，本局自动触发的所有导演剧本事件将实时显示在此时间线中。"}
            </div>
          ) : (
            <div className="flex flex-col gap-2 max-h-[300px] overflow-y-auto ak-scroll pr-0.5">
              {effectiveLog.map((entry, idx) => (
                <div
                  key={`${entry.rule_id}-${entry.ts}-${idx}`}
                  className="p-2 bg-[var(--bg-elevated)] border-l-2 border-l-[var(--accent-emerald)] border border-[var(--border-subtle)] rounded-[2px] flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                      {entry.rule_name}
                    </span>
                    <Badge tone="yellow">Zone {entry.zone}</Badge>
                  </div>
                  <div className="text-[10.5px] text-[var(--accent-cyan)] leading-snug">
                    {entry.summary}
                  </div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)] flex items-center justify-between gap-2">
                    <span>{EVENT_LABELS[entry.event] || entry.event}</span>
                    <span className="inline-flex items-center gap-1">
                      <Clock size={9} />
                      {fmtTime(entry.ts)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* 3. Visual When -> Then Rule Editor Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={isCreatingNew ? "新建条件剧本触发规则 (When → Then)" : `编辑剧本触发规则 · ${draft.name}`}
        code="2C-1 // SCRIPTED TRIGGER EDITOR"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setEditorOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              chamfer
              loading={busyKey === "save-rule"}
              onClick={() => void handleSaveRule()}
            >
              <Save size={12} />
              保存剧本规则
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3.5 max-h-[70vh] overflow-y-auto ak-scroll pr-1">
          {/* Basic Rule Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <Field label="规则 ID (安全英文标识)" hint="必填">
              <Input
                compact
                mono
                disabled={!isCreatingNew}
                value={draft.id}
                onChange={(e) => setDraft((p) => ({ ...p, id: e.target.value }))}
                placeholder="如 trg_floor2_supply"
              />
            </Field>
            <Field label="剧本名称 (name)" hint="必填">
              <Input
                compact
                value={draft.name}
                onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))}
                placeholder="如：踏入第 2 层秘藏补给"
              />
            </Field>
            <Field label="限定肉鸽主题 (theme)">
              <Select
                compact
                value={draft.theme}
                onChange={(e) => setDraft((p) => ({ ...p, theme: e.target.value }))}
              >
                <option value="">全部主题通用 (rogue_1 ~ rogue_6)</option>
                {Object.entries(THEME_LABELS).map(([tk, label]) => (
                  <option key={tk} value={tk}>
                    {tk} · {label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="触发频次 & 状态">
              <div className="flex items-center gap-4 h-[28px] px-2 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.once_per_run}
                    onChange={(e) => setDraft((p) => ({ ...p, once_per_run: e.target.checked }))}
                  />
                  <span>每局仅触发1次</span>
                </label>
                <label className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDraft((p) => ({ ...p, enabled: e.target.checked }))}
                  />
                  <span>立即启用</span>
                </label>
              </div>
            </Field>
          </div>

          <Field label="剧本备注说明 (description)" hint="可选">
            <Input
              compact
              value={draft.description}
              onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))}
              placeholder="简要描述该剧本触发条件与效果"
            />
          </Field>

          {/* WHEN Conditions Block */}
          <div className="p-3 bg-[var(--bg-inset)]/75 border border-[var(--accent-cyan-border)] rounded-[2px] flex flex-col gap-2.5">
            <div className="flex items-center gap-2">
              <Badge tone="cyan">WHEN</Badge>
              <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                触发时机与过滤条件（填写的条件需同时满足）
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Field label="触发事件 (event)">
                <Select
                  compact
                  value={draft.when.event}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      when: { ...p.when, event: e.target.value as DirectorTriggerEvent },
                    }))
                  }
                >
                  <option value="run_start">开局进入首层 (run_start)</option>
                  <option value="enter_zone">踏入新楼层 (enter_zone)</option>
                  <option value="battle_win">战斗凯旋结算 (battle_win)</option>
                  <option value="node_complete">非战斗节点完成 (node_complete)</option>
                </Select>
              </Field>

              <Field label="指定楼层 (zone)" hint="可选">
                <Select
                  compact
                  value={draft.when.zone != null ? String(draft.when.zone) : ""}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      when: {
                        ...p.when,
                        zone: e.target.value ? Number(e.target.value) : null,
                      },
                    }))
                  }
                >
                  <option value="">不限楼层</option>
                  {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((z) => (
                    <option key={z} value={String(z)}>
                      第 {z} 层 (Zone {z})
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="限定节点类型 (node_type)" hint="可选">
                <Select
                  compact
                  value={draft.when.node_type || ""}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      when: { ...p.when, node_type: e.target.value },
                    }))
                  }
                >
                  <option value="">不限节点类型</option>
                  {STUDIO_NODE_TYPE_LIST.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.short} · {m.key}
                    </option>
                  ))}
                </Select>
              </Field>

              <Field label="最低源石锭 (min_gold)" hint="可选">
                <Input
                  type="number"
                  compact
                  mono
                  min={0}
                  value={draft.when.min_gold != null ? draft.when.min_gold : ""}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      when: {
                        ...p.when,
                        min_gold: e.target.value === "" ? null : Math.max(0, Number(e.target.value)),
                      },
                    }))
                  }
                  placeholder="不限"
                />
              </Field>

              <Field label="最低希望 (min_hope)" hint="可选">
                <Input
                  type="number"
                  compact
                  mono
                  min={0}
                  value={draft.when.min_hope != null ? draft.when.min_hope : ""}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      when: {
                        ...p.when,
                        min_hope: e.target.value === "" ? null : Math.max(0, Number(e.target.value)),
                      },
                    }))
                  }
                  placeholder="不限"
                />
              </Field>

              <Field label="指定关卡 ID (stage_id)" hint="可选">
                <Input
                  compact
                  mono
                  value={draft.when.stage_id || ""}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, when: { ...p.when, stage_id: e.target.value } }))
                  }
                  placeholder="如 ro5_b_1"
                />
              </Field>

              <Field label="需持有藏品 ID (has_relic)" hint="可选">
                <Input
                  compact
                  mono
                  value={draft.when.has_relic || ""}
                  onChange={(e) =>
                    setDraft((p) => ({ ...p, when: { ...p.when, has_relic: e.target.value } }))
                  }
                  placeholder="如 rogue_5_relic_legacy_1"
                />
              </Field>

              <Field label="需未持有藏品 ID (missing_relic)" hint="可选">
                <Input
                  compact
                  mono
                  value={draft.when.missing_relic || ""}
                  onChange={(e) =>
                    setDraft((p) => ({
                      ...p,
                      when: { ...p.when, missing_relic: e.target.value },
                    }))
                  }
                  placeholder="未持有指定藏品时才触发"
                />
              </Field>
            </div>
          </div>

          {/* THEN Actions Chain Block */}
          <div className="p-3 bg-[var(--bg-inset)]/75 border border-[var(--accent-amber-border)] rounded-[2px] flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Badge tone="yellow">THEN</Badge>
                <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                  执行动作链 ({draft.then.length} / 8)
                </span>
              </div>
              <Button
                variant="cyan"
                size="xs"
                disabled={draft.then.length >= 8}
                onClick={() =>
                  setDraft((p) => ({
                    ...p,
                    then: [...p.then, makeDefaultAction("grant_rewards")],
                  }))
                }
              >
                <Plus size={11} />
                添加联动动作
              </Button>
            </div>

            <div className="flex flex-col gap-2">
              {draft.then.map((act, idx) => (
                <div
                  key={`act-editor-${idx}`}
                  className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-1 min-w-0">
                      <span className="ak-mono text-[10.5px] text-[var(--accent-amber)] font-bold">
                        #{idx + 1}
                      </span>
                      <Select
                        compact
                        value={act.kind}
                        onChange={(e) =>
                          replaceActionKindAt(idx, e.target.value as DirectorTriggerActionKind)
                        }
                        className="flex-1"
                      >
                        {(Object.keys(ACTION_KIND_LABELS) as DirectorTriggerActionKind[]).map(
                          (k) => (
                            <option key={k} value={k}>
                              {ACTION_KIND_LABELS[k]}
                            </option>
                          ),
                        )}
                      </Select>
                    </div>
                    <Button
                      variant="danger"
                      size="xs"
                      disabled={draft.then.length <= 1}
                      onClick={() =>
                        setDraft((p) => ({
                          ...p,
                          then: p.then.filter((_, i) => i !== idx),
                        }))
                      }
                    >
                      <Trash2 size={11} />
                    </Button>
                  </div>

                  {/* Per-kind Action Editor Fields */}
                  {act.kind === "grant_rewards" && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <Field label="源石锭">
                        <Input
                          type="number"
                          compact
                          mono
                          value={act.gold ?? 0}
                          onChange={(e) =>
                            updateActionAt(idx, { gold: Math.round(safeNum(e.target.value, 0)) })
                          }
                        />
                      </Field>
                      <Field label="希望">
                        <Input
                          type="number"
                          compact
                          mono
                          value={act.hope ?? 0}
                          onChange={(e) =>
                            updateActionAt(idx, { hope: Math.round(safeNum(e.target.value, 0)) })
                          }
                        />
                      </Field>
                      <Field label="生命">
                        <Input
                          type="number"
                          compact
                          mono
                          value={act.hp ?? 0}
                          onChange={(e) =>
                            updateActionAt(idx, { hp: Math.round(safeNum(e.target.value, 0)) })
                          }
                        />
                      </Field>
                      <Field label="护盾">
                        <Input
                          type="number"
                          compact
                          mono
                          value={act.shield ?? 0}
                          onChange={(e) =>
                            updateActionAt(idx, { shield: Math.round(safeNum(e.target.value, 0)) })
                          }
                        />
                      </Field>
                      <div className="col-span-2">
                        <Field label="指定藏品 ID (逗号分隔)" hint="可选">
                          <Input
                            compact
                            mono
                            value={(act.relics || []).join(", ")}
                            onChange={(e) =>
                              updateActionAt(idx, {
                                relics: e.target.value
                                  .split(/[,，\s]+/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                            placeholder="如 rogue_5_relic_legacy_1"
                          />
                        </Field>
                      </div>
                      <div className="col-span-2">
                        <Field label="招募券 ID (逗号分隔)" hint="可选">
                          <Input
                            compact
                            mono
                            value={(act.tickets || []).join(", ")}
                            onChange={(e) =>
                              updateActionAt(idx, {
                                tickets: e.target.value
                                  .split(/[,，\s]+/)
                                  .map((s) => s.trim())
                                  .filter(Boolean),
                              })
                            }
                            placeholder="如 rogue_5_recruit_ticket_warrior_sp"
                          />
                        </Field>
                      </div>
                    </div>
                  )}

                  {act.kind === "trigger_story" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Field label="选择 S3 剧情包">
                        <Select
                          compact
                          mono
                          value={act.story_pack_id || ""}
                          onChange={(e) => updateActionAt(idx, { story_pack_id: e.target.value })}
                        >
                          <option value="">-- 请选择已安装的 S3 剧情包 --</option>
                          {stories.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name} ({st.id})
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="或手动输入 story_pack_id">
                        <Input
                          compact
                          mono
                          value={act.story_pack_id || ""}
                          onChange={(e) => updateActionAt(idx, { story_pack_id: e.target.value })}
                          placeholder="如 rhodes_night_archive"
                        />
                      </Field>
                    </div>
                  )}

                  {act.kind === "apply_zone_preset" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Field label="目标编排楼层 (target_zone)">
                        <Select
                          compact
                          value={String(act.target_zone ?? 3)}
                          onChange={(e) =>
                            updateActionAt(idx, { target_zone: Number(e.target.value) })
                          }
                        >
                          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((z) => (
                            <option key={z} value={String(z)}>
                              第 {z} 层 (Zone {z})
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="拓扑预设 (preset_key)">
                        <Select
                          compact
                          value={act.preset_key || "official_boon_garden"}
                          onChange={(e) => updateActionAt(idx, { preset_key: e.target.value })}
                        >
                          {PRESET_KEY_OPTIONS.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="覆盖 Boss 关卡 ID" hint="可选">
                        <Input
                          compact
                          mono
                          value={act.boss_stage_id || ""}
                          onChange={(e) => updateActionAt(idx, { boss_stage_id: e.target.value })}
                          placeholder="留空按预设分配"
                        />
                      </Field>
                      <Field label="通关绑定结局 ID" hint="可选">
                        <Input
                          compact
                          mono
                          value={act.ending_id || ""}
                          onChange={(e) => updateActionAt(idx, { ending_id: e.target.value })}
                          placeholder="如 ro5_ending_3"
                        />
                      </Field>
                    </div>
                  )}

                  {act.kind === "splice_shortcut" && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <Field label="捷径模板 (template)">
                        <Select
                          compact
                          value={act.template || "boss_shortcut"}
                          onChange={(e) =>
                            updateActionAt(idx, {
                              template: e.target.value as
                                | "boss_shortcut"
                                | "relic_shop"
                                | "recruit_supply",
                            })
                          }
                        >
                          <option value="boss_shortcut">隐藏 Boss 直通 (boss_shortcut)</option>
                          <option value="relic_shop">诡意行商补给 (relic_shop)</option>
                          <option value="recruit_supply">免费招募宝箱 (recruit_supply)</option>
                        </Select>
                      </Field>
                      <Field label="附加源石锭">
                        <Input
                          type="number"
                          compact
                          mono
                          min={0}
                          value={act.bonus_gold ?? 20}
                          onChange={(e) =>
                            updateActionAt(idx, {
                              bonus_gold: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                            })
                          }
                        />
                      </Field>
                      <Field label="附加希望">
                        <Input
                          type="number"
                          compact
                          mono
                          min={0}
                          value={act.bonus_hope ?? 6}
                          onChange={(e) =>
                            updateActionAt(idx, {
                              bonus_hope: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                            })
                          }
                        />
                      </Field>
                      <Field label="打完即通关">
                        <div className="h-[28px] px-2 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] flex items-center justify-between">
                          <span className="text-[11px] text-[var(--text-secondary)]">终局结算</span>
                          <ToggleSwitch
                            checked={Boolean(act.clear_run_on_win)}
                            accent="yellow"
                            ariaLabel="捷径打完即通关"
                            onChange={(v) => updateActionAt(idx, { clear_run_on_win: v })}
                          />
                        </div>
                      </Field>
                    </div>
                  )}

                  {act.kind === "set_ending" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Field label="选择目标结局">
                        <Select
                          compact
                          mono
                          value={act.ending_id || ""}
                          onChange={(e) => updateActionAt(idx, { ending_id: e.target.value })}
                        >
                          <option value="">-- 选择结局 ID --</option>
                          {endings.map((ed) => (
                            <option key={ed.id} value={ed.id}>
                              {ed.name ? `${ed.name} (${ed.id})` : ed.id}
                            </option>
                          ))}
                        </Select>
                      </Field>
                      <Field label="或手动填写 ending_id">
                        <Input
                          compact
                          mono
                          value={act.ending_id || ""}
                          onChange={(e) => updateActionAt(idx, { ending_id: e.target.value })}
                          placeholder="如 ro5_ending_4"
                        />
                      </Field>
                    </div>
                  )}

                  {act.kind === "banner_note" && (
                    <Field label="导演剧本播报文案 (text)">
                      <Input
                        compact
                        value={act.text || ""}
                        onChange={(e) => updateActionAt(idx, { text: e.target.value })}
                        placeholder="如：导演剧本触发：隐藏支线已开启！"
                      />
                    </Field>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      </Modal>
    </Panel>
  );
};
