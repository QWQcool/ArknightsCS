/* ArknightsCS Web GM — S5 Right Inspector Tab 2: Enemy Catalog & Wave Spawns */

import React, { useState } from "react";
import { ChevronDown, ChevronRight, Plus, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { Badge, Button, Input, Select } from "../../components";
import { api, qp, safeNum } from "../../api/client";
import { MAX_EXPANDED_SPAWNS, MAX_SPAWN_COUNT } from "./levelModel";
import type { AkLevel, AkSpawn, AkSpawnMods, EnemyCatalogItem } from "./types";

export interface InspectorWavesTabProps {
  level: AkLevel;
  selectedRouteIdx: number;
  enemyCache: Record<string, EnemyCatalogItem>;
  onCacheEnemies: (items: EnemyCatalogItem[]) => void;
  onAddSpawn: (enemyId: string) => void;
  onUpdateSpawn: (idx: number, updater: (sp: AkSpawn) => AkSpawn) => void;
  onDeleteSpawn: (idx: number) => void;
}

type EnemyFilterType = "ALL" | "NORMAL" | "ELITE" | "BOSS";

const TYPE_FILTERS: Array<{ value: EnemyFilterType; label: string }> = [
  { value: "ALL", label: "全部" },
  { value: "NORMAL", label: "普通" },
  { value: "ELITE", label: "精英" },
  { value: "BOSS", label: "领袖" },
];

const MOD_KEYS: Array<{ key: keyof AkSpawnMods; label: string; maxSlider: number }> = [
  { key: "hp_mult", label: "HP", maxSlider: 10 },
  { key: "atk_mult", label: "ATK", maxSlider: 10 },
  { key: "def_mult", label: "DEF", maxSlider: 10 },
  { key: "ms_mult", label: "SPD", maxSlider: 5 },
];

export const InspectorWavesTab: React.FC<InspectorWavesTabProps> = ({
  level,
  enemyCache,
  onCacheEnemies,
  onAddSpawn,
  onUpdateSpawn,
  onDeleteSpawn,
}) => {
  const [query, setQuery] = useState("");
  const [filterType, setFilterType] = useState<EnemyFilterType>("ALL");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [results, setResults] = useState<EnemyCatalogItem[] | null>(null);
  const [expandedMods, setExpandedMods] = useState<Record<number, boolean>>({});

  const totalUnits = level.spawns.reduce((acc, s) => acc + Math.max(1, Math.round(safeNum(s.count, 1))), 0);

  const runSearch = async (overrideType?: EnemyFilterType) => {
    const activeType = overrideType ?? filterType;
    setSearching(true);
    setSearchError(null);
    try {
      // Strictly omit level_type when ALL!
      const params: Record<string, string> = { q: query.trim() };
      if (activeType !== "ALL") {
        params.level_type = activeType;
      }
      const data = await api<any>(`/api/admin/studio/enemies${qp(params)}`);
      const list: EnemyCatalogItem[] = Array.isArray(data)
        ? data
        : data.enemies || data.items || [];
      onCacheEnemies(list);
      setResults(list.slice(0, 60));
    } catch (e) {
      setSearchError(e instanceof Error ? e.message : String(e));
      setResults([]);
    } finally {
      setSearching(false);
    }
  };

  const toggleModPanel = (idx: number) => {
    setExpandedMods((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  return (
    <div className="flex flex-col gap-3 p-3">
      {/* Enemy Catalog Search (1,856 Enemies) */}
      <div className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--text-muted)]">
            敌人图鉴检索 (1,856)
          </span>
          <div className="inline-flex items-center gap-0.5">
            {TYPE_FILTERS.map((tf) => {
              const active = filterType === tf.value;
              return (
                <button
                  key={tf.value}
                  type="button"
                  onClick={() => {
                    setFilterType(tf.value);
                    if (results !== null) void runSearch(tf.value);
                  }}
                  className={`px-1.5 py-0.5 text-[10px] rounded-[2px] border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)] font-semibold"
                      : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-subtle)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {tf.label}
                </button>
              );
            })}
          </div>
        </div>

        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch();
          }}
        >
          <Input
            id="studio-enemy-search"
            data-testid="s5-enemy-search"
            compact
            value={query}
            placeholder="名称 / enemy_id（如 爱国者 / slime）"
            onChange={(e) => setQuery(e.target.value)}
            className="flex-1 min-w-0"
          />
          <Button
            type="submit"
            variant="primary"
            size="xs"
            loading={searching}
            className="h-[28px] px-2.5 shrink-0"
          >
            <Search size={11} />
            <span>检索</span>
          </Button>
        </form>

        {/* Catalog Results */}
        {searchError && (
          <div className="text-[11px] text-[var(--accent-crimson)] px-1">{searchError}</div>
        )}
        {results !== null && (
          <div
            id="studio-enemy-results"
            className="flex flex-col gap-1 max-h-[168px] overflow-y-auto ak-scroll pr-0.5"
          >
            {results.length === 0 ? (
              <div className="text-[11px] text-[var(--text-dim)] py-2 text-center">
                未找到匹配敌人
              </div>
            ) : (
              results.map((en, idx) => {
                const eid = String(en.enemy_id || en.id || en.key || "");
                const name = String(en.name || eid);
                const ltype = String(en.level_type || en.levelType || "NORMAL").toUpperCase();
                const code = en.enemy_index || en.code || "";
                const hp = en.max_hp ?? en.hp;
                const atk = en.atk;
                const ms = en.move_speed ?? en.ms;
                const tone = ltype === "BOSS" ? "crimson" : ltype === "ELITE" ? "amber" : "cyan";
                return (
                  <div
                    key={`${eid}-${idx}`}
                    className="px-2 py-1.5 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11.5px] font-medium text-[var(--text-primary)] truncate">
                          {code ? `${code} ` : ""}
                          {name}
                        </span>
                        <Badge tone={tone} className="!text-[9px] !py-0">
                          {ltype}
                        </Badge>
                      </div>
                      <div className="ak-mono text-[10px] text-[var(--text-dim)] truncate mt-0.5">
                        {eid}
                        {hp !== undefined ? ` · HP ${hp}` : ""}
                        {atk !== undefined ? ` · ATK ${atk}` : ""}
                        {ms !== undefined ? ` · MS ${ms}` : ""}
                      </div>
                    </div>
                    <Button
                      size="xs"
                      variant="cyan"
                      onClick={() => onAddSpawn(eid)}
                      className="shrink-0"
                    >
                      <Plus size={10} />
                      <span>加入</span>
                    </Button>
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Wave / Spawn Groups Editor */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--text-muted)]">
              出怪波次
            </span>
            <Badge tone="neutral">
              <span id="studio-level-spawns-tag">
                {level.spawns.length} 组 · 共 {totalUnits} 只
              </span>
            </Badge>
          </div>
          <Button
            size="xs"
            variant="secondary"
            data-testid="s5-spawn-add-manual"
            onClick={() => onAddSpawn("enemy_1007_slime")}
          >
            <Plus size={11} />
            <span>新增组</span>
          </Button>
        </div>

        {level.spawns.length === 0 ? (
          <div className="p-3 text-center text-[11.5px] text-[var(--text-muted)] bg-[var(--bg-inset)] border border-dashed border-[var(--border-default)] rounded-[2px]">
            暂无出怪记录，从上方图鉴点击「+ 加入」或手动「新增组」
          </div>
        ) : (
          <div id="studio-level-spawns-list" className="flex flex-col gap-2">
            {level.spawns.map((sp, i) => {
              const mods = sp.mods || { hp_mult: 1, atk_mult: 1, def_mult: 1, ms_mult: 1 };
              const hasCustomMods =
                Math.abs(mods.hp_mult - 1) > 1e-4 ||
                Math.abs(mods.atk_mult - 1) > 1e-4 ||
                Math.abs(mods.def_mult - 1) > 1e-4 ||
                Math.abs(mods.ms_mult - 1) > 1e-4;
              const isOpen = Boolean(expandedMods[i]);
              const cached = enemyCache[sp.enemy_id];

              return (
                <div
                  key={`${sp.id}-${i}`}
                  data-spawn-idx={i}
                  className="p-2 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-1.5"
                >
                  {/* Row 1: Wave, Start Time, Route, Delete */}
                  <div className="grid grid-cols-12 gap-1.5 items-center">
                    <label className="col-span-3 flex items-center gap-1">
                      <span className="ak-mono text-[9.5px] text-[var(--text-dim)] shrink-0">W</span>
                      <Input
                        type="number"
                        min={0}
                        step={1}
                        mono
                        compact
                        value={sp.wave}
                        onChange={(e) =>
                          onUpdateSpawn(i, (cur) => ({
                            ...cur,
                            wave: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                          }))
                        }
                        className="!h-[24px] !px-1.5 text-[11px]"
                      />
                    </label>
                    <label className="col-span-4 flex items-center gap-1">
                      <span className="ak-mono text-[9.5px] text-[var(--text-dim)] shrink-0">t</span>
                      <Input
                        type="number"
                        min={0}
                        step={0.5}
                        mono
                        compact
                        value={sp.at}
                        onChange={(e) =>
                          onUpdateSpawn(i, (cur) => ({
                            ...cur,
                            at: Math.max(0, safeNum(e.target.value, 0)),
                          }))
                        }
                        className="!h-[24px] !px-1.5 text-[11px]"
                      />
                      <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">s</span>
                    </label>
                    <div className="col-span-4">
                      <Select
                        mono
                        compact
                        value={String(sp.route_index)}
                        onChange={(e) =>
                          onUpdateSpawn(i, (cur) => ({
                            ...cur,
                            route_index: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                          }))
                        }
                        className="!h-[24px] !px-1.5 !pr-4 text-[11px]"
                      >
                        {level.routes.map((rt, rIdx) => (
                          <option key={rIdx} value={String(rIdx)}>
                            R{rIdx} {rt.motion_mode}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="col-span-1 flex justify-end">
                      <button
                        type="button"
                        onClick={() => onDeleteSpawn(i)}
                        title="删除该出怪组"
                        className="p-1 rounded-[2px] text-[var(--text-muted)] hover:text-[var(--accent-crimson)] hover:bg-[var(--accent-crimson-soft)] cursor-pointer"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>

                  {/* Row 2: Enemy ID, Count, Interval */}
                  <div className="grid grid-cols-12 gap-1.5 items-center">
                    <div className="col-span-6">
                      <Input
                        mono
                        compact
                        value={sp.enemy_id}
                        title={cached?.name ? `${cached.name} (${sp.enemy_id})` : sp.enemy_id}
                        placeholder="enemy_1007_slime"
                        onChange={(e) =>
                          onUpdateSpawn(i, (cur) => ({
                            ...cur,
                            enemy_id: e.target.value.trim(),
                          }))
                        }
                        className="!h-[25px] !px-1.5 text-[11px]"
                      />
                    </div>
                    <label className="col-span-3 flex items-center gap-1">
                      <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">×</span>
                      <Input
                        type="number"
                        min={1}
                        max={MAX_SPAWN_COUNT}
                        step={1}
                        mono
                        compact
                        value={sp.count}
                        onChange={(e) => {
                          const nextCount = Math.max(
                            1,
                            Math.min(MAX_SPAWN_COUNT, Math.round(safeNum(e.target.value, 1))),
                          );
                          const otherTotal = level.spawns.reduce(
                            (acc, s, idx) =>
                              idx === i ? acc : acc + Math.max(1, Math.round(safeNum(s.count, 1))),
                            0,
                          );
                          const maxAllowed = Math.max(1, MAX_EXPANDED_SPAWNS - otherTotal);
                          onUpdateSpawn(i, (cur) => ({
                            ...cur,
                            count: Math.min(nextCount, maxAllowed),
                          }));
                        }}
                        className="!h-[25px] !px-1.5 text-[11px]"
                      />
                    </label>
                    <label className="col-span-3 flex items-center gap-1">
                      <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">隔</span>
                      <Input
                        type="number"
                        min={0}
                        step={0.5}
                        mono
                        compact
                        value={sp.interval}
                        onChange={(e) =>
                          onUpdateSpawn(i, (cur) => ({
                            ...cur,
                            interval: Math.max(0, safeNum(e.target.value, 0)),
                          }))
                        }
                        className="!h-[25px] !px-1.5 text-[11px]"
                      />
                    </label>
                  </div>

                  {/* Row 3: Collapsible Attribute Multipliers */}
                  <button
                    type="button"
                    onClick={() => toggleModPanel(i)}
                    className="w-full flex items-center justify-between px-1.5 py-1 rounded-[2px] bg-[var(--bg-inset)] hover:bg-[var(--bg-hover)] text-[10px] transition-colors cursor-pointer"
                  >
                    <span className="inline-flex items-center gap-1 text-[var(--text-muted)]">
                      {isOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                      <SlidersHorizontal size={10} />
                      <span>数值倍率</span>
                      {cached?.name && (
                        <span className="text-[var(--text-secondary)] truncate max-w-[90px]">
                          · {cached.name}
                        </span>
                      )}
                    </span>
                    <span
                      className={`ak-mono ${
                        hasCustomMods
                          ? "text-[var(--accent-amber)] font-semibold"
                          : "text-[var(--text-dim)]"
                      }`}
                    >
                      H{mods.hp_mult} A{mods.atk_mult} D{mods.def_mult} S{mods.ms_mult}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="pt-1.5 px-1.5 pb-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px] flex flex-col gap-1.5">
                      {MOD_KEYS.map(({ key, label, maxSlider }) => {
                        const val = safeNum(mods[key], 1);
                        return (
                          <div key={key} className="flex items-center gap-2">
                            <span className="ak-mono text-[10px] w-[28px] text-[var(--text-muted)] shrink-0">
                              {label}
                            </span>
                            <input
                              type="range"
                              min={0.1}
                              max={maxSlider}
                              step={0.1}
                              value={Math.min(maxSlider, Math.max(0.1, val))}
                              onChange={(e) => {
                                const next = Math.max(0.1, safeNum(e.target.value, 1));
                                onUpdateSpawn(i, (cur) => ({
                                  ...cur,
                                  mods: { ...cur.mods, [key]: next },
                                }));
                              }}
                              className="ak-slider flex-1"
                            />
                            <Input
                              type="number"
                              min={0.1}
                              max={50}
                              step={0.1}
                              mono
                              compact
                              value={val}
                              onChange={(e) => {
                                const next = Math.max(0.1, safeNum(e.target.value, 1));
                                onUpdateSpawn(i, (cur) => ({
                                  ...cur,
                                  mods: { ...cur.mods, [key]: next },
                                }));
                              }}
                              className="!w-[56px] !h-[22px] !px-1 text-[10.5px] text-right shrink-0"
                            />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
