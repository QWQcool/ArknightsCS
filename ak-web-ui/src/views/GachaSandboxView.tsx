import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Camera,
  Compass,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from "lucide-react";
import { api, clampStars, fmtTime, normalizeStars, qp } from "../api/client";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  KpiCard,
  OperatorClassIcon,
  PageHeader,
  Panel,
  SegmentedControl,
  Select,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";

interface GachaStats {
  pity_6?: number;
  total_pulls?: number;
  six_star_count?: number;
  five_star_count?: number;
}

interface GachaPoolItem {
  pool_id?: string;
  id?: string;
  name?: string;
  rule_type?: string;
  ruleType?: string;
  up_6?: string[];
  up6?: string[];
  up_5?: string[];
  up5?: string[];
}

interface GachaPullResult {
  char_id?: string;
  charId?: string;
  id?: string;
  name?: string;
  stars?: number;
  rarity?: string | number;
  profession?: string;
  profession_cn?: string;
  is_up?: boolean;
  up?: boolean;
  is_new?: boolean;
  new?: boolean;
}

interface SandboxV2Data {
  day?: number;
  maxDay?: number;
  max_day?: number;
  ap?: number;
  maxAp?: number;
  max_ap?: number;
  baseLv?: number;
  base_lv?: number;
  exploreMode?: boolean;
  explore_mode?: boolean;
  zone_count?: number;
  unlocked_zone_count?: number;
  material_count?: number;
  craft_count?: number;
  boss_kill_count?: number;
}

interface SandboxV3Data {
  baseLv?: number;
  base_lv?: number;
  mode?: string;
  material_count?: number;
  craft_count?: number;
}

interface SandboxSnapshotItem {
  id?: string;
  snap_id?: string;
  name?: string;
  day?: number;
  ap?: number;
  base_lv?: number;
  baseLv?: number;
  created_at?: number;
}

type ExploreToggleVal = "" | "true" | "false";

function parseIdList(raw: string): string[] {
  return String(raw || "")
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const GACHA_RULE_LABELS: Record<string, string> = {
  NORMAL: "常驻/标准",
  LIMITED: "限定寻访",
  SINGLE: "单UP",
  DOUBLE: "双UP",
  CLASSIC: "中坚寻访",
  CLASSIC_DOUBLE: "中坚双UP",
  CLASSIC_ATTAIN: "中坚甄选",
  LINKAGE: "联动寻访",
  ATTAIN: "定向/特选",
  FESCLASSIC: "中坚庆典",
  SPECIAL: "特殊寻访",
  BACKTRACK: "复刻寻访",
  NORM_SINGLE: "标准单UP",
};

function formatRuleTypeOption(rule: string): string {
  const label = GACHA_RULE_LABELS[rule];
  return label ? `${rule} ${label}` : rule;
}

export default function GachaSandboxView() {
  const { playerId, refreshTick, getPlayerEpoch, isStaleEpoch, toast } = useApp();

  // --- Gacha State ---
  const [gachaQ, setGachaQ] = useState<string>("");
  const [gachaRule, setGachaRule] = useState<string>("");
  const [ruleTypes, setRuleTypes] = useState<string[]>([]);
  const [pools, setPools] = useState<GachaPoolItem[]>([]);
  const [poolTotal, setPoolTotal] = useState<number>(0);
  const [selectedPoolId, setSelectedPoolId] = useState<string>("");
  const [gachaStats, setGachaStats] = useState<GachaStats>({
    pity_6: 0,
    total_pulls: 0,
    six_star_count: 0,
    five_star_count: 0,
  });
  const prevPlayerRef = useRef<string>("");
  const [customUp6, setCustomUp6] = useState<string>("");
  const [customUp5, setCustomUp5] = useState<string>("");
  const [applyToBox, setApplyToBox] = useState<boolean>(true);
  const [pullResults, setPullResults] = useState<GachaPullResult[]>([]);

  // --- Sandbox State ---
  const [sbActive, setSbActive] = useState<boolean>(false);
  const [sbVersion, setSbVersion] = useState<string>("INACTIVE");
  const [sbV2, setSbV2] = useState<SandboxV2Data | null>(null);
  const [sbV3, setSbV3] = useState<SandboxV3Data | string | null>(null);
  const [sbInDay, setSbInDay] = useState<string>("");
  const [sbInAp, setSbInAp] = useState<string>("");
  const [sbInMaxAp, setSbInMaxAp] = useState<string>("");
  const [sbInBaseLv, setSbInBaseLv] = useState<string>("");
  const [sbExplore, setSbExplore] = useState<ExploreToggleVal>("");
  const [sbSnaps, setSbSnaps] = useState<SandboxSnapshotItem[]>([]);
  const [sbSnapName, setSbSnapName] = useState<string>("");

  const [busy, setBusy] = useState<string>("");

  const loadGachaPools = useCallback(
    async (qOverride?: string, ruleOverride?: string) => {
      const q = (qOverride !== undefined ? qOverride : gachaQ).trim();
      const ruleType = ruleOverride !== undefined ? ruleOverride : gachaRule;
      const reqEpoch = getPlayerEpoch();
      const reqPlayer = playerId;
      try {
        const data = await api<{
          pools?: GachaPoolItem[];
          items?: GachaPoolItem[];
          total?: number;
          rule_types?: string[];
          stats?: GachaStats;
        }>(
          `/api/admin/gacha/pools${qp({
            q,
            rule_type: ruleType,
            limit: 80,
            player_id: reqPlayer || undefined,
          })}`,
        );
        if (reqPlayer && isStaleEpoch(reqEpoch, reqPlayer)) return;
        const list = data.pools ?? data.items ?? [];
        setPools(list);
        setPoolTotal(data.total ?? list.length);
        if (Array.isArray(data.rule_types) && data.rule_types.length > 0) {
          setRuleTypes(data.rule_types.map(String).filter(Boolean));
        }
        if (data.stats && typeof data.stats === "object") {
          setGachaStats(data.stats);
        }

        // Contract fix: clear selectedPoolId when filtered out!
        setSelectedPoolId((prev) => {
          const stillPresent = prev && list.some((p) => (p.pool_id || p.id) === prev);
          if (stillPresent) return prev;
          if (!q && !ruleType && list.length > 0) {
            return list[0].pool_id || list[0].id || "";
          }
          return "";
        });
      } catch (e) {
        if (reqPlayer && isStaleEpoch(reqEpoch, reqPlayer)) return;
        setPools([]);
        setSelectedPoolId("");
        toast(`加载卡池失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [gachaQ, gachaRule, playerId, getPlayerEpoch, isStaleEpoch, toast],
  );

  const applySandboxRaw = useCallback((raw: unknown) => {
    if (!raw || typeof raw !== "object") {
      setSbActive(false);
      setSbVersion("INACTIVE");
      setSbV2(null);
      setSbV3(null);
      setSbInDay("");
      setSbInAp("");
      setSbInMaxAp("");
      setSbInBaseLv("");
      setSbExplore("");
      return;
    }
    const obj = raw as Record<string, unknown>;
    const root = (obj.state && typeof obj.state === "object" ? obj.state : obj) as Record<
      string,
      unknown
    >;
    const v2 = (root.v2 && typeof root.v2 === "object" ? root.v2 : root) as SandboxV2Data;
    const v3 = (
      root.v3 && typeof root.v3 === "object" ? root.v3 : (root.v3_summary ?? null)
    ) as SandboxV3Data | string | null;

    const day = v2.day ?? 0;
    const maxDay = v2.maxDay ?? v2.max_day ?? 0;
    const baseLv = v2.baseLv ?? v2.base_lv ?? 0;
    const hasExplore = v2.exploreMode !== undefined || v2.explore_mode !== undefined;
    const exploreBool = Boolean(v2.exploreMode ?? v2.explore_mode);
    const active =
      root.active !== false &&
      (day > 0 || maxDay > 0 || baseLv > 0 || (v2.zone_count ?? 0) > 0 || (v2.material_count ?? 0) > 0);

    setSbActive(active);
    setSbVersion(active ? String(root.version || "SANDBOX_V2") : "INACTIVE");
    setSbV2(v2);
    setSbV3(v3);
    setSbInDay(v2.day != null ? String(v2.day) : "");
    setSbInAp(v2.ap != null ? String(v2.ap) : "");
    setSbInMaxAp((v2.maxAp ?? v2.max_ap) != null ? String(v2.maxAp ?? v2.max_ap) : "");
    setSbInBaseLv((v2.baseLv ?? v2.base_lv) != null ? String(v2.baseLv ?? v2.base_lv) : "");
    setSbExplore(hasExplore ? (exploreBool ? "true" : "false") : "");
  }, []);

  const loadSandbox = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const [st, snaps] = await Promise.all([
        api<Record<string, unknown>>(`/api/admin/sandbox/state${qp({ player_id: reqPlayer })}`),
        api<{ snapshots?: SandboxSnapshotItem[] }>(
          `/api/admin/sandbox/snapshots${qp({ player_id: reqPlayer })}`,
        ),
      ]);
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      applySandboxRaw(st);
      setSbSnaps(snaps.snapshots ?? []);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      applySandboxRaw(null);
      setSbSnaps([]);
      toast(`加载生息演算失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch, applySandboxRaw, toast]);

  useEffect(() => {
    const playerChanged = prevPlayerRef.current !== playerId;
    prevPlayerRef.current = playerId;
    if (playerChanged) {
      setPullResults([]);
      setGachaStats({ pity_6: 0, total_pulls: 0, six_star_count: 0, five_star_count: 0 });
    }
    void loadGachaPools();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerId, refreshTick]);

  useEffect(() => {
    applySandboxRaw(null);
    setSbSnaps([]);
    void loadSandbox();
  }, [loadSandbox, refreshTick, applySandboxRaw]);

  const selectedPool = useMemo(
    () => pools.find((p) => (p.pool_id || p.id) === selectedPoolId) ?? null,
    [pools, selectedPoolId],
  );

  const handlePull = async (count: 1 | 10) => {
    if (!selectedPool || !selectedPoolId) {
      setSelectedPoolId("");
      toast("请先从当前卡池列表中选择一个有效卡池", "warn");
      return;
    }
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`pull-${count}`);
    try {
      const up6 = parseIdList(customUp6);
      const up5 = parseIdList(customUp5);
      // Contract fix: send null (NOT []) when custom UP input is empty!
      const res = await api<{
        stats?: GachaStats;
        results?: GachaPullResult[];
        pulls?: GachaPullResult[];
      }>("/api/admin/gacha/pull", {
        method: "POST",
        body: {
          player_id: reqPlayer,
          pool_id: selectedPoolId,
          count,
          custom_up_6: up6.length > 0 ? up6 : null,
          custom_up_5: up5.length > 0 ? up5 : null,
          apply_to_box: applyToBox,
        },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      if (res.stats) setGachaStats(res.stats);
      const list = res.results ?? res.pulls ?? [];
      setPullResults(list);
      const sixCnt = list.filter((r) => normalizeStars(r) >= 6).length;
      toast(`完成 ${count} 抽${sixCnt > 0 ? ` — 恭喜获得 ${sixCnt} 名 6★！` : ""}`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`抽卡失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleResetPity = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    const prevTotal = Number(gachaStats.total_pulls ?? 0);
    setBusy("reset-pity");
    try {
      const res = await api<{ stats?: GachaStats }>("/api/admin/gacha/reset-pity", {
        method: "POST",
        body: { player_id: reqPlayer },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      const nextStats = res.stats ?? { ...gachaStats, pity_6: 0 };
      setGachaStats(nextStats);
      const totalCleared = prevTotal > 0 && Number(nextStats.total_pulls ?? 0) === 0;
      toast(totalCleared ? "已重置 6★ 保底水位及模拟抽卡统计" : "已重置 6★ 保底水位", "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`重置保底失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleMutateSandbox = async (overrideBody?: Record<string, unknown>, busyKey = "sb-mut") => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(busyKey);
    try {
      let body: Record<string, unknown>;
      if (overrideBody) {
        body = { ...overrideBody, player_id: reqPlayer };
      } else {
        body = { player_id: reqPlayer };
        const ints: Array<[string, string]> = [
          ["day", sbInDay],
          ["ap", sbInAp],
          ["max_ap", sbInMaxAp],
          ["base_lv", sbInBaseLv],
        ];
        for (const [k, raw] of ints) {
          const trimmed = raw.trim();
          if (trimmed !== "") {
            const n = Number.parseInt(trimmed, 10);
            if (!Number.isNaN(n)) body[k] = n;
          }
        }
        if (sbExplore === "true") body.explore_mode = true;
        else if (sbExplore === "false") body.explore_mode = false;
      }
      const res = await api<Record<string, unknown>>("/api/admin/sandbox/mutate", {
        method: "POST",
        body,
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      applySandboxRaw(res.state ?? res);
      toast("生息演算状态已更新", "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`修改生息演算失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleCreateSbSnap = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("sb-snap-create");
    try {
      await api("/api/admin/sandbox/snapshots", {
        method: "POST",
        body: { player_id: reqPlayer, name: sbSnapName.trim() },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSbSnapName("");
      toast("已保存生息演算快照", "ok");
      await loadSandbox();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`保存快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleRestoreSbSnap = async (snapId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`sb-res-${snapId}`);
    try {
      const res = await api<Record<string, unknown>>(
        `/api/admin/sandbox/snapshots/${encodeURIComponent(snapId)}/restore`,
        {
          method: "POST",
          body: { player_id: reqPlayer },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      applySandboxRaw(res.state ?? res);
      toast("已恢复生息演算快照", "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`恢复失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDeleteSbSnap = async (snapId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`sb-del-${snapId}`);
    try {
      await api(
        `/api/admin/sandbox/snapshots/${encodeURIComponent(snapId)}${qp({ player_id: reqPlayer })}`,
        { method: "DELETE" },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast("已删除生息演算快照", "ok");
      await loadSandbox();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`删除失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const v3SummaryText = useMemo(() => {
    const parts: string[] = [];
    if (sbV2 && sbV2.zone_count != null) {
      parts.push(`V2 区域: ${sbV2.unlocked_zone_count ?? 0}/${sbV2.zone_count}`);
    }
    if (sbV3 && typeof sbV3 === "object") {
      parts.push(
        `V3 摘要: 基地 Lv.${sbV3.baseLv ?? sbV3.base_lv ?? 0} · 模式 ${sbV3.mode || "--"} · 货币/陷阱 ${sbV3.material_count ?? 0}/${sbV3.craft_count ?? 0}`,
      );
    } else if (typeof sbV3 === "string" && sbV3) {
      parts.push(`V3 摘要: ${sbV3}`);
    } else {
      parts.push("V3 摘要: 暂无数据");
    }
    return parts.join("  |  ");
  }, [sbV2, sbV3]);

  const exploreDisplay =
    sbV2 && (sbV2.exploreMode !== undefined || sbV2.explore_mode !== undefined)
      ? Boolean(sbV2.exploreMode ?? sbV2.explore_mode)
        ? "开启 (true)"
        : "关闭 (false)"
      : "--";

  return (
    <div className="space-y-5">
      <PageHeader
        code="09 // GACHA SIMULATOR & SANDBOX PERM"
        title="抽卡模拟与生息演算"
        subtitle="全 470+ 历史卡池精准概率与保底模拟（可自定义 UP 并写入仓库），以及生息演算 V2/V3 数值操控与独立 SL"
      />

      {/* Section 1: Gacha Simulator */}
      <Panel
        title="全卡池抽卡模拟器"
        code={selectedPool ? selectedPool.name || selectedPoolId : "UNSELECTED"}
        accent="yellow"
        actions={
          <Button
            variant="danger"
            size="xs"
            loading={busy === "reset-pity"}
            onClick={() => void handleResetPity()}
          >
            <RotateCcw size={12} />
            重置保底水位
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <KpiCard label="当前 6★ 保底水位" code="PITY" value={gachaStats.pity_6 ?? 0} accent="yellow" />
            <KpiCard label="累计模拟抽数" code="TOTAL" value={gachaStats.total_pulls ?? 0} />
            <KpiCard label="6★ 出货总数" code="TIER 6" value={gachaStats.six_star_count ?? 0} accent="yellow" />
            <KpiCard label="5★ 出货总数" code="TIER 5" value={gachaStats.five_star_count ?? 0} accent="cyan" />
          </div>

          {/* Search Bar */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search
                size={13}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-dim)] pointer-events-none"
              />
              <Input
                compact
                value={gachaQ}
                onChange={(e) => setGachaQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void loadGachaPools();
                }}
                placeholder="搜索卡池名称 / ID..."
                className="pl-8"
              />
            </div>
            <Select
              compact
              value={gachaRule}
              onChange={(e) => {
                setGachaRule(e.target.value);
                void loadGachaPools(gachaQ, e.target.value);
              }}
              className="!w-48 shrink-0"
            >
              <option value="">全部寻访规则</option>
              {ruleTypes.map((rt) => (
                <option key={rt} value={rt}>
                  {formatRuleTypeOption(rt)}
                </option>
              ))}
              {gachaRule && !ruleTypes.includes(gachaRule) && (
                <option value={gachaRule}>{formatRuleTypeOption(gachaRule)}</option>
              )}
            </Select>
            <Button variant="secondary" size="sm" onClick={() => void loadGachaPools()}>
              搜索
            </Button>
          </div>

          {/* Pool Picker + Controls */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-3.5">
            <div className="xl:col-span-7 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] ak-mono">
                <span>卡池列表 ({poolTotal} / 显示 {pools.length})</span>
                <span>点击选择目标卡池</span>
              </div>
              <div className="max-h-[290px] overflow-y-auto ak-scroll space-y-1 pr-1 border border-[var(--border-subtle)] p-1.5 bg-[var(--bg-inset)] rounded-[2px]">
                {pools.length === 0 ? (
                  <EmptyState title="未找到匹配的卡池" className="py-6" />
                ) : (
                  pools.map((p) => {
                    const pid = p.pool_id || p.id || "";
                    const rule = p.rule_type || p.ruleType || "";
                    const upPreview = [...(p.up_6 ?? p.up6 ?? [])].slice(0, 3).join(", ");
                    const selected = pid === selectedPoolId;
                    return (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => setSelectedPoolId(pid)}
                        className={`w-full text-left px-3 py-2 rounded-[2px] border transition-colors cursor-pointer ${
                          selected
                            ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)]"
                            : "bg-[var(--bg-panel)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold truncate">
                            {p.name || pid}
                          </span>
                          {rule && (
                            <Badge tone={selected ? "yellow" : "neutral"}>{rule}</Badge>
                          )}
                        </div>
                        <div
                          className={`ak-mono text-[10.5px] truncate mt-0.5 ${
                            selected ? "text-[var(--active-text)]/75" : "text-[var(--text-muted)]"
                          }`}
                        >
                          {pid}
                          {upPreview ? ` · UP: ${upPreview}` : ""}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            <div className="xl:col-span-5 p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col justify-between gap-3">
              <div className="space-y-3">
                <Field label="自定义 6★ UP" hint="逗号分隔 charId，留空沿用卡池">
                  <Input
                    compact
                    mono
                    value={customUp6}
                    onChange={(e) => setCustomUp6(e.target.value)}
                    placeholder="如：char_1035_wisdel,char_4087_ines"
                  />
                </Field>
                <Field label="自定义 5★ UP" hint="可选">
                  <Input
                    compact
                    mono
                    value={customUp5}
                    onChange={(e) => setCustomUp5(e.target.value)}
                    placeholder="如：char_1011_lava2"
                  />
                </Field>
                <div className="flex items-center justify-between px-2.5 py-2 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
                  <span className="text-[12px] text-[var(--text-primary)]">
                    出货同步写入干员仓库
                  </span>
                  <ToggleSwitch
                    checked={applyToBox}
                    onChange={setApplyToBox}
                    ariaLabel="出货写入干员仓库"
                  />
                </div>
                <div className="p-2.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] text-[11.5px] space-y-1">
                  {selectedPool ? (
                    <>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <strong className="text-[var(--text-primary)]">
                          {selectedPool.name || selectedPoolId}
                        </strong>
                        <Badge tone="neutral">
                          {selectedPool.rule_type || selectedPool.ruleType || "--"}
                        </Badge>
                      </div>
                      <div className="ak-mono text-[10.5px] text-[var(--text-muted)]">
                        {selectedPoolId}
                      </div>
                      {(selectedPool.up_6 ?? selectedPool.up6 ?? []).length > 0 && (
                        <div className="ak-mono text-[10.5px] text-[var(--rarity-6-start)] truncate">
                          6★ UP: {(selectedPool.up_6 ?? selectedPool.up6 ?? []).join(", ")}
                        </div>
                      )}
                      {(selectedPool.up_5 ?? selectedPool.up5 ?? []).length > 0 && (
                        <div className="ak-mono text-[10.5px] text-[var(--rarity-5)] truncate">
                          5★ UP: {(selectedPool.up_5 ?? selectedPool.up5 ?? []).join(", ")}
                        </div>
                      )}
                    </>
                  ) : (
                    <span className="text-[var(--text-muted)]">
                      请先从左侧列表点击选择一个有效卡池。
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="secondary"
                  disabled={!selectedPool}
                  loading={busy === "pull-1"}
                  onClick={() => void handlePull(1)}
                >
                  单抽 (×1)
                </Button>
                <Button
                  variant="primary"
                  chamfer
                  disabled={!selectedPool}
                  loading={busy === "pull-10"}
                  onClick={() => void handlePull(10)}
                >
                  <Sparkles size={13} />
                  十连寻访 (×10)
                </Button>
              </div>
            </div>
          </div>

          {/* Gacha Results Grid */}
          {pullResults.length > 0 && (
            <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
              <div className="ak-mono text-[10.5px] uppercase tracking-wider text-[var(--text-muted)]">
                寻访结果 ({pullResults.length})
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {pullResults.map((r, idx) => {
                  const stars = Math.max(3, Math.min(6, normalizeStars(r)));
                  const isUp = Boolean(r.is_up || r.up);
                  const isNew = Boolean(r.is_new || r.new);
                  const cid = r.char_id || r.charId || r.id || "";
                  const railCls =
                    stars >= 6
                      ? "ak-rarity-rail-6"
                      : stars === 5
                        ? "ak-rarity-rail-5"
                        : stars === 4
                          ? "ak-rarity-rail-reserve"
                          : "bg-[var(--border-strong)]";
                  const starCls =
                    stars >= 6
                      ? "text-[var(--rarity-6-start)]"
                      : stars === 5
                        ? "text-[var(--rarity-5)]"
                        : "text-[var(--text-muted)]";

                  return (
                    <div
                      key={`${cid}-${idx}`}
                      className="relative overflow-hidden pl-3.5 pr-2.5 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                    >
                      <span className={`absolute left-0 top-0 bottom-0 w-[3px] ${railCls}`} />
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className={`text-[10.5px] leading-none ${starCls}`}>
                          {"★".repeat(clampStars(stars))}
                        </span>
                        <div className="flex items-center gap-1">
                          {isUp && <Badge tone="amber">UP</Badge>}
                          {isNew && <Badge tone="emerald">NEW</Badge>}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <OperatorClassIcon profession={r.profession} size={13} />
                        <span className="text-[13px] font-bold text-[var(--text-primary)] truncate">
                          {r.name || cid}
                        </span>
                      </div>
                      <div className="ak-mono text-[10px] text-[var(--text-dim)] truncate mt-0.5">
                        {cid}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </Panel>

      {/* Section 2: SandboxPerm V2/V3 GM & SL */}
      <Panel
        title="生息演算 GM 与独立 SL"
        code={sbVersion}
        accent={sbActive ? "cyan" : "none"}
        actions={
          <Button variant="secondary" size="xs" onClick={() => void loadSandbox()}>
            <RefreshCw size={12} />
            刷新演算
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5">
            <KpiCard
              label="当前天数 / 上限"
              code="DAY"
              value={`${sbV2?.day ?? 0} / ${sbV2?.maxDay ?? sbV2?.max_day ?? 0}`}
            />
            <KpiCard
              label="行动点 (AP)"
              code="AP"
              value={`${sbV2?.ap ?? 0} / ${sbV2?.maxAp ?? sbV2?.max_ap ?? 0}`}
              accent="cyan"
            />
            <KpiCard
              label="驻扎地等级"
              code="BASE"
              value={`Lv.${sbV2?.baseLv ?? sbV2?.base_lv ?? 0}`}
              accent="yellow"
            />
            <KpiCard label="探索模式" code="EXPLORE" value={exploreDisplay} />
            <KpiCard
              label="材料 / 建材 / BOSS"
              code="INV"
              value={`${sbV2?.material_count ?? 0} / ${sbV2?.craft_count ?? 0} / ${sbV2?.boss_kill_count ?? 0}`}
            />
          </div>

          <div className="px-3 py-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] ak-mono text-[11px] text-[var(--text-muted)]">
            {v3SummaryText}
          </div>

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
            {/* Mutate Sandbox */}
            <div className="xl:col-span-6 p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-3">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                演算数值与探索模式控制
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <Field label="当前天数" hint="day">
                  <Input
                    compact
                    mono
                    type="number"
                    min={1}
                    value={sbInDay}
                    onChange={(e) => setSbInDay(e.target.value)}
                  />
                </Field>
                <Field label="驻扎地等级" hint="base_lv">
                  <Input
                    compact
                    mono
                    type="number"
                    min={1}
                    value={sbInBaseLv}
                    onChange={(e) => setSbInBaseLv(e.target.value)}
                  />
                </Field>
                <Field label="当前行动点" hint="ap">
                  <Input
                    compact
                    mono
                    type="number"
                    min={0}
                    value={sbInAp}
                    onChange={(e) => setSbInAp(e.target.value)}
                  />
                </Field>
                <Field label="行动点上限" hint="max_ap">
                  <Input
                    compact
                    mono
                    type="number"
                    min={1}
                    value={sbInMaxAp}
                    onChange={(e) => setSbInMaxAp(e.target.value)}
                  />
                </Field>
              </div>
              <Field label="探索模式布尔开关" hint="inExploreMode">
                <SegmentedControl<ExploreToggleVal>
                  fullWidth
                  size="sm"
                  value={sbExplore}
                  onChange={setSbExplore}
                  options={[
                    { value: "", label: "保持不变" },
                    { value: "true", label: "开启 (true)" },
                    { value: "false", label: "关闭 (false)" },
                  ]}
                />
              </Field>
              <div className="flex items-center gap-2 flex-wrap pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  chamfer
                  loading={busy === "sb-mut"}
                  onClick={() => void handleMutateSandbox(undefined, "sb-mut")}
                >
                  应用生息演算修改
                </Button>
                <Button
                  variant="cyan"
                  size="sm"
                  loading={busy === "sb-max"}
                  onClick={() =>
                    void handleMutateSandbox(
                      { max_materials: true, max_crafts: true, unlock_zones: true },
                      "sb-max",
                    )
                  }
                >
                  <Compass size={13} />
                  全材料&建材 9999 + 解锁全区域
                </Button>
              </div>
            </div>

            {/* Sandbox SL Snapshots */}
            <div className="xl:col-span-6 p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  独立生息演算 SL 快照
                </span>
                <Badge tone="neutral">{sbSnaps.length} 份</Badge>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  compact
                  value={sbSnapName}
                  onChange={(e) => setSbSnapName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreateSbSnap();
                  }}
                  placeholder="输入快照备注（如：陌域突袭前 / 扩建完成）..."
                  className="flex-1"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  loading={busy === "sb-snap-create"}
                  onClick={() => void handleCreateSbSnap()}
                >
                  <Camera size={12} />
                  保存
                </Button>
              </div>
              {sbSnaps.length === 0 ? (
                <EmptyState title="暂无生息演算快照" className="py-6" />
              ) : (
                <div className="space-y-1.5 max-h-[210px] overflow-y-auto ak-scroll pr-1">
                  {sbSnaps.map((s) => {
                    const sid = s.id || s.snap_id || "";
                    return (
                      <div
                        key={sid}
                        className="flex items-center justify-between gap-2 px-3 py-2 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                              {s.name || sid}
                            </span>
                            {s.day != null && <Badge tone="neutral">Day {s.day}</Badge>}
                          </div>
                          <div className="ak-mono text-[10.5px] text-[var(--text-muted)]">
                            {s.ap != null ? `AP ${s.ap} · ` : ""}
                            {s.base_lv != null || s.baseLv != null
                              ? `基地 Lv.${s.base_lv ?? s.baseLv} · `
                              : ""}
                            {fmtTime(s.created_at)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            variant="cyan"
                            size="xs"
                            loading={busy === `sb-res-${sid}`}
                            onClick={() => void handleRestoreSbSnap(sid)}
                          >
                            恢复
                          </Button>
                          <Button
                            variant="danger"
                            size="xs"
                            loading={busy === `sb-del-${sid}`}
                            onClick={() => void handleDeleteSbSnap(sid)}
                          >
                            <Trash2 size={11} />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
