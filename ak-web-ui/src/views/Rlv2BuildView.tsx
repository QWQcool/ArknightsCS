import React, { useCallback, useEffect, useState } from "react";
import {
  Compass,
  Flag,
  Layers,
  RefreshCw,
  Sliders,
  Sparkles,
  Store,
  Swords,
  Ticket,
  Trash2,
} from "lucide-react";
import { api, qp } from "../api/client";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  Input,
  OperatorClassIcon,
  PageHeader,
  Panel,
  RangeSlider,
  Select,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";
import {
  ROGUE_THEMES,
  TICKET_PROFESSIONS,
  type Rlv2StateData,
} from "./core/rlv2Types";

interface EndingRelicRef {
  id: string;
  name?: string;
  usage?: string;
}

interface EndingItem {
  id: string;
  ending_id?: string;
  name?: string;
  desc?: string;
  usage?: string;
  recommended_relics?: Array<string | EndingRelicRef>;
  trigger_relics?: Array<string | EndingRelicRef>;
  relic_ids?: Array<string | EndingRelicRef>;
}

interface EndingsResp {
  endings?: EndingItem[];
  items?: EndingItem[];
}

interface BaseForm {
  gold: string;
  hope: string;
  hp_current: string;
  hp_max: string;
  shield: string;
  capacity: string;
  level: string;
  exp: string;
  mode_grade: number;
}

interface ModuleForm {
  dice: string;
  sanity: string;
  anti_interference: string;
  chaos: string;
  fragment_count: string;
  inspiration: string;
  copper_refresh: string;
  action_point: string;
}

const EMPTY_BASE: BaseForm = {
  gold: "",
  hope: "",
  hp_current: "",
  hp_max: "",
  shield: "",
  capacity: "",
  level: "",
  exp: "",
  mode_grade: 0,
};

const EMPTY_MOD: ModuleForm = {
  dice: "",
  sanity: "",
  anti_interference: "",
  chaos: "",
  fragment_count: "",
  inspiration: "",
  copper_refresh: "",
  action_point: "",
};

const MODULE_FIELDS: ReadonlyArray<{
  key: keyof ModuleForm;
  label: string;
  theme: string;
  themeCode: string;
  hint: string;
}> = [
  { key: "dice", label: "水月 · 骰子数", theme: "rogue_2", themeCode: "R2", hint: "rogue_2" },
  { key: "sanity", label: "水月 · 灯火值", theme: "rogue_2", themeCode: "R2", hint: "rogue_2" },
  { key: "anti_interference", label: "萨米 · 抗干扰指数", theme: "rogue_3", themeCode: "R3", hint: "rogue_3" },
  { key: "chaos", label: "萨米 · 坍缩值 (0=清除)", theme: "rogue_3", themeCode: "R3", hint: "rogue_3" },
  { key: "fragment_count", label: "萨卡兹 · 构想数", theme: "rogue_4", themeCode: "R4", hint: "rogue_4" },
  { key: "inspiration", label: "萨卡兹 · 灵感", theme: "rogue_4", themeCode: "R4", hint: "rogue_4" },
  { key: "copper_refresh", label: "界园 · 通宝免费重投", theme: "rogue_5", themeCode: "R5", hint: "rogue_5" },
  { key: "action_point", label: "树海 · 剩余行动力", theme: "rogue_6", themeCode: "R6", hint: "rogue_6" },
];

export default function Rlv2BuildView() {
  const { playerId, refreshTick, getPlayerEpoch, isStaleEpoch, toast } = useApp();

  const [rlv2, setRlv2] = useState<Rlv2StateData | null>(null);
  const [baseForm, setBaseForm] = useState<BaseForm>(EMPTY_BASE);
  const [modForm, setModForm] = useState<ModuleForm>(EMPTY_MOD);

  // Ticket form
  const [ticketProf, setTicketProf] = useState<string>("WARRIOR");
  const [ticketCount, setTicketCount] = useState<string>("1");
  const [ticketSp, setTicketSp] = useState<boolean>(true);
  const [ticketFree, setTicketFree] = useState<boolean>(true);
  const [ticketPending, setTicketPending] = useState<boolean>(true);

  // Endings
  const [endingsTheme, setEndingsTheme] = useState<string>("rogue_5");
  const [endings, setEndings] = useState<EndingItem[]>([]);
  const [grantTriggers, setGrantTriggers] = useState<boolean>(true);
  const [loadingEndings, setLoadingEndings] = useState<boolean>(false);

  const [busy, setBusy] = useState<string>("");

  const syncFormsFromState = useCallback((r: Rlv2StateData | null) => {
    setRlv2(r);
    if (!r || !r.active) {
      setBaseForm(EMPTY_BASE);
      setModForm(EMPTY_MOD);
      return;
    }
    setBaseForm({
      gold: String(r.gold ?? 0),
      hope: String(r.hope ?? 0),
      hp_current: String(r.hp_current ?? 0),
      hp_max: String(r.hp_max ?? 1),
      shield: String(r.shield ?? 0),
      capacity: String(r.capacity ?? 1),
      level: String(r.level ?? 1),
      exp: String(r.exp ?? 0),
      mode_grade: Math.max(0, Math.min(18, Number(r.modeGrade ?? 0))),
    });
    const ms = r.module_summary || {};
    setModForm({
      dice: ms.dice != null ? String(ms.dice) : "",
      sanity: ms.sanity != null ? String(ms.sanity) : "",
      anti_interference: ms.anti_interference != null ? String(ms.anti_interference) : "",
      chaos: ms.chaos != null ? String(ms.chaos) : "",
      fragment_count: ms.fragment_count != null ? String(ms.fragment_count) : "",
      inspiration: ms.inspiration != null ? String(ms.inspiration) : "",
      copper_refresh: ms.copper_refresh != null ? String(ms.copper_refresh) : "",
      action_point: ms.action_point != null ? String(ms.action_point) : "",
    });
    if (r.theme) {
      setEndingsTheme(r.theme);
    }
  }, []);

  const loadState = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const data = await api<Rlv2StateData>(`/api/admin/rlv2/state${qp({ player_id: reqPlayer })}`);
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(data);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(null);
      toast(`加载肉鸽状态失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch, syncFormsFromState, toast]);

  const loadEndings = useCallback(
    async (theme: string) => {
      setLoadingEndings(true);
      try {
        const data = await api<EndingsResp>(`/api/admin/rlv2/endings${qp({ theme })}`);
        setEndings(data.endings ?? data.items ?? []);
      } catch (e) {
        setEndings([]);
        toast(`加载结局列表失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      } finally {
        setLoadingEndings(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    syncFormsFromState(null);
    void loadState();
  }, [loadState, refreshTick, syncFormsFromState]);

  useEffect(() => {
    void loadEndings(endingsTheme);
  }, [endingsTheme, loadEndings, refreshTick]);

  const submitPropertyPatch = async (patch: Record<string, number>, okMsg: string, busyKey: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(busyKey);
    try {
      const updated = await api<Rlv2StateData>("/api/admin/rlv2/property", {
        method: "POST",
        body: { player_id: reqPlayer, ...patch },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(updated);
      toast(okMsg, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`修改失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleApplyBase = () => {
    const patch: Record<string, number> = { mode_grade: baseForm.mode_grade };
    const entries: Array<[string, string]> = [
      ["gold", baseForm.gold],
      ["hope", baseForm.hope],
      ["hp_current", baseForm.hp_current],
      ["hp_max", baseForm.hp_max],
      ["shield", baseForm.shield],
      ["capacity", baseForm.capacity],
      ["level", baseForm.level],
      ["exp", baseForm.exp],
    ];
    for (const [k, raw] of entries) {
      const v = Number.parseInt(raw, 10);
      if (!Number.isNaN(v)) patch[k] = v;
    }
    void submitPropertyPatch(patch, "肉鸽基础属性与难度已更新", "apply-base");
  };

  const handleApplyModules = () => {
    const patch: Record<string, number> = {};
    for (const field of MODULE_FIELDS) {
      const raw = modForm[field.key].trim();
      if (raw !== "") {
        const v = Number.parseInt(raw, 10);
        if (!Number.isNaN(v)) patch[field.key] = v;
      }
    }
    if (Object.keys(patch).length === 0) {
      toast("请至少填写一项主题专属机制数值", "warn");
      return;
    }
    void submitPropertyPatch(patch, "主题专属机制资源已写入", "apply-mod");
  };

  const handleGrantTickets = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("grant-ticket");
    try {
      const count = Math.max(1, Math.min(10, Number.parseInt(ticketCount, 10) || 1));
      const res = await api<{ granted_ticket_ids: string[]; ticket_item_id: string; state: Rlv2StateData }>(
        "/api/admin/rlv2/tickets",
        {
          method: "POST",
          body: {
            player_id: reqPlayer,
            action: "grant",
            profession: ticketProf,
            count,
            sp: ticketSp,
            free: ticketFree,
            push_pending: ticketPending,
          },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(res.state);
      toast(`已发放 ${res.granted_ticket_ids.length} 张招募券 (${res.ticket_item_id})`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`发放失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleFreeShop = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("free-shop");
    try {
      const res = await api<{ goods_count: number; state: Rlv2StateData }>("/api/admin/rlv2/tickets", {
        method: "POST",
        body: { player_id: reqPlayer, action: "free_shop_refresh", discount: 0.0 },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(res.state);
      toast(`商店已刷新（${res.goods_count} 件商品，0 锭特惠）`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`刷新商店失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleMaxSquad = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("max-squad");
    try {
      const res = await api<{ upgraded: number; state: Rlv2StateData }>("/api/admin/rlv2/troop", {
        method: "POST",
        body: { player_id: reqPlayer, action: "max_all" },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(res.state);
      toast(`已升级 ${res.upgraded} 名干员至精二满级专三满模组`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`升级失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleRemoveChar = async (instId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`rm-${instId}`);
    try {
      const res = await api<{ state: Rlv2StateData }>("/api/admin/rlv2/troop", {
        method: "POST",
        body: { player_id: reqPlayer, action: "remove_char", inst_id: instId },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      syncFormsFromState(res.state);
      toast(`已移出干员 #${instId}`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`移出失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleLockEnding = async (endingId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`end-${endingId}`);
    try {
      const res = await api<{ state?: Rlv2StateData; granted_relics?: string[] }>(
        "/api/admin/rlv2/ending",
        {
          method: "POST",
          body: {
            player_id: reqPlayer,
            ending_id: endingId,
            grant_trigger_relics: grantTriggers,
          },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      if (res.state) {
        syncFormsFromState(res.state);
      } else {
        await loadState();
      }
      const granted = res.granted_relics?.length ?? 0;
      toast(
        granted > 0
          ? `已锁定结局 ${endingId} 并注入 ${granted} 件前置藏品`
          : `已锁定结局: ${endingId}`,
        "ok",
      );
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`锁定结局失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const active = Boolean(rlv2?.active);
  const troopChars = rlv2?.troop_chars ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        code="02 // INTEGRATED STRATEGIES BUILDER"
        title="肉鸽构筑"
        subtitle="精准修改资源数值、灾厄难度 (N0–N18)、各主题专属机制、招募券商店、小队满练与隐藏结局锁定"
        badge={
          <Badge tone={active ? "yellow" : "neutral"}>
            {active ? `${rlv2?.theme_name || rlv2?.theme} · N${rlv2?.modeGrade ?? 0}` : "NO ACTIVE RUN"}
          </Badge>
        }
        actions={
          <Button variant="secondary" size="sm" onClick={() => void loadState()}>
            <RefreshCw size={13} />
            刷新对局
          </Button>
        }
      />

      {!active && (
        <Banner tone="warn" title="当前玩家尚未开启集成战略对局">
          请先在游戏客户端内进入任意主题的集成战略开局，或在顶部栏切换至其他正在进行肉鸽的玩家存档。
        </Banner>
      )}

      {/* Row 1: Core Resources + Theme Modules */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Panel
          title="基础资源与难度控制"
          code="RESOURCES"
          accent="yellow"
          className="xl:col-span-6"
          actions={
            <Button
              variant="secondary"
              size="xs"
              loading={busy === "fill-max"}
              onClick={() =>
                void submitPropertyPatch(
                  { gold: 999, hope: 99, hp_current: 50, hp_max: 50, shield: 50, capacity: 20, level: 10 },
                  "已一键拉满基础资源数值",
                  "fill-max",
                )
              }
            >
              <Sparkles size={12} />
              一键拉满
            </Button>
          }
        >
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <Field label="源石锭" hint="gold">
                <Input
                  type="number"
                  mono
                  min={0}
                  value={baseForm.gold}
                  onChange={(e) => setBaseForm((p) => ({ ...p, gold: e.target.value }))}
                />
              </Field>
              <Field label="可用希望" hint="hope">
                <Input
                  type="number"
                  mono
                  min={0}
                  value={baseForm.hope}
                  onChange={(e) => setBaseForm((p) => ({ ...p, hope: e.target.value }))}
                />
              </Field>
              <Field label="当前生命" hint="hp">
                <Input
                  type="number"
                  mono
                  min={0}
                  value={baseForm.hp_current}
                  onChange={(e) => setBaseForm((p) => ({ ...p, hp_current: e.target.value }))}
                />
              </Field>
              <Field label="生命上限" hint="max">
                <Input
                  type="number"
                  mono
                  min={1}
                  value={baseForm.hp_max}
                  onChange={(e) => setBaseForm((p) => ({ ...p, hp_max: e.target.value }))}
                />
              </Field>
              <Field label="临时护盾" hint="shield">
                <Input
                  type="number"
                  mono
                  min={0}
                  value={baseForm.shield}
                  onChange={(e) => setBaseForm((p) => ({ ...p, shield: e.target.value }))}
                />
              </Field>
              <Field label="编队上限" hint="cap">
                <Input
                  type="number"
                  mono
                  min={1}
                  value={baseForm.capacity}
                  onChange={(e) => setBaseForm((p) => ({ ...p, capacity: e.target.value }))}
                />
              </Field>
              <Field label="指挥等级" hint="lv">
                <Input
                  type="number"
                  mono
                  min={1}
                  value={baseForm.level}
                  onChange={(e) => setBaseForm((p) => ({ ...p, level: e.target.value }))}
                />
              </Field>
              <Field label="指挥经验" hint="exp">
                <Input
                  type="number"
                  mono
                  min={0}
                  value={baseForm.exp}
                  onChange={(e) => setBaseForm((p) => ({ ...p, exp: e.target.value }))}
                />
              </Field>
            </div>

            <div className="p-3 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
              <RangeSlider
                label="灾厄 / 难易度等级 (N0 – N18)"
                value={baseForm.mode_grade}
                min={0}
                max={18}
                step={1}
                formatValue={(v) => `N${v}`}
                presets={[0, 3, 6, 10, 12, 15, 18]}
                onChange={(v) => setBaseForm((p) => ({ ...p, mode_grade: v }))}
              />
            </div>

            <div className="flex justify-end">
              <Button variant="primary" chamfer loading={busy === "apply-base"} onClick={handleApplyBase}>
                <Sliders size={13} />
                应用属性修改
              </Button>
            </div>
          </div>
        </Panel>

        <Panel
          title="主题专属机制资源"
          code="R2–R6 MODULES"
          subtitle="高亮当前主题模块"
          className="xl:col-span-6"
        >
          <div className="space-y-3.5">
            <div className="grid grid-cols-2 gap-2.5">
              {MODULE_FIELDS.map((f) => {
                const isCurrentTheme = active && rlv2?.theme === f.theme;
                return (
                  <div
                    key={f.key}
                    className={`p-2 rounded-[2px] border ${
                      isCurrentTheme
                        ? "bg-[var(--accent-cyan-soft)] border-[var(--accent-cyan-border)]"
                        : "bg-[var(--bg-elevated)]/55 border-[var(--border-subtle)]"
                    }`}
                  >
                    <Field label={f.label} hint={isCurrentTheme ? `${f.themeCode} 当前` : f.themeCode}>
                      <Input
                        type="number"
                        mono
                        compact
                        min={0}
                        placeholder={f.hint}
                        value={modForm[f.key]}
                        onChange={(e) => setModForm((p) => ({ ...p, [f.key]: e.target.value }))}
                      />
                    </Field>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 pt-1">
              <div className="ak-mono text-[10.5px] text-[var(--text-muted)] truncate flex-1">
                当前摘要:{" "}
                {active && rlv2?.module_summary
                  ? JSON.stringify(rlv2.module_summary)
                  : "--"}
              </div>
              <Button variant="primary" size="sm" loading={busy === "apply-mod"} onClick={handleApplyModules}>
                <Layers size={13} />
                写入主题机制
              </Button>
            </div>
          </div>
        </Panel>
      </div>

      {/* Row 2: Recruit Tickets + Squad */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Panel
          title="招募券发放与商店控制"
          code="TICKETS & SHOP"
          className="xl:col-span-5"
        >
          <div className="space-y-3.5">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <Field label="职业招募券" className="sm:col-span-2">
                <div className="flex items-center gap-2">
                  {ticketProf !== "RANDOM" && (
                    <div className="w-8 h-8 shrink-0 flex items-center justify-center bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
                      <OperatorClassIcon profession={ticketProf} size={17} />
                    </div>
                  )}
                  <Select value={ticketProf} onChange={(e) => setTicketProf(e.target.value)}>
                    {TICKET_PROFESSIONS.map((p) => (
                      <option key={p.value} value={p.value}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                </div>
              </Field>
              <Field label="发放数量" hint="1–10">
                <Input
                  type="number"
                  mono
                  min={1}
                  max={10}
                  value={ticketCount}
                  onChange={(e) => setTicketCount(e.target.value)}
                />
              </Field>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-3 px-2.5 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
                <span className="text-[12px] text-[var(--text-primary)]">资深 / 直招精二券 (_sp)</span>
                <ToggleSwitch checked={ticketSp} onChange={setTicketSp} ariaLabel="资深直招精二" />
              </div>
              <div className="flex items-center justify-between gap-3 px-2.5 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
                <span className="text-[12px] text-[var(--text-primary)]">0 希望临时招募 (FREE)</span>
                <ToggleSwitch checked={ticketFree} onChange={setTicketFree} ariaLabel="0 希望临时招募" />
              </div>
              <div className="flex items-center justify-between gap-3 px-2.5 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
                <span className="text-[12px] text-[var(--text-primary)]">立即弹出招募待办</span>
                <ToggleSwitch
                  checked={ticketPending}
                  onChange={setTicketPending}
                  accent="cyan"
                  ariaLabel="立即弹出招募待办"
                />
              </div>
            </div>

            <div className="flex items-center gap-2 flex-wrap pt-1">
              <Button variant="primary" chamfer loading={busy === "grant-ticket"} onClick={() => void handleGrantTickets()}>
                <Ticket size={13} />
                发放招募券
              </Button>
              <Button variant="secondary" loading={busy === "free-shop"} onClick={() => void handleFreeShop()}>
                <Store size={13} />
                0 锭刷新当前商店
              </Button>
            </div>
          </div>
        </Panel>

        <Panel
          title="当前肉鸽小队"
          code={`SQUAD · ${troopChars.length}`}
          className="xl:col-span-7"
          noPad
          actions={
            <Button
              variant="cyan"
              size="xs"
              loading={busy === "max-squad"}
              onClick={() => void handleMaxSquad()}
            >
              <Swords size={12} />
              全员精二满级专三满模组
            </Button>
          }
        >
          {troopChars.length === 0 ? (
            <div className="p-4">
              <EmptyState
                title="当前肉鸽小队为空"
                description="可通过左侧发放招募券，或前往「限定特殊干员」页一键空降干员"
              />
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[300px] overflow-y-auto ak-scroll">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead className="sticky top-0 bg-[var(--bg-elevated)] border-b border-[var(--border-default)] text-[var(--text-muted)] text-[11px] ak-mono">
                  <tr>
                    <th className="py-2 px-3 font-medium">ID</th>
                    <th className="py-2 px-3 font-medium">干员</th>
                    <th className="py-2 px-3 font-medium">职业</th>
                    <th className="py-2 px-3 font-medium">练度</th>
                    <th className="py-2 px-3 font-medium">类型</th>
                    <th className="py-2 px-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {troopChars.map((c) => (
                    <tr key={c.inst_id} className="hover:bg-[var(--bg-hover)]/50">
                      <td className="py-2 px-3 ak-mono text-[var(--text-dim)]">#{c.inst_id}</td>
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[var(--text-primary)]">{c.name}</span>
                          <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">{c.char_id}</span>
                        </div>
                      </td>
                      <td className="py-2 px-3">
                        <OperatorClassIcon profession={c.profession} size={14} showLabel />
                      </td>
                      <td className="py-2 px-3 ak-mono text-[var(--text-secondary)]">
                        精{c.evolve} Lv.{c.level}
                      </td>
                      <td className="py-2 px-3">
                        <Badge tone={c.type === "FREE" ? "emerald" : "neutral"}>{c.type}</Badge>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <Button
                          variant="danger"
                          size="xs"
                          loading={busy === `rm-${c.inst_id}`}
                          onClick={() => void handleRemoveChar(String(c.inst_id))}
                        >
                          <Trash2 size={11} />
                          移出
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      </div>

      {/* Row 3: Hidden Endings Lock */}
      <Panel
        title="隐藏结局一键就绪"
        code={endingsTheme.toUpperCase()}
        subtitle="锁定目标结局路线并可选同步注入对应触发藏品"
        actions={
          <div className="flex items-center gap-2.5 flex-wrap">
            <label className="inline-flex items-center gap-2 text-[11.5px] text-[var(--text-secondary)] cursor-pointer">
              <ToggleSwitch
                checked={grantTriggers}
                onChange={setGrantTriggers}
                ariaLabel="同时注入结局前置藏品"
              />
              <span>注入前置藏品</span>
            </label>
            <Select
              compact
              mono
              value={endingsTheme}
              onChange={(e) => setEndingsTheme(e.target.value)}
              className="!w-auto"
            >
              {ROGUE_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.name}
                </option>
              ))}
            </Select>
            <Button
              variant="ghost"
              size="xs"
              loading={loadingEndings}
              onClick={() => void loadEndings(endingsTheme)}
            >
              <RefreshCw size={12} />
            </Button>
          </div>
        }
      >
        {endings.length === 0 ? (
          <EmptyState
            icon={<Compass size={22} />}
            title={loadingEndings ? "正在检索主题结局..." : "当前主题暂无可锁定隐藏结局"}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {endings.map((ed) => {
              const eid = ed.id || ed.ending_id || "";
              const triggers = ed.recommended_relics ?? ed.trigger_relics ?? ed.relic_ids ?? [];
              return (
                <div
                  key={eid}
                  className="flex flex-col justify-between gap-3 p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] hover:border-[var(--border-strong)] transition-colors"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-[13.5px] font-bold text-[var(--text-primary)] m-0 leading-snug">
                        {ed.name || eid}
                      </h3>
                      <Badge tone="neutral">{eid}</Badge>
                    </div>
                    {(ed.desc || ed.usage) && (
                      <p className="text-[11.5px] text-[var(--text-muted)] m-0 leading-relaxed line-clamp-3">
                        {ed.desc || ed.usage}
                      </p>
                    )}
                    {triggers.length > 0 && (
                      <div className="space-y-1 pt-1">
                        <div className="ak-mono text-[10px] text-[var(--text-dim)] uppercase">
                          前置藏品 ({triggers.length})
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {triggers.map((t, idx) => {
                            const label = typeof t === "string" ? t : t.name || t.id;
                            const tip = typeof t === "string" ? t : t.usage || t.id;
                            return (
                              <span
                                key={`${eid}-tr-${idx}`}
                                title={tip}
                                className="px-1.5 py-0.5 text-[11px] bg-[var(--bg-panel)] border border-[var(--border-default)] text-[var(--text-secondary)] rounded-[2px]"
                              >
                                {label}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy === `end-${eid}`}
                    onClick={() => void handleLockEnding(eid)}
                    className="w-full"
                  >
                    <Flag size={12} />
                    锁定此结局
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
}
