import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Check, PlaneLanding, Search, Sparkles, Users } from "lucide-react";
import { api, clampStars, qp } from "../api/client";
import {
  getPortraitIndex,
  resolvePortraitUrl,
  type PortraitCharEntry,
  type PortraitTransform,
} from "../api/extApi";
import {
  Badge,
  Button,
  EmptyState,
  Input,
  OperatorClassIcon,
  PageHeader,
  SegmentedControl,
} from "../components";
import { useApp } from "../store/appStore";
import type { Rlv2StateData } from "./core/rlv2Types";

interface SpecialOpRecord {
  char_id: string;
  name: string;
  appellation?: string;
  rarity: string;
  stars: number;
  profession: string;
  profession_cn: string;
  skills_count: number;
  max_evolve: number;
  max_level: number;
  has_missing_e2_art?: boolean;
  group: GroupKey;
}

type GroupKey = "elite_6star" | "elite_5star" | "special_npc" | "reserve";
type FilterKey = "all" | GroupKey;

interface SpecialOpsCatalogResp {
  ok?: boolean;
  total: number;
  groups: Record<GroupKey, SpecialOpRecord[]>;
  items: SpecialOpRecord[];
}

interface GroupMeta {
  key: GroupKey;
  code: string;
  title: string;
  subtitle: string;
  railClass: string;
  starColor: string;
  badgeTone: "amber" | "yellow" | "crimson" | "cyan";
}

const GROUP_ORDER: GroupMeta[] = [
  {
    key: "elite_6star",
    code: "ELITE-06",
    title: "6★ 精英干员",
    subtitle: "集成战略限定高阶精英干员（满级满技能直降）",
    railClass: "ak-rarity-rail-6",
    starColor: "text-[var(--rarity-6-start)]",
    badgeTone: "amber",
  },
  {
    key: "elite_5star",
    code: "ELITE-05",
    title: "5★ 精英干员",
    subtitle: "罗德岛精英外勤小队成员",
    railClass: "ak-rarity-rail-5",
    starColor: "text-[var(--rarity-5)]",
    badgeTone: "yellow",
  },
  {
    key: "special_npc",
    code: "NPC-SP",
    title: "特殊 NPC / 联动单位",
    subtitle: "模式专属 NPC、领主与“暴躁铁皮”战术装置",
    railClass: "ak-rarity-rail-npc",
    starColor: "text-[var(--rarity-npc)]",
    badgeTone: "crimson",
  },
  {
    key: "reserve",
    code: "RES-03/04",
    title: "预备干员",
    subtitle: "集成战略临时招募预备干员梯队",
    railClass: "ak-rarity-rail-reserve",
    starColor: "text-[var(--rarity-reserve)]",
    badgeTone: "cyan",
  },
];

function buildThumbTransformStyle(t?: PortraitTransform): React.CSSProperties | undefined {
  if (!t) return undefined;
  const tx = Math.max(-16, Math.min(16, Math.round((Number(t.offset_x) || 0) * 0.1)));
  const ty = Math.max(-16, Math.min(16, Math.round((Number(t.offset_y) || 0) * 0.1)));
  const sc = Math.max(0.85, Math.min(1.75, Number(t.scale) || 1));
  const sx = t.flip_x ? -sc : sc;
  if (tx === 0 && ty === 0 && sx === 1 && sc === 1) return undefined;
  return {
    transform: `translate(${tx}px, ${ty}px) scale(${sx}, ${sc})`,
  };
}

export default function SpecialOpsView() {
  const { playerId, refreshTick, getPlayerEpoch, isStaleEpoch, toast } = useApp();

  const [catalog, setCatalog] = useState<SpecialOpsCatalogResp | null>(null);
  const [portraitMap, setPortraitMap] = useState<Record<string, PortraitCharEntry>>({});
  const [failedPortraits, setFailedPortraits] = useState<Record<string, boolean>>({});
  const [rlv2Active, setRlv2Active] = useState<boolean | null>(null);
  const [rlv2Theme, setRlv2Theme] = useState<string>("");
  const [filterGroup, setFilterGroup] = useState<FilterKey>("all");
  const [search, setSearch] = useState<string>("");
  const [injectingId, setInjectingId] = useState<string>("");
  const [injectedMap, setInjectedMap] = useState<Record<string, string>>({});

  const loadData = useCallback(async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const [cat, rlv2, pIndex] = await Promise.all([
        api<SpecialOpsCatalogResp>("/api/admin/special-ops"),
        reqPlayer
          ? api<Rlv2StateData>(`/api/admin/rlv2/state${qp({ player_id: reqPlayer })}`).catch(
              () => null,
            )
          : Promise.resolve(null),
        getPortraitIndex().catch(() => null),
      ]);
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setCatalog(cat);
      if (pIndex && pIndex.char_map) {
        setPortraitMap(pIndex.char_map);
        setFailedPortraits({});
      }
      if (rlv2) {
        setRlv2Active(Boolean(rlv2.active));
        setRlv2Theme(rlv2.theme_name || rlv2.theme || "");
      }
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`加载特殊干员名录失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch, toast]);

  useEffect(() => {
    setInjectedMap({});
    void loadData();
  }, [loadData, refreshTick]);

  const handleInject = async (op: SpecialOpRecord) => {
    if (injectingId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setInjectingId(op.char_id);
    try {
      const res = await api<{ name: string; char_id: string; inst_id: string | number }>(
        "/api/admin/rlv2/troop",
        {
          method: "POST",
          body: {
            player_id: reqPlayer,
            action: "inject_char",
            char_id: op.char_id,
            free: true,
          },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setInjectedMap((prev) => ({ ...prev, [op.char_id]: String(res.inst_id) }));
      setRlv2Active(true);
      toast(`已空降 ${res.name} (${res.char_id}) 至肉鸽小队 #${res.inst_id}`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`空降失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setInjectingId("");
    }
  };

  const normalizedQuery = search.trim().toLowerCase();

  const matchedPortraitCount = useMemo(() => {
    if (!catalog?.items?.length) return 0;
    return catalog.items.filter(
      (op) => Boolean(portraitMap[op.char_id]) && !failedPortraits[op.char_id],
    ).length;
  }, [catalog, portraitMap, failedPortraits]);

  const visibleGroups = useMemo(() => {
    if (!catalog) return [];
    return GROUP_ORDER.filter((g) => filterGroup === "all" || filterGroup === g.key)
      .map((meta) => {
        const ops = (catalog.groups?.[meta.key] ?? []).filter((op) => {
          if (!normalizedQuery) return true;
          const hay =
            `${op.name} ${op.appellation ?? ""} ${op.char_id} ${op.profession_cn} ${op.profession}`.toLowerCase();
          return hay.includes(normalizedQuery);
        });
        return { meta, ops };
      })
      .filter((entry) => entry.ops.length > 0);
  }, [catalog, filterGroup, normalizedQuery]);

  const filterOptions = useMemo(() => {
    const g = catalog?.groups;
    return [
      { value: "all" as FilterKey, label: `全部 ${catalog?.total ?? 30}` },
      { value: "elite_6star" as FilterKey, label: `6★ 精英 (${g?.elite_6star?.length ?? 0})` },
      { value: "elite_5star" as FilterKey, label: `5★ 精英 (${g?.elite_5star?.length ?? 0})` },
      { value: "special_npc" as FilterKey, label: `特殊 NPC (${g?.special_npc?.length ?? 0})` },
      { value: "reserve" as FilterKey, label: `预备干员 (${g?.reserve?.length ?? 0})` },
    ];
  }, [catalog]);

  return (
    <div className="space-y-3">
      <PageHeader
        compact
        code="05 // SPECIAL OPERATOR DOSSIER"
        title="限定特殊干员档案"
        subtitle="收录全部 30 名模式限定精英干员、预备干员与特殊 NPC，支持 0 希望免费满练空降当前肉鸽小队"
        badge={
          <div className="flex items-center gap-1.5 flex-wrap">
            <Badge tone="yellow">共 {catalog?.total ?? 30} 名</Badge>
            {matchedPortraitCount > 0 && (
              <Badge tone="cyan">本地立绘 {matchedPortraitCount} 名</Badge>
            )}
            {rlv2Active !== null && (
              <Badge tone={rlv2Active ? "emerald" : "neutral"}>
                {rlv2Active ? `可空降 · ${rlv2Theme}` : "当前无进行中肉鸽"}
              </Badge>
            )}
          </div>
        }
      />

      {/* Compact Tactical Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 p-2 ak-panel">
        <SegmentedControl
          size="sm"
          options={filterOptions}
          value={filterGroup}
          onChange={setFilterGroup}
        />
        <div className="relative w-full sm:w-64">
          <Search
            size={13}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-dim)] pointer-events-none"
          />
          <Input
            compact
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选干员名 / 代号 / 职业..."
            className="pl-8"
          />
        </div>
      </div>

      {/* Grouped Operator Dossier Wall */}
      {!catalog ? (
        <div className="ak-panel py-12 text-center ak-mono text-[12px] text-[var(--text-muted)]">
          LOADING RHODES ISLAND ARCHIVES...
        </div>
      ) : visibleGroups.length === 0 ? (
        <EmptyState
          icon={<Users size={24} />}
          title="未找到匹配的特殊干员"
          description="尝试清空关键词或切换全部分组视图"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setSearch("");
                setFilterGroup("all");
              }}
            >
              重置筛选
            </Button>
          }
        />
      ) : (
        <div className="space-y-4">
          {visibleGroups.map(({ meta, ops }) => (
            <section key={meta.key} className="space-y-2">
              {/* Architectural Section Bar */}
              <div className="flex items-center justify-between gap-3 pb-1 border-b border-[var(--border-default)]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className={`w-1.5 h-3.5 shrink-0 ${meta.railClass}`} />
                  <h2 className="text-[13.5px] font-bold tracking-tight text-[var(--text-primary)] m-0">
                    {meta.title}
                  </h2>
                  <Badge tone={meta.badgeTone}>{ops.length} 名</Badge>
                  <span className="ak-mono text-[10px] tracking-[0.14em] text-[var(--text-dim)] hidden md:inline">
                    {meta.code}
                  </span>
                </div>
                <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline truncate">
                  {meta.subtitle}
                </span>
              </div>

              {/* 4-column Operator Dossier Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
                {ops.map((op) => {
                  const stars = clampStars(op.stars);
                  const isBusy = injectingId === op.char_id;
                  const injectedInst = injectedMap[op.char_id];
                  const showAppellation =
                    op.appellation &&
                    op.appellation.trim().toLowerCase() !== op.name.trim().toLowerCase();
                  const portraitEntry = portraitMap[op.char_id];
                  const portraitUrl =
                    portraitEntry && !failedPortraits[op.char_id]
                      ? resolvePortraitUrl(portraitEntry)
                      : "";

                  return (
                    <article
                      key={op.char_id}
                      className="group relative ak-panel overflow-hidden flex flex-col justify-between hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]/70 transition-colors"
                    >
                      {/* Vertical Rarity Rail */}
                      <div className={`absolute left-0 top-0 bottom-0 w-[3.5px] ${meta.railClass}`} />

                      {/* Dossier Body */}
                      <div className="pl-3.5 pr-2.5 pt-2.5 pb-2 space-y-1.5">
                        {/* Header: Local Portrait Thumbnail or Class Emblem + Name + Stars */}
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            {portraitUrl ? (
                              <div className="relative w-10 h-10 shrink-0 overflow-hidden bg-[var(--bg-inset)] border border-[var(--accent-cyan-border)] rounded-[2px]">
                                <img
                                  src={portraitUrl}
                                  alt={op.name}
                                  loading="lazy"
                                  onError={() =>
                                    setFailedPortraits((prev) => ({ ...prev, [op.char_id]: true }))
                                  }
                                  className="w-full h-full object-cover"
                                  style={buildThumbTransformStyle(portraitEntry?.transform)}
                                />
                                <span
                                  className="absolute bottom-0 right-0 p-[1px] bg-[var(--bg-panel)]/90 text-[var(--text-primary)]"
                                  title={op.profession_cn}
                                >
                                  <OperatorClassIcon profession={op.profession} size={10} />
                                </span>
                              </div>
                            ) : (
                              <div className="w-7 h-7 shrink-0 flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] text-[var(--text-primary)]">
                                <OperatorClassIcon profession={op.profession} size={16} />
                              </div>
                            )}

                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <h3 className="text-[13.5px] font-bold text-[var(--text-primary)] leading-tight truncate m-0">
                                  {op.name}
                                </h3>
                              </div>
                              <div className="ak-mono text-[10px] text-[var(--text-dim)] truncate mt-0.5 uppercase tracking-wide">
                                {showAppellation ? op.appellation : op.char_id}
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-col items-end shrink-0 gap-1">
                            <span
                              className={`text-[10.5px] leading-none tracking-[0.5px] ${meta.starColor}`}
                              aria-label={`${stars}星`}
                            >
                              {"★".repeat(stars)}
                            </span>
                            <div className="flex items-center gap-1">
                              {portraitUrl && (
                                <span
                                  title={`已匹配本地立绘: ${portraitEntry?.filename || ""}`}
                                  className="ak-mono text-[9px] leading-none px-1 py-0.5 rounded-[1px] bg-[var(--accent-cyan-soft)] border border-[var(--accent-cyan-border)] text-[var(--accent-cyan)]"
                                >
                                  本地立绘
                                </span>
                              )}
                              {op.has_missing_e2_art && (
                                <span
                                  title="原版缺少精二立绘，客户端已自动启用回退/自定义立绘保护"
                                  className="ak-mono text-[9px] leading-none px-1 py-0.5 rounded-[1px] bg-[var(--bg-inset)] border border-[var(--border-default)] text-[var(--text-muted)]"
                                >
                                  E1回退
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Technical Specs Strip */}
                        <div className="flex items-center justify-between gap-2 pt-0.5 text-[10.5px] text-[var(--text-muted)] ak-mono">
                          <span className="truncate">{op.char_id}</span>
                          <span className="shrink-0 text-[var(--text-secondary)]">
                            {op.profession_cn} · 精{op.max_evolve} Lv.{op.max_level} ·{" "}
                            {op.skills_count}技
                          </span>
                        </div>
                      </div>

                      {/* Dossier Action Footer */}
                      <div className="pl-3.5 pr-2.5 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/45 flex items-center justify-between gap-2">
                        <span className="ak-mono text-[10px] text-[var(--text-dim)] inline-flex items-center gap-1">
                          <Sparkles size={10} />
                          0 希望 · FREE
                        </span>
                        <Button
                          variant={injectedInst ? "cyan" : "secondary"}
                          size="xs"
                          loading={isBusy}
                          disabled={Boolean(injectingId) && !isBusy}
                          onClick={() => void handleInject(op)}
                          className="group-hover:border-[var(--accent-yellow)] group-hover:text-[var(--text-primary)]"
                        >
                          {injectedInst ? (
                            <>
                              <Check size={12} />
                              已空降 #{injectedInst}
                            </>
                          ) : (
                            <>
                              <PlaneLanding size={12} />
                              空降肉鸽队
                            </>
                          )}
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
