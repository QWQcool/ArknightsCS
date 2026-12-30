import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Compass,
  Copy,
  Crown,
  Flag,
  Gift,
  GitBranch,
  Layers,
  Link2,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  ShoppingBag,
  Sparkles,
  Ticket,
  Trash2,
  Trophy,
  Wrench,
  X,
  Zap,
} from "lucide-react";
import { safeNum } from "../../api/client";
import {
  applyDirectorZone,
  getDirectorLive,
  listThemeEndings,
  patchDirectorNode,
  saveDirectorArchive,
  searchDirectorStages,
  searchRelicsCatalog,
  searchTicketsCatalog,
  spliceDirectorNode,
  updateDirectorEnding,
  updateDirectorSeed,
  type DirectorEndingOption,
  type DirectorLiveState,
  type DirectorLiveZone,
  type DirectorZonePreset,
  type LevelPickerItem,
  type RelicCatalogOption,
  type StoryPickerItem,
  type TicketCatalogOption,
} from "../../api/directorApi";
import {
  Badge,
  Banner,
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
import type { ThemeMode } from "../../types/api";
import { DirectorTriggersPanel } from "./DirectorTriggersPanel";
import { MapSvgCanvas } from "./MapSvgCanvas";
import {
  STUDIO_NODE_TYPE_LIST,
  hasCustomRewards,
  nodeMeta,
  type NodeCustomRewards,
  type StudioMapNode,
  type StudioNodeType,
  type StudioStageOption,
} from "./mapTypes";

/* ==========================================================================
   Theme-Specific Ticket Catalog Cache & Legacy Token Guard (T4-P2-1)
   ========================================================================== */

const TICKET_CATALOG_CACHE = new Map<string, TicketCatalogOption[]>();
const INVALID_LEGACY_TICKET_TOKENS = new Set([
  "ALL",
  "WARRIOR",
  "SNIPER",
  "CASTER",
  "MEDIC",
  "TANK",
  "PIONEER",
  "SUPPORT",
  "SPECIAL",
]);

/* ==========================================================================
   Reusable NodeExtendedConfigEditor (Shared by Live Director & Pack Editor)
   ========================================================================== */

export interface NodeExtendedConfigEditorProps {
  node: StudioMapNode;
  theme: string;
  endings: DirectorEndingOption[];
  stories: StoryPickerItem[];
  levels: LevelPickerItem[];
  onChange: (patch: Partial<StudioMapNode>) => void;
}

export const NodeExtendedConfigEditor: React.FC<NodeExtendedConfigEditorProps> = ({
  node,
  theme,
  endings,
  stories,
  levels,
  onChange,
}) => {
  const [rewardsOpen, setRewardsOpen] = useState<boolean>(() => hasCustomRewards(node.custom_rewards));
  const [relicQuery, setRelicQuery] = useState<string>("");
  const [relicOptions, setRelicOptions] = useState<RelicCatalogOption[]>([]);
  const [relicLoading, setRelicLoading] = useState<boolean>(false);
  const [relicManual, setRelicManual] = useState<string>("");
  const [ticketCatalog, setTicketCatalog] = useState<TicketCatalogOption[]>(() =>
    TICKET_CATALOG_CACHE.get(theme || "rogue_5") || [],
  );
  const [ticketLoading, setTicketLoading] = useState<boolean>(false);
  const [ticketManual, setTicketManual] = useState<string>("");
  const [ticketError, setTicketError] = useState<string>("");
  const [scrapManual, setScrapManual] = useState<string>("");

  const rewards: NodeCustomRewards = node.custom_rewards || {};
  const rewardsActive = hasCustomRewards(node.custom_rewards);

  useEffect(() => {
    if (hasCustomRewards(node.custom_rewards)) {
      setRewardsOpen(true);
    }
  }, [node.id]);

  useEffect(() => {
    const targetTheme = theme || "rogue_5";
    const cached = TICKET_CATALOG_CACHE.get(targetTheme);
    if (cached) {
      setTicketCatalog(cached);
      return;
    }
    let cancelled = false;
    setTicketLoading(true);
    void searchTicketsCatalog(targetTheme, "", 100)
      .then((items) => {
        if (cancelled) return;
        const recruitFirst = [
          ...items.filter((it) => it.type === "RECRUIT_TICKET"),
          ...items.filter((it) => it.type !== "RECRUIT_TICKET"),
        ];
        if (recruitFirst.length > 0) {
          TICKET_CATALOG_CACHE.set(targetTheme, recruitFirst);
        }
        setTicketCatalog(recruitFirst);
      })
      .finally(() => {
        if (!cancelled) setTicketLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [theme]);

  const recruitTicketChips = useMemo(() => {
    const onlyRecruit = ticketCatalog.filter((it) => it.type === "RECRUIT_TICKET");
    return (onlyRecruit.length > 0 ? onlyRecruit : ticketCatalog).slice(0, 16);
  }, [ticketCatalog]);

  const ticketCatalogMap = useMemo(
    () => new Map(ticketCatalog.map((it) => [it.id, it])),
    [ticketCatalog],
  );

  const patchRewards = (patch: Partial<NodeCustomRewards>) => {
    const merged: NodeCustomRewards = {
      gold: rewards.gold ?? 0,
      hope: rewards.hope ?? 0,
      hp: rewards.hp ?? 0,
      shield: rewards.shield ?? 0,
      relics: [...(rewards.relics || [])],
      tickets: [...(rewards.tickets || [])],
      scrap: [...(rewards.scrap || [])],
      replace_default_rewards: Boolean(rewards.replace_default_rewards),
      ...patch,
    };
    const isEmpty = !hasCustomRewards(merged);
    onChange({ custom_rewards: isEmpty ? null : merged });
  };

  const handleSearchRelics = async () => {
    setRelicLoading(true);
    try {
      const items = await searchRelicsCatalog(theme || "rogue_5", relicQuery, 30);
      setRelicOptions(items);
    } finally {
      setRelicLoading(false);
    }
  };

  const addRelicIds = (raw: string) => {
    const tokens = raw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!tokens.length) return;
    const next = [...(rewards.relics || []), ...tokens].slice(0, 20);
    patchRewards({ relics: next });
    setRelicManual("");
  };

  const removeRelicAt = (index: number) => {
    patchRewards({ relics: (rewards.relics || []).filter((_, i) => i !== index) });
  };

  const addTicketIds = (raw: string) => {
    const tokens = raw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!tokens.length) return;
    const badTokens: string[] = [];
    const accepted: string[] = [];
    for (const tk of tokens) {
      if (INVALID_LEGACY_TICKET_TOKENS.has(tk.toUpperCase())) {
        badTokens.push(tk);
        continue;
      }
      if (ticketCatalog.length > 0 && !ticketCatalogMap.has(tk)) {
        badTokens.push(tk);
        continue;
      }
      accepted.push(tk);
    }
    if (badTokens.length > 0) {
      setTicketError(
        `无效招募券 ID（须为当前主题真实 RECRUIT_TICKET ID，不可填职业名）: ${badTokens.join(", ")}`,
      );
    } else {
      setTicketError("");
    }
    if (!accepted.length) return;
    const next = [...(rewards.tickets || []), ...accepted].slice(0, 10);
    patchRewards({ tickets: next });
    setTicketManual("");
  };

  const removeTicketAt = (index: number) => {
    setTicketError("");
    patchRewards({ tickets: (rewards.tickets || []).filter((_, i) => i !== index) });
  };

  const addScrapIds = (raw: string) => {
    const tokens = raw
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!tokens.length) return;
    const next = [...(rewards.scrap || []), ...tokens].slice(0, 10);
    patchRewards({ scrap: next });
    setScrapManual("");
  };

  const removeScrapAt = (index: number) => {
    patchRewards({ scrap: (rewards.scrap || []).filter((_, i) => i !== index) });
  };

  const endingInList = !node.ending_id || endings.some((e) => e.id === node.ending_id);
  const storyInList = !node.story_pack_id || stories.some((s) => s.id === node.story_pack_id);
  const levelInList = !node.custom_level_id || levels.some((lv) => lv.id === node.custom_level_id);

  return (
    <div className="flex flex-col gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
      {/* Instant Boss Clear / Ending Trigger */}
      <div className="p-2.5 bg-[var(--bg-elevated)]/75 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
              <Crown size={12} className="text-[var(--accent-amber)] shrink-0" />
              <span>打完即通关 (Instant Clear)</span>
              {node.clear_run_on_win && <Badge tone="crimson">终局</Badge>}
            </div>
            <div className="text-[10.5px] text-[var(--text-muted)] leading-snug mt-0.5">
              击败此节点后直接胜利结算本局肉鸽并生成档案
            </div>
          </div>
          <ToggleSwitch
            checked={Boolean(node.clear_run_on_win)}
            accent="yellow"
            ariaLabel="打完即通关"
            onChange={(v) =>
              onChange({
                clear_run_on_win: v,
                zone_end: v ? true : node.zone_end,
              })
            }
          />
        </div>

        {node.clear_run_on_win && (
          <Field label="触发通关结局 (ending_id)" hint="可选">
            <Select
              compact
              mono
              value={node.ending_id || ""}
              onChange={(e) => onChange({ ending_id: e.target.value || undefined })}
            >
              <option value="">(沿用当前对局目标结局)</option>
              {endings.map((ed) => (
                <option key={ed.id} value={ed.id}>
                  {ed.name ? `${ed.name} (${ed.id})` : ed.id}
                </option>
              ))}
              {!endingInList && node.ending_id && (
                <option value={node.ending_id}>{node.ending_id}</option>
              )}
            </Select>
          </Field>
        )}
      </div>

      {/* Custom Rewards Panel */}
      <div className="border border-[var(--border-default)] rounded-[2px] bg-[var(--bg-elevated)]/55 overflow-hidden">
        <button
          type="button"
          onClick={() => setRewardsOpen((v) => !v)}
          className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-[var(--bg-hover)]/60 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Gift size={12} className="text-[var(--accent-amber)] shrink-0" />
            <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
              自定义节点奖励 (custom_rewards)
            </span>
            {rewardsActive && <Badge tone="amber">奖</Badge>}
          </div>
          {rewardsOpen ? (
            <ChevronUp size={13} className="text-[var(--text-muted)] shrink-0" />
          ) : (
            <ChevronDown size={13} className="text-[var(--text-muted)] shrink-0" />
          )}
        </button>

        {rewardsOpen && (
          <div className="px-2.5 pb-2.5 pt-2 border-t border-[var(--border-subtle)] flex flex-col gap-2.5 bg-[var(--bg-inset)]/45">
            <div className="grid grid-cols-2 gap-2">
              <Field label="源石锭" hint="GOLD">
                <Input
                  type="number"
                  compact
                  mono
                  min={0}
                  value={rewards.gold ?? 0}
                  onChange={(e) => patchRewards({ gold: Math.max(0, Math.round(safeNum(e.target.value, 0))) })}
                />
              </Field>
              <Field label="希望" hint="HOPE (可为负)">
                <Input
                  type="number"
                  compact
                  mono
                  value={rewards.hope ?? 0}
                  onChange={(e) => patchRewards({ hope: Math.round(safeNum(e.target.value, 0)) })}
                />
              </Field>
              <Field label="目标生命" hint="HP (可为负)">
                <Input
                  type="number"
                  compact
                  mono
                  value={rewards.hp ?? 0}
                  onChange={(e) => patchRewards({ hp: Math.round(safeNum(e.target.value, 0)) })}
                />
              </Field>
              <Field label="护盾" hint="SHIELD (可为负)">
                <Input
                  type="number"
                  compact
                  mono
                  value={rewards.shield ?? 0}
                  onChange={(e) =>
                    patchRewards({ shield: Math.round(safeNum(e.target.value, 0)) })
                  }
                />
              </Field>
            </div>

            {/* Relics Picker */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  指定藏品奖励 (relics)
                </span>
                <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                  {(rewards.relics || []).length} 件
                </span>
              </div>

              {(rewards.relics || []).length > 0 && (
                <div className="flex items-center gap-1 flex-wrap">
                  {(rewards.relics || []).map((rid, idx) => (
                    <span
                      key={`${rid}-${idx}`}
                      className="ak-mono inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 text-[10.5px] bg-[var(--accent-amber-soft)] border border-[var(--accent-amber-border)] text-[var(--text-primary)] rounded-[2px]"
                    >
                      <span className="truncate max-w-[140px]">{rid}</span>
                      <button
                        type="button"
                        onClick={() => removeRelicAt(idx)}
                        className="text-[var(--text-muted)] hover:text-[var(--accent-crimson)] cursor-pointer"
                        aria-label={`移除藏品 ${rid}`}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}

              <div className="flex gap-1">
                <Input
                  compact
                  value={relicQuery}
                  onChange={(e) => setRelicQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleSearchRelics();
                  }}
                  placeholder={`搜 ${theme || "rogue_5"} 藏品名...`}
                />
                <Button
                  variant="secondary"
                  size="xs"
                  loading={relicLoading}
                  onClick={() => void handleSearchRelics()}
                >
                  <Search size={11} />
                  搜藏品
                </Button>
              </div>

              {relicOptions.length > 0 && (
                <div className="max-h-[96px] overflow-y-auto ak-scroll border border-[var(--border-default)] bg-[var(--bg-panel)] rounded-[2px] divide-y divide-[var(--border-subtle)]">
                  {relicOptions.map((item) => {
                    const count = (rewards.relics || []).filter((r) => r === item.id).length;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => addRelicIds(item.id)}
                        className="w-full px-2 py-1 text-left flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      >
                        <span className="text-[11px] text-[var(--text-primary)] truncate">
                          {item.name}
                        </span>
                        <span className="ak-mono text-[9.5px] text-[var(--text-dim)] shrink-0">
                          {count > 0 ? `+1 (已选 ×${count})` : item.id}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex gap-1">
                <Input
                  compact
                  mono
                  value={relicManual}
                  onChange={(e) => setRelicManual(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addRelicIds(relicManual);
                  }}
                  placeholder="或手动填藏品 ID，逗号分隔"
                />
                <Button variant="ghost" size="xs" onClick={() => addRelicIds(relicManual)}>
                  <Plus size={11} />
                </Button>
              </div>
            </div>

            {/* Recruit Tickets Picker (Theme-Specific RECRUIT_TICKET Catalog) */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  招募券奖励 (tickets · {theme || "rogue_5"})
                </span>
                <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                  {(rewards.tickets || []).length} / 10 张
                </span>
              </div>

              {(rewards.tickets || []).length > 0 && (
                <div className="flex items-center gap-1 flex-wrap">
                  {(rewards.tickets || []).map((tid, idx) => {
                    const meta = ticketCatalogMap.get(tid);
                    const isInvalid =
                      INVALID_LEGACY_TICKET_TOKENS.has(tid.toUpperCase()) ||
                      (ticketCatalog.length > 0 && !meta);
                    return (
                      <span
                        key={`${tid}-${idx}`}
                        title={
                          isInvalid
                            ? "警告：此 ID 不在当前主题招募券目录中，可能导致战利品无法领取"
                            : meta?.id || tid
                        }
                        className={`ak-mono inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 text-[10.5px] rounded-[2px] border ${
                          isInvalid
                            ? "bg-[var(--accent-crimson-soft)] border-[var(--accent-crimson-border)] text-[var(--accent-crimson)]"
                            : "bg-[var(--accent-cyan-soft)] border-[var(--accent-cyan-border)] text-[var(--text-primary)]"
                        }`}
                      >
                        <span className="truncate max-w-[150px]">
                          {meta ? `${meta.name} (${meta.id})` : tid}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeTicketAt(idx)}
                          className="text-[var(--text-muted)] hover:text-[var(--accent-crimson)] cursor-pointer"
                          aria-label={`移除招募券 ${tid}`}
                        >
                          <X size={10} />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}

              {ticketLoading ? (
                <div className="text-[10.5px] text-[var(--text-dim)] ak-mono">
                  正在加载 {theme || "rogue_5"} 招募券目录...
                </div>
              ) : recruitTicketChips.length > 0 ? (
                <div className="flex items-center gap-1 flex-wrap">
                  {recruitTicketChips.map((tk) => {
                    const count = (rewards.tickets || []).filter((t) => t === tk.id).length;
                    return (
                      <button
                        key={tk.id}
                        type="button"
                        title={`${tk.name} (${tk.id})`}
                        onClick={() => addTicketIds(tk.id)}
                        className={`px-1.5 py-0.5 text-[10px] rounded-[2px] border transition-colors cursor-pointer ${
                          count > 0
                            ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)] font-semibold"
                            : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-default)] hover:text-[var(--text-primary)]"
                        }`}
                      >
                        {tk.name}
                        {count > 0 ? ` ×${count}` : ""}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="text-[10.5px] text-[var(--text-dim)]">
                  未获取到主题招募券目录，请手动输入主题真实招募券 ID
                </div>
              )}

              {ticketError && (
                <div className="text-[10.5px] text-[var(--accent-crimson)] leading-snug">
                  {ticketError}
                </div>
              )}

              <div className="flex gap-1">
                <Input
                  compact
                  mono
                  value={ticketManual}
                  onChange={(e) => {
                    setTicketManual(e.target.value);
                    if (ticketError) setTicketError("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addTicketIds(ticketManual);
                  }}
                  placeholder="输入真实 RECRUIT_TICKET ID (逗号分隔)"
                />
                <Button variant="ghost" size="xs" onClick={() => addTicketIds(ticketManual)}>
                  <Plus size={11} />
                </Button>
              </div>
            </div>

            {/* Scrap / Special Drop Items (Lossless T4-P1-5) */}
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  特殊道具 / 碎片奖励 (scrap)
                </span>
                <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                  {(rewards.scrap || []).length} / 10 项
                </span>
              </div>
              {(rewards.scrap || []).length > 0 && (
                <div className="flex items-center gap-1 flex-wrap">
                  {(rewards.scrap || []).map((sid, idx) => (
                    <span
                      key={`${sid}-${idx}`}
                      className="ak-mono inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 text-[10.5px] bg-[var(--bg-elevated)] border border-[var(--border-strong)] text-[var(--text-primary)] rounded-[2px]"
                    >
                      <span className="truncate max-w-[150px]">{sid}</span>
                      <button
                        type="button"
                        onClick={() => removeScrapAt(idx)}
                        className="text-[var(--text-muted)] hover:text-[var(--accent-crimson)] cursor-pointer"
                        aria-label={`移除道具 ${sid}`}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex gap-1">
                <Input
                  compact
                  mono
                  value={scrapManual}
                  onChange={(e) => setScrapManual(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") addScrapIds(scrapManual);
                  }}
                  placeholder="可选：scrap 道具 ID，逗号分隔"
                />
                <Button variant="ghost" size="xs" onClick={() => addScrapIds(scrapManual)}>
                  <Plus size={11} />
                </Button>
              </div>
            </div>

            {/* Replace default rewards switch */}
            <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
              <div className="min-w-0">
                <div className="text-[11.5px] font-medium text-[var(--text-primary)]">
                  覆盖默认掉落 (replace_default_rewards)
                </div>
                <div className="text-[10px] text-[var(--text-muted)]">
                  开启后仅发放上方自定义奖励，不叠加原版掉落
                </div>
              </div>
              <ToggleSwitch
                checked={Boolean(rewards.replace_default_rewards)}
                accent="cyan"
                ariaLabel="覆盖默认掉落"
                onChange={(v) => patchRewards({ replace_default_rewards: v })}
              />
            </div>
          </div>
        )}
      </div>

      {/* Single-Node S3 Story Binding */}
      <Field label="单节点 S3 剧情绑定 (story_pack_id)" hint={node.story_pack_id ? "剧" : "可选"}>
        <Select
          compact
          mono
          value={node.story_pack_id || ""}
          onChange={(e) => onChange({ story_pack_id: e.target.value || undefined })}
        >
          <option value="">(无 - 使用原版肉鸽事件)</option>
          {stories.map((st) => (
            <option key={st.id} value={st.id}>
              {`${st.name} (${st.id})`}
            </option>
          ))}
          {!storyInList && node.story_pack_id && (
            <option value={node.story_pack_id}>{node.story_pack_id}</option>
          )}
        </Select>
      </Field>

      {/* Single-Node S5 Custom Level Binding */}
      <Field label="单节点 S5 自制关卡绑定 (custom_level_id)" hint={node.custom_level_id ? "S5" : "可选"}>
        <Select
          compact
          mono
          value={node.custom_level_id || ""}
          onChange={(e) => onChange({ custom_level_id: e.target.value || undefined })}
        >
          <option value="">(无 - 使用 stage_id 原版关卡)</option>
          {levels.map((lv) => (
            <option key={lv.id} value={lv.id}>
              {`${lv.name} (${lv.id})`}
            </option>
          ))}
          {!levelInList && node.custom_level_id && (
            <option value={node.custom_level_id}>{node.custom_level_id}</option>
          )}
        </Select>
      </Field>
    </div>
  );
};

/* ==========================================================================
   LiveDirectorPanel — D1 + D2 Live In-Run Roguelike Map Director
   ========================================================================== */

export interface LiveDirectorPanelProps {
  themeMode: ThemeMode;
  playerId: string;
  refreshTick: number;
  stories: StoryPickerItem[];
  levels: LevelPickerItem[];
  presets: DirectorZonePreset[];
  onPresetsThemeChange?: (rogueTheme: string) => void;
  onArchiveSaved?: () => void;
  onLiveStatusChange?: (active: boolean, currentZone: number, splicesCount: number) => void;
  onSwitchToEditor?: () => void;
  onSwitchToArchives?: () => void;
}

export const LiveDirectorPanel: React.FC<LiveDirectorPanelProps> = ({
  themeMode,
  playerId,
  refreshTick,
  stories,
  levels,
  presets,
  onPresetsThemeChange,
  onArchiveSaved,
  onLiveStatusChange,
  onSwitchToEditor,
  onSwitchToArchives,
}) => {
  const { toast } = useApp();

  const [live, setLive] = useState<DirectorLiveState | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>("");
  const [busyKey, setBusyKey] = useState<string>("");

  // Zone & node selection
  const [selectedZoneIdx, setSelectedZoneIdx] = useState<number>(1);
  const [stagedFutureZone, setStagedFutureZone] = useState<number | null>(null);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("");
  const [nodeDraft, setNodeDraft] = useState<StudioMapNode | null>(null);
  const [nodeDirty, setNodeDirty] = useState<boolean>(false);

  // Canvas link mode in live director
  const [linkMode, setLinkMode] = useState<boolean>(false);
  const [linkSourceId, setLinkSourceId] = useState<string>("");

  // Seed & Ending live controls
  const [seedInput, setSeedInput] = useState<string>("");
  const [seedApplyRules, setSeedApplyRules] = useState<boolean>(true);
  const [endingInput, setEndingInput] = useState<string>("");
  const [themeEndings, setThemeEndings] = useState<DirectorEndingOption[]>([]);

  // Preset options
  const [presetClearOnBoss, setPresetClearOnBoss] = useState<boolean>(false);
  const [presetEndingId, setPresetEndingId] = useState<string>("");

  // Hot-splice controls
  const [spliceFromId, setSpliceFromId] = useState<string>("");
  const [customSpliceOpen, setCustomSpliceOpen] = useState<boolean>(false);
  const [customSpliceType, setCustomSpliceType] = useState<StudioNodeType>("BOSS");
  const [customSpliceStage, setCustomSpliceStage] = useState<string>("");
  const [customSpliceWin, setCustomSpliceWin] = useState<boolean>(true);
  const [customSpliceGold, setCustomSpliceGold] = useState<number>(30);
  const [customSpliceHope, setCustomSpliceHope] = useState<number>(6);
  const [justModifiedCurrentZone, setJustModifiedCurrentZone] = useState<boolean>(false);

  // Stage search inside live node inspector
  const [stageQuery, setStageQuery] = useState<string>("");
  const [stageResults, setStageResults] = useState<StudioStageOption[]>([]);
  const [stageSearching, setStageSearching] = useState<boolean>(false);

  // Save Archive modal
  const [archiveModalOpen, setArchiveModalOpen] = useState<boolean>(false);
  const [archiveTitle, setArchiveTitle] = useState<string>("");
  const [archiveNote, setArchiveNote] = useState<string>("");
  const [archiveOutcome, setArchiveOutcome] = useState<string>("in_progress");

  const mergedEndings = useMemo<DirectorEndingOption[]>(() => {
    const map = new Map<string, DirectorEndingOption>();
    (live?.available_endings || []).forEach((e) => map.set(e.id, e));
    themeEndings.forEach((e) => {
      if (!map.has(e.id)) map.set(e.id, e);
    });
    return [...map.values()];
  }, [live?.available_endings, themeEndings]);

  const fetchLive = useCallback(
    async (opts?: { silent?: boolean; keepZone?: boolean; selectNode?: string }) => {
      setLoading(true);
      setLoadError("");
      try {
        const state = await getDirectorLive(playerId || undefined);
        setLive(state);
        onLiveStatusChange?.(state.active, state.current_zone, state.splices_count);

        if (state.active) {
          setSeedInput(state.seed || state.rules_seed || "");
          setEndingInput(state.target_ending || "");
          onPresetsThemeChange?.(state.theme);
          void listThemeEndings(state.theme).then(setThemeEndings);

          const targetZ = opts?.keepZone
            ? selectedZoneIdx
            : state.current_zone || state.zones[0]?.zone_index || 1;
          if (!opts?.keepZone) {
            setSelectedZoneIdx(targetZ);
          }

          const matchedZone = state.zones.find((z) => z.zone_index === targetZ) || state.zones[0];
          const preferredNode =
            opts?.selectNode ||
            (matchedZone?.zone_index === state.current_zone ? state.cursor.node_id : "") ||
            matchedZone?.nodes[0]?.id ||
            "";
          if (preferredNode && matchedZone?.nodes.some((n) => n.id === preferredNode)) {
            setSelectedNodeId(preferredNode);
          } else if (matchedZone?.nodes[0]) {
            setSelectedNodeId(matchedZone.nodes[0].id);
          } else {
            setSelectedNodeId("");
          }
        }
      } catch (e: any) {
        const msg = e?.message || String(e);
        setLoadError(msg);
        if (!opts?.silent) toast(`读取局内实时导演状态失败: ${msg}`, "err");
      } finally {
        setLoading(false);
      }
    },
    [playerId, selectedZoneIdx, onLiveStatusChange, onPresetsThemeChange, toast],
  );

  useEffect(() => {
    void fetchLive({ silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerId, refreshTick]);

  // Active zone object (or virtual staged next zone)
  const activeZone = useMemo<DirectorLiveZone | null>(() => {
    if (!live) return null;
    const found = live.zones.find((z) => z.zone_index === selectedZoneIdx);
    if (found) return found;
    if (stagedFutureZone === selectedZoneIdx) {
      return {
        zone_index: selectedZoneIdx,
        name: `第 ${selectedZoneIdx} 层 (待编排)`,
        nodes: [],
        is_current: false,
        spliced_count: 0,
      };
    }
    return live.zones[0] || null;
  }, [live, selectedZoneIdx, stagedFutureZone]);

  const selectedServerNode = useMemo<StudioMapNode | null>(() => {
    if (!activeZone || !selectedNodeId) return null;
    return activeZone.nodes.find((n) => n.id === selectedNodeId) || null;
  }, [activeZone, selectedNodeId]);

  // Sync draft when server node selection changes
  useEffect(() => {
    if (!selectedServerNode) {
      setNodeDraft(null);
      setNodeDirty(false);
      return;
    }
    setNodeDraft({
      ...selectedServerNode,
      next: [...selectedServerNode.next],
      custom_rewards: selectedServerNode.custom_rewards
        ? {
            ...selectedServerNode.custom_rewards,
            relics: [...(selectedServerNode.custom_rewards.relics || [])],
            tickets: [...(selectedServerNode.custom_rewards.tickets || [])],
          }
        : null,
    });
    setNodeDirty(false);
  }, [selectedServerNode]);

  // Keep splice origin synced sensibly
  useEffect(() => {
    if (!activeZone) {
      setSpliceFromId("");
      return;
    }
    if (selectedNodeId && activeZone.nodes.some((n) => n.id === selectedNodeId)) {
      setSpliceFromId(selectedNodeId);
      return;
    }
    if (
      live &&
      activeZone.zone_index === live.current_zone &&
      live.cursor.node_id &&
      activeZone.nodes.some((n) => n.id === live.cursor.node_id)
    ) {
      setSpliceFromId(live.cursor.node_id);
      return;
    }
    setSpliceFromId(activeZone.nodes[0]?.id || "");
  }, [activeZone, selectedNodeId, live]);

  const maxZoneIdx = useMemo(() => {
    const existingMax = (live?.zones || []).reduce((m, z) => Math.max(m, z.zone_index), live?.current_zone || 1);
    return Math.max(existingMax, stagedFutureZone || 1);
  }, [live, stagedFutureZone]);

  const isEditingCurrentZone = Boolean(live && selectedZoneIdx === live.current_zone);
  const isEditingFutureZone = Boolean(live && selectedZoneIdx > live.current_zone);

  const handleCopySeed = async () => {
    const text = (live?.seed || seedInput || "").trim();
    if (!text) {
      toast("当前对局暂无固定种子", "warn");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      toast(`已复制种子码: ${text}`, "ok");
    } catch {
      toast(`种子码: ${text}`, "info");
    }
  };

  const handleApplySeed = async () => {
    const s = seedInput.trim();
    if (!s) {
      toast("请输入确定性种子码", "warn");
      return;
    }
    setBusyKey("seed");
    try {
      await updateDirectorSeed({
        player_id: playerId || undefined,
        seed: s,
        apply_to_rules: seedApplyRules,
      });
      toast(
        seedApplyRules ? `已同步确定性种子「${s}」至本局与全局规则` : `已更新本局确定性种子「${s}」`,
        "ok",
      );
      await fetchLive({ silent: true, keepZone: true, selectNode: selectedNodeId });
    } catch (e: any) {
      toast(`应用种子失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleSwitchEnding = async (triggerVictory = false) => {
    if (triggerVictory) {
      const ok = window.confirm(
        "确定立即以当前目标结局胜利结算本局肉鸽，并自动归档至种子档案库吗？",
      );
      if (!ok) return;
    }
    setBusyKey(triggerVictory ? "settle-win" : "ending");
    try {
      await updateDirectorEnding({
        player_id: playerId || undefined,
        ending_id: endingInput || undefined,
        trigger_victory_settle: triggerVictory,
      });
      if (triggerVictory) {
        toast("已触发立即胜利结算并归档本局战报！", "ok");
        onArchiveSaved?.();
      } else {
        toast(`已切换本局目标结局: ${endingInput || "默认结局"}`, "ok");
      }
      await fetchLive({ silent: true, keepZone: !triggerVictory });
    } catch (e: any) {
      toast(`${triggerVictory ? "胜利结算" : "切换结局"}失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleAddFutureZone = () => {
    const nextZ = maxZoneIdx + 1;
    setStagedFutureZone(nextZ);
    setSelectedZoneIdx(nextZ);
    setSelectedNodeId("");
    setLinkMode(false);
    setLinkSourceId("");
    toast(`已选中预编排楼层 Zone ${nextZ}，点击下方任意官方预设即可一键编排`, "ok");
  };

  const handleStampPreset = async (preset: DirectorZonePreset) => {
    setBusyKey(`preset-${preset.id}`);
    try {
      await applyDirectorZone({
        player_id: playerId || undefined,
        target_zone_idx: selectedZoneIdx,
        preset_id: preset.id,
        seed: seedInput.trim() || undefined,
        clear_run_on_boss: presetClearOnBoss,
        ending_id: presetEndingId || endingInput || undefined,
      });
      if (stagedFutureZone === selectedZoneIdx) {
        setStagedFutureZone(null);
      }
      if (isEditingCurrentZone) {
        setJustModifiedCurrentZone(true);
      }
      toast(`已将「${preset.name}」写入 Zone ${selectedZoneIdx}`, "ok");
      await fetchLive({ silent: true, keepZone: true });
    } catch (e: any) {
      toast(`应用单层预设失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleQuickSplice = async (
    template: "boss_shortcut" | "relic_shop" | "recruit_supply" | "custom_node",
  ) => {
    const fromId = spliceFromId || selectedNodeId || (isEditingCurrentZone ? live?.cursor.node_id : "");
    setBusyKey(`splice-${template}`);
    try {
      let nodePayload: any = undefined;
      if (template === "boss_shortcut") {
        nodePayload = {
          type: "BOSS",
          zone_end: true,
          clear_run_on_win: true,
          ending_id: endingInput || undefined,
        };
      } else if (template === "relic_shop") {
        nodePayload = {
          type: "SHOP",
          zone_end: false,
        };
      } else if (template === "recruit_supply") {
        nodePayload = {
          type: "TREASURE",
          zone_end: false,
        };
      } else {
        nodePayload = {
          type: customSpliceType,
          stage: customSpliceStage.trim() || undefined,
          zone_end: customSpliceWin || customSpliceType === "BOSS",
          clear_run_on_win: customSpliceWin,
          ending_id: customSpliceWin ? endingInput || undefined : undefined,
          custom_rewards:
            customSpliceGold > 0 || customSpliceHope > 0
              ? { gold: customSpliceGold, hope: customSpliceHope }
              : undefined,
        };
      }

      const res = await spliceDirectorNode({
        player_id: playerId || undefined,
        zone_idx: selectedZoneIdx,
        from_node_id: fromId || undefined,
        template,
        node: nodePayload,
      });
      const newNodeId = String(
        res?.new_node_id ?? res?.node_id ?? res?.new_node?.id ?? res?.node?.id ?? "",
      );
      if (isEditingCurrentZone) {
        setJustModifiedCurrentZone(true);
      }
      toast(`热插线成功！已在 Zone ${selectedZoneIdx} 插入新节点${newNodeId ? ` #${newNodeId}` : ""}`, "ok");
      await fetchLive({ silent: true, keepZone: true, selectNode: newNodeId || undefined });
    } catch (e: any) {
      toast(`热插线失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleSaveNodePatch = async () => {
    if (!nodeDraft) return;
    setBusyKey("save-node");
    try {
      await patchDirectorNode({
        player_id: playerId || undefined,
        zone_idx: selectedZoneIdx,
        node_id: nodeDraft.id,
        type: nodeDraft.type,
        stage: nodeDraft.stage,
        next: nodeDraft.next,
        zone_end: nodeDraft.zone_end,
        clear_run_on_win: Boolean(nodeDraft.clear_run_on_win),
        ending_id: nodeDraft.ending_id || "",
        custom_rewards: nodeDraft.custom_rewards ?? null,
        story_pack_id: nodeDraft.story_pack_id || "",
        custom_level_id: nodeDraft.custom_level_id || "",
      });
      setNodeDirty(false);
      if (isEditingCurrentZone) {
        setJustModifiedCurrentZone(true);
      }
      toast(`已热保存节点 #${nodeDraft.id}（Zone ${selectedZoneIdx}）`, "ok");
      await fetchLive({ silent: true, keepZone: true, selectNode: nodeDraft.id });
    } catch (e: any) {
      toast(`保存节点修改失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleDeleteLiveNode = async () => {
    if (!nodeDraft) return;
    if (!window.confirm(`确定从 Zone ${selectedZoneIdx} 移除节点 #${nodeDraft.id} 吗？`)) return;
    setBusyKey("delete-node");
    try {
      await patchDirectorNode({
        player_id: playerId || undefined,
        zone_idx: selectedZoneIdx,
        node_id: nodeDraft.id,
        delete: true,
      });
      if (isEditingCurrentZone) {
        setJustModifiedCurrentZone(true);
      }
      toast(`已移除节点 #${nodeDraft.id}`, "ok");
      setSelectedNodeId("");
      await fetchLive({ silent: true, keepZone: true });
    } catch (e: any) {
      toast(`删除节点失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleLiveLinkClick = async (targetId: string) => {
    if (!activeZone) return;
    if (!linkSourceId) {
      setLinkSourceId(targetId);
      setSelectedNodeId(targetId);
      return;
    }
    if (linkSourceId === targetId) {
      setLinkSourceId("");
      return;
    }
    const src = activeZone.nodes.find((n) => n.id === linkSourceId);
    if (!src) {
      setLinkSourceId("");
      return;
    }
    const exists = src.next.includes(targetId);
    const nextEdges = exists ? src.next.filter((e) => e !== targetId) : [...src.next, targetId];
    setBusyKey("link-edge");
    try {
      await patchDirectorNode({
        player_id: playerId || undefined,
        zone_idx: selectedZoneIdx,
        node_id: src.id,
        next: nextEdges,
      });
      if (isEditingCurrentZone) setJustModifiedCurrentZone(true);
      toast(exists ? `已断开连线 ${src.id} → ${targetId}` : `已连接 ${src.id} → ${targetId}`, "ok");
      setLinkSourceId("");
      await fetchLive({ silent: true, keepZone: true, selectNode: src.id });
    } catch (e: any) {
      toast(`修改连线失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const handleSearchLiveStages = async () => {
    setStageSearching(true);
    try {
      const list = await searchDirectorStages(live?.theme || "rogue_5", stageQuery);
      setStageResults(list);
    } catch (e: any) {
      toast(`查询关卡失败: ${e.message}`, "err");
    } finally {
      setStageSearching(false);
    }
  };

  const openSaveArchiveModal = () => {
    setArchiveTitle(
      `${live?.theme_name || "集成战略"} Zone ${live?.current_zone || 1}${live?.seed ? ` · ${live.seed}` : ""}`,
    );
    setArchiveNote("");
    setArchiveOutcome("in_progress");
    setArchiveModalOpen(true);
  };

  const handleConfirmSaveArchive = async () => {
    setBusyKey("save-archive");
    try {
      await saveDirectorArchive({
        player_id: playerId || undefined,
        title: archiveTitle,
        note: archiveNote,
        outcome: archiveOutcome,
      });
      setArchiveModalOpen(false);
      toast("已将本局地图与种子归档至档案库！", "ok");
      onArchiveSaved?.();
    } catch (e: any) {
      toast(`归档失败: ${e.message}`, "err");
    } finally {
      setBusyKey("");
    }
  };

  const updateDraft = (patch: Partial<StudioMapNode>) => {
    setNodeDraft((prev) => (prev ? { ...prev, ...patch } : prev));
    setNodeDirty(true);
  };

  // Standby when no active run (still renders Scripted Triggers below so rules can be armed pre-run!)
  if (!live || !live.active) {
    return (
      <div className="flex flex-col gap-3">
        <Panel
          title="局内实时肉鸽导演 · STANDBY"
          code="D1 // LIVE DIRECTOR"
          accent="yellow"
          reticle
          actions={
            <Button
              variant="secondary"
              size="xs"
              loading={loading}
              onClick={() => void fetchLive({ silent: false })}
            >
              <RefreshCw size={11} />
              重新检测
            </Button>
          }
        >
          <EmptyState
            icon={<Radio size={28} />}
            title={loadError ? "局内导演连接异常" : "当前未检测到进行中的肉鸽对局"}
            description={
              loadError
                ? `错误详情: ${loadError}（请确认后端服务已启动并已加载导演路由）`
                : `玩家 ${playerId || "default"} 当前未处于集成战略对局内。你可先在下方预部署「条件剧本触发器」，并在游戏内进入任意主题肉鸽后点击「重新检测」。`
            }
            action={
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <Button variant="primary" size="sm" loading={loading} onClick={() => void fetchLive()}>
                  <RefreshCw size={12} />
                  刷新对局状态
                </Button>
                {onSwitchToArchives && (
                  <Button variant="cyan" size="sm" onClick={onSwitchToArchives}>
                    <Archive size={12} />
                    打开种子地图档案库
                  </Button>
                )}
                {onSwitchToEditor && (
                  <Button variant="secondary" size="sm" onClick={onSwitchToEditor}>
                    <Compass size={12} />
                    前往离线地图包编辑器
                  </Button>
                )}
              </div>
            }
          />
        </Panel>

        <DirectorTriggersPanel
          playerId={playerId}
          refreshTick={refreshTick}
          liveActive={false}
          stories={stories}
          endings={mergedEndings}
        />
      </div>
    );
  }

  const allZoneNumbers = [
    ...new Set([
      ...live.zones.map((z) => z.zone_index),
      ...(stagedFutureZone ? [stagedFutureZone] : []),
    ]),
  ].sort((a, b) => a - b);

  const selectedMeta = nodeDraft ? nodeMeta(nodeDraft.type) : null;

  return (
    <div className="flex flex-col gap-3">
      {/* 1. Live Telemetry Banner */}
      <div className="ak-panel ak-reticle border-t-2 border-t-[var(--accent-emerald)] px-3.5 py-2.5 flex flex-col gap-2.5">
        {/* Top Row: Active Status + Resource Pills + Archive CTA */}
        <div className="flex items-center justify-between gap-2.5 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap min-w-0">
            <Badge tone="emerald">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-emerald)] ak-pulse-dot" />
              LIVE RUN
            </Badge>
            <Badge tone="cyan">{`${live.theme} · ${live.theme_name}`}</Badge>
            <Badge tone="yellow">{`Zone ${live.current_zone}`}</Badge>
            <Badge tone="neutral">
              {`光标 #${live.cursor.node_id || "--"}${
                live.cursor.x != null && live.cursor.y != null
                  ? ` (${live.cursor.x},${live.cursor.y})`
                  : ""
              }`}
            </Badge>
            <Badge tone={live.splices_count > 0 ? "amber" : "neutral"}>
              {`热插线 ×${live.splices_count}`}
            </Badge>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Compact Resource Telemetry Pills */}
            <div className="flex items-center gap-2 px-2.5 py-1 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] ak-mono text-[11px]">
              <span className="text-[var(--text-muted)]">
                锭 <strong className="text-[var(--accent-amber)]">{live.resources.gold}</strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span className="text-[var(--text-muted)]">
                希望 <strong className="text-[var(--accent-cyan)]">{live.resources.hope}</strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span className="text-[var(--text-muted)]">
                生命{" "}
                <strong className="text-[var(--accent-emerald)]">
                  {live.resources.hp_current}/{live.resources.hp_max || live.resources.hp_current}
                </strong>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span className="text-[var(--text-muted)]">
                护盾 <strong className="text-[var(--text-primary)]">{live.resources.shield}</strong>
              </span>
            </div>

            <Button variant="cyan" size="sm" onClick={openSaveArchiveModal}>
              <Archive size={12} />
              收藏本局地图到档案库
            </Button>
            <Button
              variant="ghost"
              size="sm"
              loading={loading}
              onClick={() => void fetchLive({ keepZone: true, selectNode: selectedNodeId })}
              title="刷新局内实时状态"
            >
              <RefreshCw size={12} />
            </Button>
          </div>
        </div>

        {/* Bottom Row: Deterministic Seed Control & Live Ending Switcher */}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
          {/* Deterministic Seed Bar */}
          <div className="flex items-center gap-1.5 flex-wrap p-2 bg-[var(--bg-inset)]/65 border border-[var(--border-default)] rounded-[2px]">
            <span className="ak-mono text-[10px] uppercase tracking-wider text-[var(--text-dim)] px-1 shrink-0">
              SEED
            </span>
            <Input
              compact
              mono
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value)}
              placeholder="输入确定性种子，如 RHODES-777"
              className="!w-[165px] sm:!w-[195px]"
            />
            <Button variant="ghost" size="xs" onClick={() => void handleCopySeed()} title="复制当前种子">
              <Copy size={11} />
              复制
            </Button>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] px-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={seedApplyRules}
                onChange={(e) => setSeedApplyRules(e.target.checked)}
                className="accent-[var(--accent-cyan)]"
              />
              <span>同步全局规则</span>
            </label>
            <Button
              variant="secondary"
              size="xs"
              loading={busyKey === "seed"}
              onClick={() => void handleApplySeed()}
              className="ml-auto"
            >
              <Check size={11} />
              应用种子
            </Button>
          </div>

          {/* Target Ending Switcher + Instant Victory Settle */}
          <div className="flex items-center gap-1.5 flex-wrap p-2 bg-[var(--bg-inset)]/65 border border-[var(--border-default)] rounded-[2px]">
            <span className="ak-mono text-[10px] uppercase tracking-wider text-[var(--text-dim)] px-1 shrink-0">
              ENDING
            </span>
            <Select
              compact
              mono
              value={endingInput}
              onChange={(e) => setEndingInput(e.target.value)}
              className="!w-[180px] sm:!w-[215px]"
            >
              <option value="">(默认主线结局)</option>
              {mergedEndings.map((ed) => (
                <option key={ed.id} value={ed.id}>
                  {ed.name ? `${ed.name} (${ed.id})` : ed.id}
                </option>
              ))}
              {endingInput && !mergedEndings.some((e) => e.id === endingInput) && (
                <option value={endingInput}>{endingInput}</option>
              )}
            </Select>
            <Button
              variant="secondary"
              size="xs"
              loading={busyKey === "ending"}
              onClick={() => void handleSwitchEnding(false)}
            >
              <Flag size={11} />
              切换结局
            </Button>
            <Button
              variant="primary"
              size="xs"
              chamfer
              loading={busyKey === "settle-win"}
              onClick={() => void handleSwitchEnding(true)}
              className="ml-auto"
            >
              <Trophy size={11} />
              立即胜利结算并归档
            </Button>
          </div>
        </div>
      </div>

      {/* 2. Zone Selector + 5 Official-Topology Per-Zone Presets */}
      <Panel
        title="楼层选择 & 5 套官方拓扑单层预设"
        code={`TARGET: ZONE ${selectedZoneIdx}`}
        accent={isEditingFutureZone ? "emerald" : "yellow"}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {isEditingFutureZone ? (
              <Badge tone="emerald">预编排未来层 · 进层无缝生效</Badge>
            ) : isEditingCurrentZone ? (
              <Badge tone="amber">当前层实时热编排</Badge>
            ) : (
              <Badge tone="neutral">历史楼层</Badge>
            )}
          </div>
        }
        bodyClassName="flex flex-col gap-2.5"
      >
        {/* Zone Selector Row */}
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-1.5 flex-wrap">
            {allZoneNumbers.map((zNum) => {
              const zObj = live.zones.find((z) => z.zone_index === zNum);
              const active = zNum === selectedZoneIdx;
              const isCur = zNum === live.current_zone;
              const isStaged = !zObj && zNum === stagedFutureZone;
              return (
                <button
                  key={zNum}
                  type="button"
                  onClick={() => {
                    setSelectedZoneIdx(zNum);
                    setLinkSourceId("");
                    const nextZ = live.zones.find((z) => z.zone_index === zNum);
                    setSelectedNodeId(
                      isCur && live.cursor.node_id
                        ? live.cursor.node_id
                        : nextZ?.nodes[0]?.id || "",
                    );
                  }}
                  className={`ak-mono h-7 px-2.5 text-[11.5px] rounded-[2px] border inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--border-strong)] font-semibold shadow-[inset_0_-2px_0_var(--active-bar)]"
                      : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-default)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {isCur && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-cyan)] shrink-0" />
                  )}
                  <span>Zone {zNum}</span>
                  <span className="opacity-70">
                    {isStaged ? "(待编排)" : `(${zObj?.nodes.length ?? 0})`}
                  </span>
                </button>
              );
            })}
            <Button variant="cyan" size="xs" onClick={handleAddFutureZone}>
              <Plus size={11} />
              预编排下一层 (Zone {maxZoneIdx + 1})
            </Button>
          </div>

          {/* Preset Stamp Options */}
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
              <ToggleSwitch
                checked={presetClearOnBoss}
                accent="yellow"
                ariaLabel="Boss节点打完即通关"
                onChange={setPresetClearOnBoss}
              />
              <span>Boss 节点打完即通关</span>
            </div>
            {presetClearOnBoss && (
              <Select
                compact
                mono
                value={presetEndingId}
                onChange={(e) => setPresetEndingId(e.target.value)}
                className="!w-[165px]"
              >
                <option value="">(沿用目标结局)</option>
                {mergedEndings.map((ed) => (
                  <option key={ed.id} value={ed.id}>
                    {ed.name || ed.id}
                  </option>
                ))}
              </Select>
            )}
          </div>
        </div>

        {/* 5 Preset Cards Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
          {presets.slice(0, 5).map((preset) => {
            const isExpress = preset.id === "official_boss_express";
            const isBusy = busyKey === `preset-${preset.id}`;
            return (
              <div
                key={preset.id}
                className={`p-2.5 rounded-[2px] border flex flex-col justify-between gap-2 transition-colors ${
                  isExpress
                    ? "bg-[var(--bg-elevated)] border-[var(--accent-amber-border)]"
                    : "bg-[var(--bg-inset)]/70 border-[var(--border-default)] hover:border-[var(--border-strong)]"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-1.5 mb-1">
                    <span className="text-[12px] font-semibold text-[var(--text-primary)] truncate">
                      {preset.name}
                    </span>
                    <Badge tone={isExpress ? "crimson" : "neutral"}>
                      {preset.node_count} 格
                    </Badge>
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)] leading-snug line-clamp-2">
                    {preset.tagline || preset.description}
                  </div>
                </div>
                <Button
                  variant={isExpress ? "primary" : "secondary"}
                  size="xs"
                  loading={isBusy}
                  onClick={() => void handleStampPreset(preset)}
                  className="w-full"
                >
                  <Sparkles size={11} />
                  套用到 Zone {selectedZoneIdx}
                </Button>
              </div>
            );
          })}
        </div>
      </Panel>

      {/* 3. Hot-Splice Quick Action Bar */}
      <div className="ak-panel px-3 py-2.5 flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="ak-mono text-[10.5px] font-bold tracking-[0.12em] uppercase text-[var(--text-muted)] flex items-center gap-1.5">
              <Zap size={12} className="text-[var(--accent-amber)]" />
              当前层临时热插线 (HOT-SPLICE)
            </span>

            <div className="flex items-center gap-1.5">
              <span className="text-[11px] text-[var(--text-dim)]">接出起点:</span>
              <Select
                compact
                mono
                value={spliceFromId}
                onChange={(e) => setSpliceFromId(e.target.value)}
                className="!w-[130px]"
              >
                <option value="">(自动选当前格)</option>
                {(activeZone?.nodes || []).map((n) => (
                  <option key={n.id} value={n.id}>
                    {`#${n.id} ${nodeMeta(n.type).short}${n.id === live.cursor.node_id ? " ★当前" : ""}`}
                  </option>
                ))}
              </Select>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <Button
              variant="primary"
              size="xs"
              chamfer
              loading={busyKey === "splice-boss_shortcut"}
              onClick={() => void handleQuickSplice("boss_shortcut")}
            >
              <Zap size={11} />
              一键插直通终局 Boss 捷径 (打完即通关)
            </Button>
            <Button
              variant="cyan"
              size="xs"
              loading={busyKey === "splice-relic_shop"}
              onClick={() => void handleQuickSplice("relic_shop")}
            >
              <ShoppingBag size={11} />
              临时插藏品商店
            </Button>
            <Button
              variant="secondary"
              size="xs"
              loading={busyKey === "splice-recruit_supply"}
              onClick={() => void handleQuickSplice("recruit_supply")}
            >
              <Ticket size={11} />
              临时插免费招募补给
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setCustomSpliceOpen((v) => !v)}
            >
              <Wrench size={11} />
              自定义热插线
              {customSpliceOpen ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
            </Button>
          </div>
        </div>

        {/* Custom Hot-Splice Drawer */}
        {customSpliceOpen && (
          <div className="pt-2 border-t border-[var(--border-subtle)] grid grid-cols-2 sm:grid-cols-6 gap-2 items-end bg-[var(--bg-inset)]/55 p-2.5 rounded-[2px]">
            <Field label="新节点类型">
              <Select
                compact
                value={customSpliceType}
                onChange={(e) => setCustomSpliceType(e.target.value as StudioNodeType)}
              >
                {STUDIO_NODE_TYPE_LIST.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.short} · {m.key}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="指定关卡 ID" hint="留空随机">
              <Input
                compact
                mono
                value={customSpliceStage}
                onChange={(e) => setCustomSpliceStage(e.target.value)}
                placeholder="如 ro5_b_1"
              />
            </Field>
            <Field label="附加源石锭">
              <Input
                type="number"
                compact
                mono
                min={0}
                value={customSpliceGold}
                onChange={(e) => setCustomSpliceGold(Math.max(0, Math.round(safeNum(e.target.value, 0))))}
              />
            </Field>
            <Field label="附加希望">
              <Input
                type="number"
                compact
                mono
                min={0}
                value={customSpliceHope}
                onChange={(e) => setCustomSpliceHope(Math.max(0, Math.round(safeNum(e.target.value, 0))))}
              />
            </Field>
            <div className="flex items-center justify-between gap-2 h-[28px] px-2 border border-[var(--border-default)] bg-[var(--bg-elevated)] rounded-[2px]">
              <span className="text-[11px] text-[var(--text-secondary)]">打完即通关</span>
              <ToggleSwitch
                checked={customSpliceWin}
                accent="yellow"
                ariaLabel="自定义节点打完即通关"
                onChange={setCustomSpliceWin}
              />
            </div>
            <Button
              variant="primary"
              size="sm"
              loading={busyKey === "splice-custom_node"}
              onClick={() => void handleQuickSplice("custom_node")}
            >
              <Plus size={12} />
              执行插入
            </Button>
          </div>
        )}

        {/* Current-floor hot-splice sync banner */}
        {isEditingCurrentZone && (
          <Banner tone={justModifiedCurrentZone ? "ok" : "info"}>
            已实时写入服务端当前层；若游戏内尚未重绘新连线，退回肉鸽大厅再点继续探索（或走完当前格）即可立即看到新路线。编排下一层则进层无缝生效。
          </Banner>
        )}
      </div>

      {/* 4. Interactive Live Map Canvas + Right Live Node Hot-Patch Inspector */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_364px] gap-3 items-stretch">
        {/* Left: Live Zone Canvas */}
        <Panel
          title={`Zone ${selectedZoneIdx} 实时拓扑画布`}
          code={activeZone ? `${activeZone.nodes.length} NODES` : "EMPTY"}
          accent="cyan"
          reticle
          noPad
          actions={
            <div className="flex items-center gap-1.5">
              <Button
                variant={linkMode ? "primary" : "secondary"}
                size="xs"
                loading={busyKey === "link-edge"}
                onClick={() => {
                  setLinkMode((m) => !m);
                  setLinkSourceId("");
                }}
              >
                <Link2 size={11} />
                {linkMode ? "退出连线" : "热连线模式"}
              </Button>
            </div>
          }
          className="min-w-0"
        >
          <div className="px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)]/70 flex items-center justify-between gap-2 text-[11px]">
            <span
              className={
                linkMode
                  ? "text-[var(--accent-yellow)] endfield:text-[#7c6500] font-medium"
                  : "text-[var(--text-muted)]"
              }
            >
              {linkMode
                ? linkSourceId
                  ? `已选起点 #${linkSourceId}，点击目标节点即时写入/断开热连线`
                  : "热连线模式：点击源节点，再点击目标节点即时写入服务端"
                : "点击任意节点在右侧热改类型、关卡、自定义奖励、S3 剧情、S5 关卡或通关触发"}
            </span>
            <span className="ak-mono text-[10px] text-[var(--text-dim)] hidden sm:inline">
              青环=当前格 · 金虚线=热插线 · 奖/剧/S5=节点扩展
            </span>
          </div>

          <div className="p-2.5 bg-[var(--bg-canvas)]/55">
            <MapSvgCanvas
              nodes={activeZone?.nodes || []}
              selectedNodeId={selectedNodeId}
              cursorNodeId={isEditingCurrentZone ? live.cursor.node_id : ""}
              linkMode={linkMode}
              linkSourceId={linkSourceId}
              readOnlyDrag
              theme={themeMode}
              onSelectNode={setSelectedNodeId}
              onLinkClick={(nid) => void handleLiveLinkClick(nid)}
              emptyText={`Zone ${selectedZoneIdx} 暂无节点，点击上方 5 套官方拓扑预设即可一键生成`}
            />
          </div>

          {/* Compact Tactical Micro-Badge Legend */}
          <div className="px-3 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/40 flex items-center gap-x-3.5 gap-y-1 flex-wrap text-[11px] text-[var(--text-secondary)]">
            <span className="inline-flex items-center gap-1">
              <Badge tone="cyan">当前</Badge> 玩家所在格
            </span>
            <span className="inline-flex items-center gap-1">
              <Badge tone="crimson">★</Badge> 打完即通关
            </span>
            <span className="inline-flex items-center gap-1">
              <Badge tone="amber">奖</Badge> 自定义奖励
            </span>
            <span className="inline-flex items-center gap-1">
              <Badge tone="neutral">剧</Badge> S3 剧情绑定
            </span>
            <span className="inline-flex items-center gap-1">
              <Badge tone="cyan">S5</Badge> 自制关卡绑定
            </span>
            <span className="inline-flex items-center gap-1 text-[var(--accent-amber)] ak-mono text-[10.5px]">
              - - - 金色虚线 = 热插捷径
            </span>
          </div>
        </Panel>

        {/* Right: Live Node Hot-Patch Inspector */}
        <Panel
          title="局内节点热改检查器"
          code={nodeDraft ? `NODE #${nodeDraft.id}` : "INSPECTOR"}
          accent={nodeDraft ? "yellow" : "none"}
          actions={
            nodeDirty && (
              <Badge tone="yellow">待保存</Badge>
            )
          }
          bodyClassName="flex flex-col gap-2.5 max-h-[760px] overflow-y-auto ak-scroll"
        >
          {!nodeDraft ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 px-4 border border-dashed border-[var(--border-default)] rounded-[2px] bg-[var(--bg-inset)]/50">
              <GitBranch size={22} className="text-[var(--text-dim)] mb-2" />
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">未选中节点</div>
              <p className="text-[11.5px] text-[var(--text-muted)] mt-1 mb-0">
                点击左侧任意节点即可热修改节点类型、关卡、自定义奖励、S3 剧情、S5 自制关卡或打完即通关。
              </p>
            </div>
          ) : (
            <>
              {/* Node Telemetry Header */}
              <div className="grid grid-cols-3 gap-1.5 p-2 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px]">
                <div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">NODE ID</div>
                  <div className="ak-mono text-[13px] font-bold text-[var(--accent-cyan)]">
                    #{nodeDraft.id}
                  </div>
                </div>
                <div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">COORD</div>
                  <div className="ak-mono text-[13px] font-bold text-[var(--text-primary)]">
                    ({nodeDraft.x}, {nodeDraft.y})
                  </div>
                </div>
                <div>
                  <div className="ak-mono text-[9.5px] text-[var(--text-dim)]">TAG</div>
                  <div className="mt-0.5">
                    {isEditingCurrentZone && nodeDraft.id === live.cursor.node_id ? (
                      <Badge tone="cyan">当前格</Badge>
                    ) : nodeDraft.spliced ? (
                      <Badge tone="amber">热插线</Badge>
                    ) : (
                      <Badge tone="neutral">原生格</Badge>
                    )}
                  </div>
                </div>
              </div>

              {/* Node Type */}
              <Field label="节点类型" hint={selectedMeta?.short}>
                <Select
                  compact
                  value={nodeDraft.type}
                  onChange={(e) => updateDraft({ type: e.target.value as StudioNodeType })}
                >
                  {STUDIO_NODE_TYPE_LIST.map((m) => (
                    <option key={m.key} value={m.key}>
                      {m.label}
                    </option>
                  ))}
                </Select>
              </Field>

              {/* Zone End Switch */}
              <div className="flex items-center justify-between gap-2.5 p-2 bg-[var(--bg-elevated)]/70 border border-[var(--border-default)] rounded-[2px]">
                <div className="min-w-0">
                  <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                    层终点标记 (zone_end ★)
                  </div>
                  <div className="text-[10.5px] text-[var(--text-muted)]">
                    标记为当前层终点出口节点
                  </div>
                </div>
                <ToggleSwitch
                  checked={nodeDraft.zone_end}
                  accent="yellow"
                  ariaLabel="层终点标记"
                  onChange={(v) => updateDraft({ zone_end: v })}
                />
              </div>

              {/* Stage ID & Search */}
              <div className="flex flex-col gap-1.5">
                <Field label="关卡 ID (stage)" hint="留空保持/随机">
                  <Input
                    compact
                    mono
                    value={nodeDraft.stage}
                    onChange={(e) => updateDraft({ stage: e.target.value })}
                    placeholder="如 ro5_b_1 或留空"
                  />
                </Field>
                <div className="flex gap-1">
                  <Input
                    compact
                    value={stageQuery}
                    onChange={(e) => setStageQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void handleSearchLiveStages();
                    }}
                    placeholder={`搜 ${live.theme} 关卡...`}
                  />
                  <Button
                    variant="secondary"
                    size="xs"
                    loading={stageSearching}
                    onClick={() => void handleSearchLiveStages()}
                  >
                    <Search size={11} />
                    查关
                  </Button>
                </div>
                {stageResults.length > 0 && (
                  <div className="max-h-[104px] overflow-y-auto ak-scroll border border-[var(--border-default)] bg-[var(--bg-inset)] rounded-[2px] divide-y divide-[var(--border-subtle)]">
                    {stageResults.map((st) => (
                      <button
                        key={st.stage_id}
                        type="button"
                        onClick={() => updateDraft({ stage: st.stage_id })}
                        className="w-full px-2 py-1 text-left flex items-center justify-between gap-2 hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <span className="text-[11px] text-[var(--text-primary)] truncate">
                          <strong>{st.code ? `${st.code} ` : ""}</strong>
                          {st.name}
                        </span>
                        <span className="ak-mono text-[9.5px] text-[var(--text-dim)] shrink-0">
                          {st.stage_id}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Extended D1/D2/D3 Config: Instant Win, Custom Rewards, S3 Story, S5 Level */}
              <NodeExtendedConfigEditor
                node={nodeDraft}
                theme={live.theme}
                endings={mergedEndings}
                stories={stories}
                levels={levels}
                onChange={updateDraft}
              />

              {/* Outgoing Edges Toggles */}
              <div className="flex flex-col gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                    出边连线 (next)
                  </span>
                  <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                    {nodeDraft.next.length} 条
                  </span>
                </div>
                <div className="flex items-center gap-1 flex-wrap max-h-[84px] overflow-y-auto ak-scroll p-1.5 bg-[var(--bg-inset)]/60 border border-[var(--border-default)] rounded-[2px]">
                  {(activeZone?.nodes || [])
                    .filter((o) => o.id !== nodeDraft.id)
                    .map((o) => {
                      const linked = nodeDraft.next.includes(o.id);
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() =>
                            updateDraft({
                              next: linked
                                ? nodeDraft.next.filter((e) => e !== o.id)
                                : [...nodeDraft.next, o.id],
                            })
                          }
                          className={`ak-mono px-1.5 py-0.5 text-[10.5px] rounded-[2px] border transition-colors cursor-pointer ${
                            linked
                              ? "bg-[var(--accent-cyan-soft)] text-[var(--accent-cyan)] border-[var(--accent-cyan-border)] font-semibold"
                              : "bg-[var(--bg-panel)] text-[var(--text-dim)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                          }`}
                        >
                          {linked ? `→ #${o.id}` : `#${o.id}`}
                        </button>
                      );
                    })}
                </div>
              </div>

              {/* Save / Delete Footer */}
              <div className="flex items-center gap-2 pt-2 border-t border-[var(--border-default)]">
                <Button
                  variant="primary"
                  size="sm"
                  chamfer
                  loading={busyKey === "save-node"}
                  onClick={() => void handleSaveNodePatch()}
                  className="flex-1"
                >
                  <Save size={12} />
                  保存节点修改
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  loading={busyKey === "delete-node"}
                  onClick={() => void handleDeleteLiveNode()}
                  title="删除此节点"
                >
                  <Trash2 size={12} />
                </Button>
              </div>
            </>
          )}
        </Panel>
      </div>

      {/* 5. Module 2C-1: Conditional Scripted Triggers & Live Trigger Log */}
      <DirectorTriggersPanel
        playerId={playerId}
        refreshTick={refreshTick}
        liveActive={live.active}
        liveTheme={live.theme}
        liveTriggerLog={live.trigger_log}
        liveFiredTriggers={live.fired_triggers}
        stories={stories}
        endings={mergedEndings}
        onFired={() => void fetchLive({ silent: true, keepZone: true, selectNode: selectedNodeId })}
      />

      {/* Save Run Archive Modal */}
      <Modal
        open={archiveModalOpen}
        onClose={() => setArchiveModalOpen(false)}
        title="收藏本局肉鸽地图到种子档案库"
        code="D3 // ARCHIVE RUN"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setArchiveModalOpen(false)}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              chamfer
              loading={busyKey === "save-archive"}
              onClick={() => void handleConfirmSaveArchive()}
            >
              <Archive size={12} />
              确认归档
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <Field label="档案标题 (title)">
            <Input
              value={archiveTitle}
              onChange={(e) => setArchiveTitle(e.target.value)}
              placeholder="例如：界园胡局双国王速通"
            />
          </Field>
          <Field label="归档状态标签 (outcome)">
            <Select value={archiveOutcome} onChange={(e) => setArchiveOutcome(e.target.value)}>
              <option value="in_progress">探索留档 (in_progress)</option>
              <option value="victory">胜利通关 (victory)</option>
              <option value="give_up">放弃留档 (give_up)</option>
            </Select>
          </Field>
          <Field label="战术备注 (note)" hint="可选">
            <Input
              value={archiveNote}
              onChange={(e) => setArchiveNote(e.target.value)}
              placeholder="记录关键藏品、路线特点或想复用的种子亮点"
            />
          </Field>
          <div className="p-2.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] text-[11.5px] text-[var(--text-muted)] flex items-center gap-2">
            <BookOpen size={13} className="text-[var(--accent-cyan)] shrink-0" />
            <span>
              将完整快照当前对局全部楼层拓扑、热插线记录、确定性种子、藏品/阵容与关联 DPS 战报，可随时转为可编辑地图包或导出 PNG 战报卡。
            </span>
          </div>
        </div>
      </Modal>
    </div>
  );
};

// Keep Layers icon referenced cleanly if used by future badges
export const _LIVE_DIRECTOR_ICONS = { Layers };
