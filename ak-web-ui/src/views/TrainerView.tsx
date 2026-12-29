import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Boxes,
  Coins,
  CopyPlus,
  CornerUpLeft,
  Crosshair,
  Eye,
  Flame,
  Gauge,
  HeartPulse,
  Image,
  Infinity as InfinityIcon,
  Keyboard,
  MapPin,
  PauseCircle,
  PlayCircle,
  Radar,
  RotateCcw,
  Shield,
  Skull,
  Sparkles,
  Swords,
  TimerReset,
  Trophy,
  Unlock,
  Users,
  Zap,
} from "lucide-react";
import { api } from "../api/client";
import {
  Badge,
  Button,
  PageHeader,
  Panel,
  RangeSlider,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";
import type { TrainerState } from "../types/api";

type TrainerBoolKey =
  | "god_mode"
  | "instant_kill"
  | "heal_everyone"
  | "true_aoe"
  | "zero_cost"
  | "zero_deploy_cnt"
  | "deploy_everywhere"
  | "zero_cooldown"
  | "withdraw_everything"
  | "no_sp"
  | "unlimited_ammo"
  | "auto_skill"
  | "global_range"
  | "anti_air"
  | "pause_deploy"
  | "vision"
  | "unlimited_token"
  | "no_ban_card"
  | "allow_dup_char";

interface SwitchSpec {
  key: TrainerBoolKey;
  title: string;
  desc: string;
  tooltip: string;
  icon: React.ReactNode;
}

interface SwitchCategory {
  id: string;
  code: string;
  title: string;
  subtitle: string;
  accent: "yellow" | "cyan";
  items: SwitchSpec[];
}

const ALL_BOOL_KEYS: TrainerBoolKey[] = [
  "god_mode",
  "instant_kill",
  "heal_everyone",
  "true_aoe",
  "zero_cost",
  "zero_deploy_cnt",
  "deploy_everywhere",
  "zero_cooldown",
  "withdraw_everything",
  "no_sp",
  "unlimited_ammo",
  "auto_skill",
  "global_range",
  "anti_air",
  "pause_deploy",
  "vision",
  "unlimited_token",
  "no_ban_card",
  "allow_dup_char",
];

const SWITCH_CATEGORIES: SwitchCategory[] = [
  {
    id: "combat",
    code: "CAT-01",
    title: "生存与输出",
    subtitle: "伤害判定、免疫致死与群体打击",
    accent: "yellow",
    items: [
      {
        key: "god_mode",
        title: "我方无敌",
        desc: "干员免疫致死与所有伤害",
        tooltip: "开启后我方干员及召唤物免疫所有敌方伤害与环境掉血",
        icon: <Shield size={14} />,
      },
      {
        key: "instant_kill",
        title: "一击必杀",
        desc: "任意攻击直接秒杀目标敌人",
        tooltip: "我方任意一次伤害命中后立即清零敌方生命值",
        icon: <Skull size={14} />,
      },
      {
        key: "heal_everyone",
        title: "治疗绝食单位",
        desc: "医疗可治疗绝食干员与召唤物",
        tooltip: "解除绝食职业、武者与召唤物无法被常规医疗选中的限制",
        icon: <HeartPulse size={14} />,
      },
      {
        key: "true_aoe",
        title: "全员群体攻击",
        desc: "单体攻击扩展为范围群体伤害",
        tooltip: "将常规单体普攻与技能伤害扩展为攻击范围内全部敌方目标",
        icon: <Flame size={14} />,
      },
    ],
  },
  {
    id: "deploy",
    code: "CAT-02",
    title: "费用与部署",
    subtitle: "部署费用、人口上限与地形约束",
    accent: "yellow",
    items: [
      {
        key: "zero_cost",
        title: "零费用部署",
        desc: "部署干员不消耗部署费用",
        tooltip: "部署干员与装置时费用扣除归零，开局即可直接下场",
        icon: <Coins size={14} />,
      },
      {
        key: "zero_deploy_cnt",
        title: "无限部署位",
        desc: "部署不再占用场上人口上限",
        tooltip: "干员与召唤物部署后不消耗当前剩余可部署人数",
        icon: <Users size={14} />,
      },
      {
        key: "deploy_everywhere",
        title: "全地形部署",
        desc: "高台与地面任意地块均可放置",
        tooltip: "无视近战位/远程位地形标签，任意可行走或高台格自由部署",
        icon: <MapPin size={14} />,
      },
      {
        key: "zero_cooldown",
        title: "零再部署冷却",
        desc: "撤退或阵亡后立即可以再部署",
        tooltip: "干员撤退或重伤后冷却时间清零，实现无限快活空降",
        icon: <TimerReset size={14} />,
      },
      {
        key: "withdraw_everything",
        title: "强制可撤退",
        desc: "允许撤退不可撤退单位与装置",
        tooltip: "解除特殊干员、召唤物或剧情绑定单位的禁止撤退锁定",
        icon: <CornerUpLeft size={14} />,
      },
    ],
  },
  {
    id: "skill-range",
    code: "CAT-03",
    title: "技力与射程",
    subtitle: "技力回转、弹药消耗与攻击覆盖",
    accent: "cyan",
    items: [
      {
        key: "no_sp",
        title: "无限技力秒开",
        desc: "技能无需技力冷却随时释放",
        tooltip: "所有干员技能技力实时拉满，关闭后即可无缝再次启动",
        icon: <Zap size={14} />,
      },
      {
        key: "unlimited_ammo",
        title: "弹药永不消耗",
        desc: "弹药类技能保持满弹药状态",
        tooltip: "弹药机制技能攻击时不减少剩余弹数，持续维持爆发状态",
        icon: <InfinityIcon size={14} />,
      },
      {
        key: "auto_skill",
        title: "技能自动释放",
        desc: "手动技能就绪后自动触发开启",
        tooltip: "自动释放所有处于可开启状态的手动技能，适合挂机刷图",
        icon: <PlayCircle size={14} />,
      },
      {
        key: "global_range",
        title: "全图攻击范围",
        desc: "攻击与治疗范围覆盖整张地图",
        tooltip: "无视攻击范围网格限制，全图锁定任意敌方或友方目标",
        icon: <Radar size={14} />,
      },
      {
        key: "anti_air",
        title: "全员对空打击",
        desc: "近战与地面单位可攻击无人机",
        tooltip: "赋予近战干员与地面单位对飞行敌人的索敌与伤害能力",
        icon: <Crosshair size={14} />,
      },
    ],
  },
  {
    id: "rules",
    code: "CAT-04",
    title: "规则突破",
    subtitle: "战术暂停、视野迷雾与编队解锁",
    accent: "cyan",
    items: [
      {
        key: "pause_deploy",
        title: "暂停自由部署",
        desc: "战术暂停期间自由部署与开技能",
        tooltip: "游戏暂停状态下仍可拖动部署干员、调整朝向并开启技能",
        icon: <PauseCircle size={14} />,
      },
      {
        key: "vision",
        title: "全图驱散迷雾",
        desc: "驱散肉鸽与关卡暗雾获得全视野",
        tooltip: "自动点亮集成战略、生息演算与暗雾关卡的全部隐藏视野",
        icon: <Eye size={14} />,
      },
      {
        key: "unlimited_token",
        title: "无限召唤物",
        desc: "召唤物同时在场数量无上限",
        tooltip: "召唤师与装置类干员可无限放置召唤物而不受持有上限限制",
        icon: <Boxes size={14} />,
      },
      {
        key: "no_ban_card",
        title: "无视禁卡限制",
        desc: "解除合约与关卡的干员禁用",
        tooltip: "在危机合约词条或特殊活动禁用位中强制允许全部干员出战",
        icon: <Unlock size={14} />,
      },
      {
        key: "allow_dup_char",
        title: "同名异格同队",
        desc: "解除同名干员同队编队限制",
        tooltip: "允许本体与异格干员或同名特殊单位同时编入同一作战小队",
        icon: <CopyPlus size={14} />,
      },
    ],
  },
];

interface TrainerPreset {
  id: string;
  code: string;
  label: string;
  desc: string;
  icon: React.ReactNode;
  patch: Record<string, boolean | number>;
}

function buildPresetPatch(
  enabledKeys: TrainerBoolKey[],
  damageMult: number,
  speedMult: number,
): Record<string, boolean | number> {
  const onSet = new Set<TrainerBoolKey>(enabledKeys);
  const patch: Record<string, boolean | number> = {
    damage_mult: damageMult,
    speed_mult: speedMult,
  };
  for (const key of ALL_BOOL_KEYS) {
    patch[key] = onSet.has(key);
  }
  return patch;
}

const TRAINER_PRESETS: TrainerPreset[] = [
  {
    id: "roguelike-fun",
    code: "P-01",
    label: "肉鸽爽玩",
    desc: "零费 · 无限位 · 零冷却 · 秒技力 · 2x 伤速",
    icon: <Sparkles size={14} />,
    patch: buildPresetPatch(
      ["zero_cost", "zero_deploy_cnt", "zero_cooldown", "no_sp", "pause_deploy", "vision"],
      2.0,
      2.0,
    ),
  },
  {
    id: "musou",
    code: "P-02",
    label: "无双秒杀",
    desc: "无敌 · 秒杀 · 全图群攻对空 · 10x 伤害",
    icon: <Swords size={14} />,
    patch: buildPresetPatch(
      [
        "god_mode",
        "instant_kill",
        "zero_cost",
        "zero_deploy_cnt",
        "deploy_everywhere",
        "zero_cooldown",
        "no_sp",
        "unlimited_ammo",
        "unlimited_token",
        "global_range",
        "anti_air",
        "true_aoe",
        "pause_deploy",
        "vision",
      ],
      10.0,
      2.0,
    ),
  },
  {
    id: "qol-vision",
    code: "P-03",
    label: "纯便利视野",
    desc: "仅开暂停部署 · 全图视野 · 2x 局内倍速",
    icon: <Eye size={14} />,
    patch: buildPresetPatch(["pause_deploy", "vision"], 1.0, 2.0),
  },
  {
    id: "default",
    code: "RST",
    label: "恢复默认",
    desc: "关闭全部作弊项，仅保留暂停部署与视野",
    icon: <RotateCcw size={14} />,
    patch: { reset: true },
  },
];

const HOTKEY_STRIP: ReadonlyArray<{ key: string; label: string }> = [
  { key: "Insert", label: "DX11 菜单" },
  { key: "F6", label: "DPS 浮窗" },
  { key: "F7", label: "修改器总开关" },
  { key: "F8", label: "倍速轮换" },
  { key: "F9", label: "清场秒杀" },
  { key: "F10", label: "直接胜利" },
];

export default function TrainerView() {
  const { refreshTick, refreshStatus, toast } = useApp();

  const [trainer, setTrainer] = useState<TrainerState | null>(null);
  const [damageDraft, setDamageDraft] = useState<number>(1.0);
  const [speedDraft, setSpeedDraft] = useState<number>(1.0);
  const [busyKey, setBusyKey] = useState<string>("");
  const sliderTimersRef = useRef<{ damage?: number; speed?: number }>({});
  const patchSeqRef = useRef<number>(0);
  const lastConfirmedRef = useRef<{ damage: number; speed: number; revision: number }>({
    damage: 1.0,
    speed: 1.0,
    revision: -1,
  });

  const cancelPendingSliders = useCallback((which: "all" | "damage" | "speed" = "all") => {
    if ((which === "all" || which === "damage") && sliderTimersRef.current.damage !== undefined) {
      window.clearTimeout(sliderTimersRef.current.damage);
      sliderTimersRef.current.damage = undefined;
    }
    if ((which === "all" || which === "speed") && sliderTimersRef.current.speed !== undefined) {
      window.clearTimeout(sliderTimersRef.current.speed);
      sliderTimersRef.current.speed = undefined;
    }
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingSliders("all");
    };
  }, [cancelPendingSliders]);

  const loadTrainer = useCallback(async () => {
    const reqSeq = ++patchSeqRef.current;
    try {
      const data = await api<TrainerState>("/api/admin/trainer/state");
      if (reqSeq !== patchSeqRef.current) return;
      const dmg = Number(data.damage_mult ?? 1);
      const spd = Number(data.speed_mult ?? 1);
      lastConfirmedRef.current = {
        damage: dmg,
        speed: spd,
        revision: Number(data.revision ?? 0),
      };
      setTrainer(data);
      setDamageDraft(dmg);
      setSpeedDraft(spd);
    } catch (e) {
      if (reqSeq !== patchSeqRef.current) return;
      toast(`读取修改器状态失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [toast]);

  useEffect(() => {
    void loadTrainer();
  }, [loadTrainer, refreshTick]);

  const applyPatch = useCallback(
    async (
      patch: Record<string, unknown>,
      okMsg?: string,
      busyId = "",
      opts?: { cancelSliders?: "all" | "damage" | "speed" | "none" },
    ) => {
      const cancelMode =
        opts?.cancelSliders ??
        ("reset" in patch || ("damage_mult" in patch && "speed_mult" in patch)
          ? "all"
          : "damage_mult" in patch
            ? "damage"
            : "speed_mult" in patch
              ? "speed"
              : "none");
      if (cancelMode !== "none") {
        cancelPendingSliders(cancelMode);
      }

      const reqSeq = ++patchSeqRef.current;
      if (busyId) setBusyKey(busyId);
      try {
        const data = await api<TrainerState>("/api/admin/trainer/state", {
          method: "POST",
          body: patch,
        });
        const respRev = Number(data.revision ?? 0);
        if (reqSeq !== patchSeqRef.current && respRev <= lastConfirmedRef.current.revision) {
          return;
        }
        const dmg = Number(data.damage_mult ?? 1);
        const spd = Number(data.speed_mult ?? 1);
        lastConfirmedRef.current = { damage: dmg, speed: spd, revision: respRev };
        setTrainer(data);
        if (sliderTimersRef.current.damage === undefined) setDamageDraft(dmg);
        if (sliderTimersRef.current.speed === undefined) setSpeedDraft(spd);
        await refreshStatus();
        if (okMsg) toast(okMsg, "ok");
      } catch (e) {
        if (reqSeq === patchSeqRef.current) {
          if (sliderTimersRef.current.damage === undefined) {
            setDamageDraft(lastConfirmedRef.current.damage);
          }
          if (sliderTimersRef.current.speed === undefined) {
            setSpeedDraft(lastConfirmedRef.current.speed);
          }
        }
        toast(`更新修改器失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      } finally {
        if (busyId) setBusyKey("");
      }
    },
    [cancelPendingSliders, refreshStatus, toast],
  );

  // Determine which preset matches current trainer state (if any)
  const activePresetId = useMemo(() => {
    if (!trainer) return "";
    for (const preset of TRAINER_PRESETS) {
      if (preset.id === "default") {
        const allOff = ALL_BOOL_KEYS.every((k) => {
          const expected = k === "pause_deploy" || k === "vision";
          return Boolean(trainer[k]) === expected;
        });
        if (
          allOff &&
          Math.abs(Number(trainer.damage_mult ?? 1) - 1) < 1e-4 &&
          Math.abs(Number(trainer.speed_mult ?? 1) - 1) < 1e-4
        ) {
          return "default";
        }
        continue;
      }
      const matches = ALL_BOOL_KEYS.every((k) => Boolean(trainer[k]) === Boolean(preset.patch[k]));
      if (
        matches &&
        Math.abs(Number(trainer.damage_mult ?? 1) - Number(preset.patch.damage_mult)) < 1e-4 &&
        Math.abs(Number(trainer.speed_mult ?? 1) - Number(preset.patch.speed_mult)) < 1e-4
      ) {
        return preset.id;
      }
    }
    return "";
  }, [trainer]);

  const enabledCheatCount = useMemo(() => {
    if (!trainer) return 0;
    let cnt = 0;
    for (const k of ALL_BOOL_KEYS) {
      if (k === "pause_deploy" || k === "vision") continue;
      if (trainer[k]) cnt += 1;
    }
    if (Math.abs(Number(trainer.damage_mult ?? 1) - 1) > 1e-4) cnt += 1;
    if (Math.abs(Number(trainer.speed_mult ?? 1) - 1) > 1e-4) cnt += 1;
    return cnt;
  }, [trainer]);

  const pendingCmdCount = Array.isArray(trainer?.pending_commands)
    ? (trainer.pending_commands as unknown[]).length
    : 0;

  return (
    <div className="space-y-4">
      <PageHeader
        code="06 // BATTLE TRAINER · AK_MOD.DLL"
        title="局内战斗修改器"
        subtitle="与游戏客户端内 C++ 反射注入模块共享状态，开关与倍率调节毫秒级热同步至当前战斗"
        badge={
          <Badge tone={enabledCheatCount > 0 ? "yellow" : "neutral"}>
            REV #{trainer?.revision ?? 1} · {enabledCheatCount} 项生效
          </Badge>
        }
        actions={
          <>
            <Button
              variant="danger"
              size="sm"
              loading={busyKey === "cmd-kill"}
              title="向当前对局下发清场指令，立即消灭场上全部敌方单位 (游戏内热键 F9)"
              onClick={() =>
                void applyPatch({ command: "kill_all_enemies" }, "已下发即时指令：清场秒杀全敌", "cmd-kill")
              }
            >
              <Skull size={13} />
              清场秒杀全敌
              <kbd className="ak-mono text-[10px] px-1 py-0.2 bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-muted)] rounded-[1px]">
                F9
              </kbd>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={busyKey === "cmd-win"}
              title="向当前对局下发立即胜利指令 (游戏内热键 F10)"
              onClick={() =>
                void applyPatch({ command: "win_battle" }, "已下发即时指令：直接战斗胜利", "cmd-win")
              }
            >
              <Trophy size={13} />
              直接战斗胜利
              <kbd className="ak-mono text-[10px] px-1 py-0.2 bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-muted)] rounded-[1px]">
                F10
              </kbd>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={busyKey === "cmd-illust"}
              title="通知客户端热重载 assets/custom_illusts 自定义立绘缓存"
              onClick={() =>
                void applyPatch({ command: "reload_illusts" }, "已下发指令：重载自定义立绘", "cmd-illust")
              }
            >
              <Image size={13} />
              重载立绘
            </Button>
          </>
        }
      />

      {/* 4 Instant 1-Click Presets + Hotkey Telemetry Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
        {TRAINER_PRESETS.map((preset) => {
          const isActive = activePresetId === preset.id;
          const isBusy = busyKey === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              disabled={Boolean(busyKey)}
              onClick={() =>
                void applyPatch(preset.patch, `已应用方案：${preset.label}`, preset.id, {
                  cancelSliders: "all",
                })
              }
              className={`group relative overflow-hidden flex items-start gap-3 p-3 text-left rounded-[2px] border transition-colors cursor-pointer disabled:opacity-50 ${
                isActive
                  ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)]"
                  : "bg-[var(--bg-panel)] text-[var(--text-primary)] border-[var(--border-default)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
              }`}
            >
              <span
                className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                  isActive
                    ? "bg-[var(--active-bar)]"
                    : "bg-[var(--border-default)] group-hover:bg-[var(--accent-yellow)]"
                }`}
              />
              <div
                className={`w-8 h-8 shrink-0 flex items-center justify-center rounded-[2px] border ${
                  isActive
                    ? "bg-[var(--accent-yellow)] text-[#090a0d] border-transparent"
                    : "bg-[var(--bg-elevated)] text-[var(--text-secondary)] border-[var(--border-default)] group-hover:text-[var(--text-primary)]"
                }`}
              >
                {isBusy ? (
                  <span className="w-3.5 h-3.5 border-2 border-current border-t-transparent rounded-full animate-spin" />
                ) : (
                  preset.icon
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold tracking-tight truncate">
                    {preset.label}
                  </span>
                  <span
                    className={`ak-mono text-[9.5px] px-1.5 py-0.5 rounded-[1px] shrink-0 ${
                      isActive
                        ? "bg-[var(--accent-yellow)] text-[#090a0d] font-bold"
                        : "bg-[var(--bg-inset)] text-[var(--text-dim)] border border-[var(--border-subtle)]"
                    }`}
                  >
                    {isActive ? "ACTIVE" : preset.code}
                  </span>
                </div>
                <div
                  className={`text-[11px] mt-1 leading-snug truncate ${
                    isActive ? "text-[var(--active-text)]/80" : "text-[var(--text-muted)]"
                  }`}
                >
                  {preset.desc}
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Stepped Multipliers + Live Hotkey Reference */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <Panel
          title="伤害倍率"
          code="OUTPUT"
          subtitle="缩放我方干员造成的全部伤害"
          className="lg:col-span-5"
          actions={
            <div className="flex items-center gap-2">
              <Swords size={12} className="text-[var(--text-muted)]" />
              <span className="ak-mono text-[14px] font-bold px-2 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] text-[var(--accent-yellow)] endfield:text-[var(--text-primary)]">
                {damageDraft.toFixed(1)}x
              </span>
            </div>
          }
        >
          <RangeSlider
            id="tr-damage-slider"
            value={damageDraft}
            min={0.5}
            max={50}
            step={0.5}
            formatValue={(v) => `${v.toFixed(1)}x`}
            presets={[0.5, 1, 2, 5, 10, 20, 50]}
            onChange={(val) => {
              setDamageDraft(val);
              cancelPendingSliders("damage");
              sliderTimersRef.current.damage = window.setTimeout(() => {
                sliderTimersRef.current.damage = undefined;
                void applyPatch({ damage_mult: val }, undefined, "", { cancelSliders: "none" });
              }, 140);
            }}
          />
        </Panel>

        <Panel
          title="局内倍速"
          code="TIMESCALE"
          subtitle="调节战斗引擎时间流速"
          className="lg:col-span-5"
          actions={
            <div className="flex items-center gap-2">
              <Badge tone="neutral">
                <Gauge size={11} />
                F8 轮换
              </Badge>
              <span className="ak-mono text-[14px] font-bold px-2 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] text-[var(--accent-cyan)]">
                {speedDraft.toFixed(1)}x
              </span>
            </div>
          }
        >
          <RangeSlider
            id="tr-speed-slider"
            value={speedDraft}
            min={0.5}
            max={10}
            step={0.5}
            formatValue={(v) => `${v.toFixed(1)}x`}
            presets={[0.5, 1, 2, 3, 4, 6, 10]}
            onChange={(val) => {
              setSpeedDraft(val);
              cancelPendingSliders("speed");
              sliderTimersRef.current.speed = window.setTimeout(() => {
                sliderTimersRef.current.speed = undefined;
                void applyPatch({ speed_mult: val }, undefined, "", { cancelSliders: "none" });
              }, 140);
            }}
          />
        </Panel>

        <Panel
          title="局内热键"
          code="HOTKEYS"
          className="lg:col-span-2"
          bodyClassName="p-2.5 flex flex-col justify-between gap-1.5"
          actions={<Keyboard size={12} className="text-[var(--text-muted)]" />}
        >
          <div className="grid grid-cols-2 lg:grid-cols-1 gap-1">
            {HOTKEY_STRIP.map((hk) => (
              <div
                key={hk.key}
                className="flex items-center justify-between gap-2 text-[11px] leading-tight"
              >
                <kbd className="ak-mono text-[10px] px-1.5 py-0.5 bg-[var(--bg-inset)] border border-[var(--border-default)] text-[var(--text-primary)] rounded-[2px] shrink-0">
                  {hk.key}
                </kbd>
                <span className="text-[var(--text-muted)] truncate">{hk.label}</span>
              </div>
            ))}
          </div>
          {pendingCmdCount > 0 && (
            <div className="ak-mono text-[10px] text-[var(--accent-cyan)] pt-1 border-t border-[var(--border-subtle)]">
              队列待消费: {pendingCmdCount}
            </div>
          )}
        </Panel>
      </div>

      {/* 4 Semantic Switch Categories (19 Switches Total, Zero Raw Field Clutter) */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
        {SWITCH_CATEGORIES.map((cat) => {
          const activeInCat = cat.items.filter((it) => Boolean(trainer?.[it.key])).length;
          return (
            <Panel
              key={cat.id}
              title={cat.title}
              code={cat.code}
              subtitle={cat.subtitle}
              accent={activeInCat > 0 ? cat.accent : "none"}
              actions={
                <Badge tone={activeInCat > 0 ? (cat.accent === "yellow" ? "yellow" : "cyan") : "neutral"}>
                  {activeInCat} / {cat.items.length}
                </Badge>
              }
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {cat.items.map((sw) => {
                  const checked = Boolean(trainer?.[sw.key]);
                  return (
                    <div
                      key={sw.key}
                      title={sw.tooltip}
                      onClick={() => void applyPatch({ [sw.key]: !checked })}
                      className={`group flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-[2px] border transition-colors cursor-pointer select-none ${
                        checked
                          ? cat.accent === "yellow"
                            ? "bg-[var(--accent-yellow-soft)] border-[var(--accent-yellow-border)] endfield:bg-[var(--bg-elevated)] endfield:border-[#0e1116]"
                            : "bg-[var(--accent-cyan-soft)] border-[var(--accent-cyan-border)] endfield:bg-[var(--bg-elevated)] endfield:border-[var(--accent-cyan)]"
                          : "bg-[var(--bg-elevated)]/65 border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <div
                          className={`mt-0.5 shrink-0 ${
                            checked
                              ? cat.accent === "yellow"
                                ? "text-[var(--accent-yellow)] endfield:text-[#0e1116]"
                                : "text-[var(--accent-cyan)]"
                              : "text-[var(--text-muted)] group-hover:text-[var(--text-secondary)]"
                          }`}
                        >
                          {sw.icon}
                        </div>
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-tight truncate">
                            {sw.title}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-snug truncate">
                            {sw.desc}
                          </div>
                        </div>
                      </div>
                      <div onClick={(e) => e.stopPropagation()}>
                        <ToggleSwitch
                          checked={checked}
                          accent={cat.accent}
                          ariaLabel={sw.title}
                          onChange={(next) => void applyPatch({ [sw.key]: next })}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </Panel>
          );
        })}
      </div>
    </div>
  );
}
