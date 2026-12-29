import React, { useCallback, useEffect, useState } from "react";
import {
  Camera,
  Coins,
  Crown,
  Heart,
  RefreshCw,
  Save,
  Settings2,
  Shield,
  Sparkles,
  Store,
  Swords,
  Trophy,
  Zap,
} from "lucide-react";
import { api, qp } from "../api/client";
import { toDisplayFloorNum } from "../api/directorApi";
import {
  Badge,
  Button,
  Field,
  Input,
  KpiCard,
  PageHeader,
  Panel,
  Select,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";
import type { TrainerState } from "../types/api";
import {
  normalizeSeasonItems,
  type Rlv2StateData,
  type SeasonOption,
} from "./core/rlv2Types";

interface SeasonsResp {
  crisis_v2_seasons?: unknown;
  crisis_v2?: unknown;
  crisis?: unknown;
  tower_seasons?: unknown;
  tower?: unknown;
}

interface QuickActionDef {
  id: string;
  label: string;
  hint: string;
  code: string;
  icon: React.ReactNode;
  run: () => Promise<void>;
}

export default function OverviewView() {
  const {
    status,
    playerId,
    refreshTick,
    getPlayerEpoch,
    isStaleEpoch,
    refreshStatus,
    setActiveView,
    toast,
  } = useApp();

  const [rlv2, setRlv2] = useState<Rlv2StateData | null>(null);
  const [trainerRev, setTrainerRev] = useState<number>(1);
  const [busyAction, setBusyAction] = useState<string>("");

  // Global config form state
  const [autoSl, setAutoSl] = useState<boolean>(false);
  const [includeSpecialOps, setIncludeSpecialOps] = useState<boolean>(true);
  const [faketime, setFaketime] = useState<string>("-1");
  const [crisisSeason, setCrisisSeason] = useState<string>("");
  const [towerSeason, setTowerSeason] = useState<string>("");
  const [crisisOptions, setCrisisOptions] = useState<SeasonOption[]>([]);
  const [towerOptions, setTowerOptions] = useState<SeasonOption[]>([]);
  const [savingConfig, setSavingConfig] = useState<boolean>(false);

  // Sync config inputs whenever global status updates
  useEffect(() => {
    const cfg = status?.config;
    if (!cfg) return;
    setAutoSl(Boolean(cfg.auto_sl));
    setIncludeSpecialOps(cfg.include_special_ops_in_box !== false);
    setFaketime(cfg.faketime != null ? String(cfg.faketime) : "-1");
    setCrisisSeason(cfg.crisis_v2_season ? String(cfg.crisis_v2_season) : "");
    setTowerSeason(cfg.tower_season ? String(cfg.tower_season) : "");
  }, [status]);

  // Load seasons list once (and on global refresh)
  useEffect(() => {
    let cancelled = false;
    api<SeasonsResp>("/api/admin/seasons")
      .then((data) => {
        if (cancelled) return;
        setCrisisOptions(
          normalizeSeasonItems(data.crisis_v2_seasons ?? data.crisis_v2 ?? data.crisis ?? []),
        );
        setTowerOptions(normalizeSeasonItems(data.tower_seasons ?? data.tower ?? []));
      })
      .catch(() => {
        // Non-fatal if seasons endpoint unavailable
      });
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  // Load player Rlv2 state & trainer revision
  const loadOverviewData = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const [rlv2Data, trData] = await Promise.all([
        api<Rlv2StateData>(`/api/admin/rlv2/state${qp({ player_id: reqPlayer })}`),
        api<TrainerState>("/api/admin/trainer/state").catch(() => null),
      ]);
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(rlv2Data);
      if (trData && typeof trData.revision === "number") {
        setTrainerRev(trData.revision);
      }
    } catch {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(null);
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch]);

  useEffect(() => {
    setRlv2(null);
    void loadOverviewData();
  }, [loadOverviewData, refreshTick]);

  const runQuick = async (id: string, fn: () => Promise<void>) => {
    if (busyAction) return;
    setBusyAction(id);
    try {
      await fn();
    } finally {
      setBusyAction("");
    }
  };

  const applyRlv2Patch = async (patch: Record<string, number>, okMsg: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const updated = await api<Rlv2StateData>("/api/admin/rlv2/property", {
        method: "POST",
        body: { player_id: reqPlayer, ...patch },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(updated);
      toast(okMsg, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`操作失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  };

  const rlv2QuickActions: QuickActionDef[] = [
    {
      id: "rich",
      code: "RES",
      label: "源石锭 999 + 希望 99",
      hint: "即时补满肉鸽经济与招募希望",
      icon: <Coins size={15} />,
      run: () => applyRlv2Patch({ gold: 999, hope: 99 }, "已设置源石锭 999 / 希望 99"),
    },
    {
      id: "tank",
      code: "DEF",
      label: "生命 50 · 护盾 50 · 编制 20",
      hint: "拉高目标生命、临时护盾与队伍上限",
      icon: <Heart size={15} />,
      run: () =>
        applyRlv2Patch(
          { hp_current: 50, hp_max: 50, shield: 50, capacity: 20 },
          "已应用生命 50 / 护盾 50 / 编制 20",
        ),
    },
    {
      id: "max-squad",
      code: "E2+",
      label: "当前肉鸽全队精二满级专三",
      hint: "同步提升全部已招募干员至满练度",
      icon: <Swords size={15} />,
      run: async () => {
        const reqEpoch = getPlayerEpoch();
        const reqPlayer = playerId;
        try {
          const res = await api<{ upgraded: number; state: Rlv2StateData }>("/api/admin/rlv2/troop", {
            method: "POST",
            body: { player_id: reqPlayer, action: "max_all" },
          });
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          setRlv2(res.state);
          toast(`已升级 ${res.upgraded} 名干员至精二满级专三满模组`, "ok");
        } catch (e) {
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast(`升级失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        }
      },
    },
    {
      id: "king-hp1",
      code: "KNG",
      label: "国王套就绪 (1 血 + 30 护盾)",
      hint: "精准压低目标生命触发国王系列藏品",
      icon: <Crown size={15} />,
      run: () => applyRlv2Patch({ hp_current: 1, shield: 30 }, "已切换国王套就绪状态 (1血 + 30护盾)"),
    },
    {
      id: "free-shop",
      code: "SHP",
      label: "当前商店 0 锭白嫖刷新",
      hint: "刷新诡意行商并将商品设为 0 折",
      icon: <Store size={15} />,
      run: async () => {
        const reqEpoch = getPlayerEpoch();
        const reqPlayer = playerId;
        try {
          const res = await api<{ goods_count: number; state: Rlv2StateData }>(
            "/api/admin/rlv2/tickets",
            {
              method: "POST",
              body: { player_id: reqPlayer, action: "free_shop_refresh", discount: 0.0 },
            },
          );
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          setRlv2(res.state);
          toast(`商店已刷新（${res.goods_count} 件商品，0 锭特惠）`, "ok");
        } catch (e) {
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast(`刷新商店失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        }
      },
    },
    {
      id: "quick-sl",
      code: "SL",
      label: "立即保存手动 SL 快照",
      hint: "记录当前肉鸽节点进度，随时一键回档",
      icon: <Camera size={15} />,
      run: async () => {
        const reqEpoch = getPlayerEpoch();
        const reqPlayer = playerId;
        try {
          const res = await api<{ snapshot: { name: string } }>("/api/admin/rlv2/snapshots", {
            method: "POST",
            body: { player_id: reqPlayer, name: "快捷手动 SL" },
          });
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast(`已保存快照: ${res.snapshot.name}`, "ok");
        } catch (e) {
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast(`保存快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        }
      },
    },
  ];

  const accountQuickActions: QuickActionDef[] = [
    {
      id: "unlock-stages",
      code: "3★",
      label: "全关卡三星解锁",
      hint: "主线、活动与常驻关卡全部解锁三星代理",
      icon: <Trophy size={15} />,
      run: async () => {
        const reqEpoch = getPlayerEpoch();
        const reqPlayer = playerId;
        try {
          const res = await api<{ unlocked_count?: number; count?: number; stages_unlocked?: number }>(
            "/api/admin/player/unlock-stages",
            {
              method: "POST",
              body: { player_id: reqPlayer, prefix: "" },
            },
          );
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          const cnt = res.unlocked_count ?? res.count ?? res.stages_unlocked;
          toast(cnt != null ? `已全关卡三星解锁（共 ${cnt} 关）` : "已执行全关卡三星解锁", "ok");
        } catch (e) {
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast(`解锁关卡失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        }
      },
    },
    {
      id: "max-currencies",
      code: "MAX",
      label: "发放无限抽卡与养成货币",
      hint: "合成玉 999,999 · 寻访凭证 999 · 源石 9,999 · 龙门币 99,999,999",
      icon: <Sparkles size={15} />,
      run: async () => {
        const reqEpoch = getPlayerEpoch();
        const reqPlayer = playerId;
        try {
          await api("/api/admin/player/currencies", {
            method: "POST",
            body: {
              player_id: reqPlayer,
              diamond_shard: 999999,
              gacha_ticket: 999,
              ten_gacha_ticket: 99,
              android_diamond: 9999,
              gold: 99999999,
            },
          });
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast("已发放无限抽卡与养成货币", "ok");
        } catch (e) {
          if (isStaleEpoch(reqEpoch, reqPlayer)) return;
          toast(`发放货币失败: ${e instanceof Error ? e.message : String(e)}`, "err");
        }
      },
    },
  ];

  const handleSaveConfig = async () => {
    setSavingConfig(true);
    try {
      const parsedTime = Number.parseInt(faketime, 10);
      await api("/api/admin/config", {
        method: "POST",
        body: {
          auto_sl: autoSl,
          include_special_ops_in_box: includeSpecialOps,
          faketime: Number.isNaN(parsedTime) ? -1 : parsedTime,
          crisis_v2_season: crisisSeason.trim(),
          tower_season: towerSeason.trim() || null,
        },
      });
      await refreshStatus();
      toast("全局配置已保存并热重载", "ok");
    } catch (e) {
      toast(`保存配置失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setSavingConfig(false);
    }
  };

  const active = Boolean(rlv2?.active);
  const trainerEnabled = status?.trainer_enabled_count ?? 0;
  const crisisDropdownVal = crisisOptions.some((o) => o.id === crisisSeason.trim())
    ? crisisSeason.trim()
    : "";
  const towerDropdownVal = towerOptions.some((o) => o.id === towerSeason.trim())
    ? towerSeason.trim()
    : "";

  return (
    <div className="space-y-4">
      <PageHeader
        code="01 // COMMAND OVERVIEW"
        title="指挥总览"
        subtitle="罗德岛本机离线管理终端 — 实时监控集成战略进度、执行快捷 GM 指令并热重载全局配置"
        badge={
          <Badge tone={active ? "emerald" : "neutral"}>
            {active ? `RLV2 ONLINE · ${rlv2?.theme}` : "RLV2 STANDBY"}
          </Badge>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => setActiveView("rlv2-build")}>
              <Shield size={13} />
              肉鸽构筑
            </Button>
            <Button variant="primary" size="sm" chamfer onClick={() => setActiveView("trainer")}>
              <Zap size={13} />
              战斗修改器
            </Button>
          </>
        }
      />

      {/* 4 Hero KPI Readouts */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <KpiCard
          label="当前肉鸽状态"
          code={active ? rlv2?.theme?.toUpperCase() : "IDLE"}
          value={active ? rlv2?.theme_name || rlv2?.theme : "未开局"}
          meta={
            active
              ? `模式 ${rlv2?.mode} · 难度 N${rlv2?.modeGrade ?? 0} · ${rlv2?.state}`
              : `玩家 ${playerId || "--"} 当前无进行中集成战略`
          }
          accent={active ? "yellow" : "neutral"}
          onClick={() => setActiveView("rlv2-build")}
        />
        <KpiCard
          label="源石锭 / 可用希望"
          code="RESOURCE"
          value={
            <span className="inline-flex items-baseline gap-1.5">
              <span>{rlv2?.gold ?? 0}</span>
              <span className="text-[var(--text-dim)] text-[15px]">/</span>
              <span className="text-[var(--accent-cyan)]">{rlv2?.hope ?? 0}</span>
            </span>
          }
          meta={`目标生命 ${rlv2?.hp_current ?? 0}/${rlv2?.hp_max ?? 0} · 临时护盾 ${rlv2?.shield ?? 0}`}
          accent="cyan"
          onClick={() => setActiveView("rlv2-build")}
        />
        <KpiCard
          label="持有藏品 / 队伍干员"
          code="ARSENAL"
          value={
            <span className="inline-flex items-baseline gap-1.5">
              <span>{rlv2?.relics?.length ?? 0}</span>
              <span className="text-[var(--text-dim)] text-[15px]">/</span>
              <span>{rlv2?.troop_chars?.length ?? 0}</span>
            </span>
          }
          meta={`层数 Z${toDisplayFloorNum(rlv2?.zone) ?? 0} · 编队上限 ${rlv2?.capacity ?? 0} · 指挥 Lv.${rlv2?.level ?? 1}`}
          accent="emerald"
          onClick={() => setActiveView("relics")}
        />
        <KpiCard
          label="局内实时修改器"
          code="AK_MOD.DLL"
          value={
            <span className={trainerEnabled > 0 ? "text-[var(--accent-yellow)] endfield:text-[var(--text-primary)]" : ""}>
              {trainerEnabled} 项开启
            </span>
          }
          meta={`Revision #${trainerRev} · F6–F10 局内同步`}
          accent={trainerEnabled > 0 ? "yellow" : "neutral"}
          onClick={() => setActiveView("trainer")}
        />
      </div>

      {/* Main 2-column command grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Instant GM Quick Actions */}
        <Panel
          title="一键快捷操作"
          code="INSTANT GM"
          subtitle="直接写入玩家存档 pending_delta"
          reticle
          accent="yellow"
          className="xl:col-span-7"
          actions={
            <Button variant="ghost" size="xs" onClick={() => void loadOverviewData()}>
              <RefreshCw size={12} />
              刷新状态
            </Button>
          }
        >
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="ak-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-muted)]">
                  01 // 集成战略即时注入
                </span>
                <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                  TARGET: {playerId || "--"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {rlv2QuickActions.map((act) => {
                  const isBusy = busyAction === act.id;
                  return (
                    <button
                      key={act.id}
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => void runQuick(act.id, act.run)}
                      className="group flex items-start gap-3 p-2.5 text-left bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] hover:border-[var(--accent-yellow)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <div className="w-8 h-8 shrink-0 flex items-center justify-center bg-[var(--bg-panel)] border border-[var(--border-default)] text-[var(--text-secondary)] group-hover:bg-[var(--active-bg)] group-hover:text-[var(--active-sub)] group-hover:border-[var(--active-bar)] transition-colors rounded-[2px]">
                        {isBusy ? (
                          <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                        ) : (
                          act.icon
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                            {act.label}
                          </span>
                          <span className="ak-mono text-[9.5px] px-1 py-0.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-dim)] shrink-0">
                            {act.code}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)] mt-0.5 mb-0 leading-snug truncate">
                          {act.hint}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="pt-3 border-t border-[var(--border-subtle)]">
              <div className="ak-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-muted)] mb-2">
                02 // 全局账号养成速通
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {accountQuickActions.map((act) => {
                  const isBusy = busyAction === act.id;
                  return (
                    <button
                      key={act.id}
                      type="button"
                      disabled={Boolean(busyAction)}
                      onClick={() => void runQuick(act.id, act.run)}
                      className="group flex items-start gap-3 p-2.5 text-left bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] hover:border-[var(--accent-cyan)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <div className="w-8 h-8 shrink-0 flex items-center justify-center bg-[var(--bg-panel)] border border-[var(--border-default)] text-[var(--accent-cyan)] group-hover:bg-[var(--accent-cyan)] group-hover:text-[#090a0d] transition-colors rounded-[2px]">
                        {isBusy ? (
                          <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                        ) : (
                          act.icon
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                            {act.label}
                          </span>
                          <span className="ak-mono text-[9.5px] px-1 py-0.5 bg-[var(--bg-canvas)] border border-[var(--border-subtle)] text-[var(--text-dim)] shrink-0">
                            {act.code}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)] mt-0.5 mb-0 leading-snug truncate">
                          {act.hint}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="px-3 py-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] border-l-2 border-l-[var(--accent-cyan)] text-[11.5px] text-[var(--text-muted)] leading-relaxed">
              所有肉鸽与干员修改均原子写入当前玩家存档的{" "}
              <code className="text-[var(--text-secondary)]">pending_delta</code>
              ，客户端下次网络请求或重新同步时即刻生效。
            </div>
          </div>
        </Panel>

        {/* Global Server Config */}
        <Panel
          title="全局服务端配置"
          code="CONF/CONFIG.JSON"
          subtitle="保存后热重载生效"
          className="xl:col-span-5"
          actions={
            <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
              <Settings2 size={12} />
            </span>
          }
        >
          <div className="space-y-3.5">
            <div className="flex items-center justify-between gap-3 p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  自动肉鸽 SL 快照
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  进入节点与开战前自动滚动保留最近 15 个回档点
                </div>
              </div>
              <ToggleSwitch
                checked={autoSl}
                onChange={setAutoSl}
                ariaLabel="切换自动肉鸽 SL 快照"
              />
            </div>

            <div className="flex items-center justify-between gap-3 p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
              <div className="min-w-0">
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  主仓库显示 30 名限定特殊干员
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  关闭后从主仓库隐藏，仍可在「特殊干员」页一键空降肉鸽队
                </div>
              </div>
              <ToggleSwitch
                checked={includeSpecialOps}
                onChange={setIncludeSpecialOps}
                ariaLabel="主仓库显示特殊干员"
              />
            </div>

            <Field label="服务端时间偏移 / 伪造时间戳" hint="-1 为真实时间" htmlFor="ov-faketime">
              <div className="flex items-center gap-2">
                <Input
                  id="ov-faketime"
                  type="number"
                  mono
                  value={faketime}
                  onChange={(e) => setFaketime(e.target.value)}
                />
                <Button variant="secondary" size="sm" onClick={() => setFaketime("-1")}>
                  恢复实时
                </Button>
              </div>
            </Field>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="危机合约赛季" hint="CRISIS V2" htmlFor="ov-crisis-input">
                <div className="space-y-1.5">
                  <Select
                    compact
                    mono
                    value={crisisDropdownVal}
                    onChange={(e) => {
                      if (e.target.value) setCrisisSeason(e.target.value);
                    }}
                  >
                    <option value="">(从列表快速选择...)</option>
                    {crisisOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                  <Input
                    id="ov-crisis-input"
                    mono
                    compact
                    value={crisisSeason}
                    placeholder="crisis_v2_season_5_1"
                    onChange={(e) => setCrisisSeason(e.target.value)}
                  />
                </div>
              </Field>

              <Field label="保全派驻赛季" hint="留空=最新" htmlFor="ov-tower-input">
                <div className="space-y-1.5">
                  <Select
                    compact
                    mono
                    value={towerDropdownVal}
                    onChange={(e) => setTowerSeason(e.target.value)}
                  >
                    <option value="">(留空自动最新)</option>
                    {towerOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </Select>
                  <Input
                    id="ov-tower-input"
                    mono
                    compact
                    value={towerSeason}
                    placeholder="留空自动最新"
                    onChange={(e) => setTowerSeason(e.target.value)}
                  />
                </div>
              </Field>
            </div>

            <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between gap-2">
              <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">
                GAME :{status?.game_port ?? 8443} · ADMIN :{status?.admin_port ?? 8444}
              </span>
              <Button
                variant="primary"
                chamfer
                loading={savingConfig}
                onClick={() => void handleSaveConfig()}
              >
                <Save size={13} />
                保存并热重载配置
              </Button>
            </div>
          </div>
        </Panel>
      </div>
    </div>
  );
}
