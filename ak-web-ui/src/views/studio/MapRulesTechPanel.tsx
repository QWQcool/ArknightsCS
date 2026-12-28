import React, { useMemo } from "react";
import { Check, Cpu, RefreshCw, Save, ShieldAlert, Sparkles } from "lucide-react";
import { Badge, Button, Field, Input, Panel, Select, ToggleSwitch } from "../../components";
import {
  STUDIO_TECH_BRANCHES,
  resolveTechBranchKey,
  type StudioPackSummary,
  type StudioRulesState,
  type StudioTechNode,
} from "./mapTypes";

export interface MapRulesTechPanelProps {
  rules: StudioRulesState;
  rulesHooksActive: boolean;
  rulesSaving: boolean;
  packs: StudioPackSummary[];
  techNodes: StudioTechNode[];
  techTotal: number;
  techLoading: boolean;
  onChangeRules: (patch: Partial<StudioRulesState>) => void;
  onSaveRules: () => void;
  onRefreshRules: () => void;
  onToggleTech: (nodeId: string, enabled: boolean) => void;
  onSetAllTech: (enabled: boolean) => void;
  onRefreshTech: () => void;
}

const RULE_SWITCHES: Array<{
  key: "endless_mode" | "chaos_blind_shop" | "chaos_locked_squad" | "chaos_gacha_recruit";
  code: string;
  title: string;
  desc: string;
  accent: "yellow" | "cyan";
}> = [
  {
    key: "endless_mode",
    code: "ENDLESS",
    title: "无尽深渊模式",
    desc: "通关第 5/6 层后循环进阶并逐层提升敌方数值",
    accent: "yellow",
  },
  {
    key: "chaos_blind_shop",
    code: "BLIND SHOP",
    title: "盲盒 1 锭商店",
    desc: "商店商品全部改为 1 源石锭随机盲盒抽选",
    accent: "cyan",
  },
  {
    key: "chaos_locked_squad",
    code: "LOCKED SQUAD",
    title: "锁定阵容挑战",
    desc: "开局锁定初始阵容，考验精简构筑与策略通关",
    accent: "yellow",
  },
  {
    key: "chaos_gacha_recruit",
    code: "GACHA RECRUIT",
    title: "赌狗随机招募",
    desc: "招募券结果改为全池随机干员盲抽",
    accent: "cyan",
  },
];

export const MapRulesTechPanel: React.FC<MapRulesTechPanelProps> = ({
  rules,
  rulesHooksActive,
  rulesSaving,
  packs,
  techNodes,
  techTotal,
  techLoading,
  onChangeRules,
  onSaveRules,
  onRefreshRules,
  onToggleTech,
  onSetAllTech,
  onRefreshTech,
}) => {
  const activeTechCount = useMemo(
    () => techNodes.filter((n) => n.enabled).length,
    [techNodes],
  );

  const branches = useMemo(() => {
    const map = new Map<string, StudioTechNode[]>(STUDIO_TECH_BRANCHES.map((b) => [b.key, []]));
    techNodes.forEach((n) => {
      const key = resolveTechBranchKey(n.branch);
      map.get(key)?.push(n);
    });
    return map;
  }, [techNodes]);

  const packExistsInList = useMemo(
    () => !rules.active_pack_id || packs.some((p) => String(p.id) === String(rules.active_pack_id)),
    [packs, rules.active_pack_id],
  );

  return (
    <div className="flex flex-col gap-3 pb-4">
      {/* Card 1: Endless / Seed / Chaos Rules Engine */}
      <Panel
        title="无尽 / 种子 / 混沌规则引擎"
        code="STUDIO RULES"
        accent="yellow"
        actions={
          <div className="flex items-center gap-1.5">
            <Badge tone={rulesHooksActive ? "emerald" : "neutral"}>
              {rulesHooksActive ? "HOOKS ACTIVE" : "HOOKS READY"}
            </Badge>
            <Button variant="ghost" size="xs" onClick={onRefreshRules}>
              <RefreshCw size={11} />
              刷新
            </Button>
            <Button variant="primary" size="xs" loading={rulesSaving} onClick={onSaveRules}>
              <Save size={11} />
              保存规则
            </Button>
          </div>
        }
        bodyClassName="flex flex-col gap-3"
      >
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {RULE_SWITCHES.map((item) => {
            const checked = rules[item.key];
            return (
              <div
                key={item.key}
                className={`flex items-start justify-between gap-3 p-3 rounded-[2px] border transition-colors ${
                  checked
                    ? "bg-[var(--bg-elevated)] border-[var(--accent-yellow-border)] endfield:border-[#0e1116]"
                    : "bg-[var(--bg-inset)]/60 border-[var(--border-default)]"
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 mb-1">
                    <ShieldAlert size={11} className="text-[var(--text-dim)] shrink-0" />
                    <span className="ak-mono text-[9.5px] uppercase tracking-[0.12em] text-[var(--text-dim)]">
                      {item.code}
                    </span>
                    {checked && <Badge tone="yellow">ON</Badge>}
                  </div>
                  <div className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-tight">
                    {item.title}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-1 leading-snug">
                    {item.desc}
                  </div>
                </div>
                <ToggleSwitch
                  checked={checked}
                  accent={item.accent}
                  ariaLabel={item.title}
                  onChange={(v) => onChangeRules({ [item.key]: v })}
                />
              </div>
            );
          })}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="p-2.5 bg-[var(--bg-elevated)]/70 border border-[var(--border-default)] rounded-[2px]">
            <Field label="固定随机种子" hint="CUSTOM SEED" htmlFor="studio-rule-seed">
              <Input
                id="studio-rule-seed"
                mono
                compact
                value={rules.custom_seed}
                onChange={(e) => onChangeRules({ custom_seed: e.target.value })}
                placeholder="留空随机，例如 RHODES-2026"
              />
            </Field>
          </div>
          <div className="p-2.5 bg-[var(--bg-elevated)]/70 border border-[var(--border-default)] rounded-[2px]">
            <Field label="开局自动注入的自制地图包" hint="AUTO PACK" htmlFor="studio-rule-active-pack">
              <Select
                id="studio-rule-active-pack"
                mono
                compact
                value={rules.active_pack_id}
                onChange={(e) => onChangeRules({ active_pack_id: e.target.value })}
              >
                <option value="">(无 - 使用原版肉鸽地图)</option>
                {packs.map((p) => {
                  const isBuiltin = Boolean(p.builtin ?? p.is_builtin);
                  const id = String(p.id || "");
                  return (
                    <option key={id} value={id}>
                      {`${isBuiltin ? "[内置]" : "[自制]"} ${p.name || id} (${id})`}
                    </option>
                  );
                })}
                {!packExistsInList && rules.active_pack_id && (
                  <option value={rules.active_pack_id}>{rules.active_pack_id}</option>
                )}
              </Select>
            </Field>
          </div>
        </div>
      </Panel>

      {/* Card 2: 20-Node 4-Branch Tech Tree */}
      <Panel
        title="20 节点四分支自制科技树"
        code={`TECH TREE · ${activeTechCount}/${techTotal}`}
        accent="cyan"
        actions={
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              onClick={() => onSetAllTech(true)}
              disabled={techLoading}
            >
              <Sparkles size={11} />
              全部解锁
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onSetAllTech(false)}
              disabled={techLoading}
            >
              全部关闭
            </Button>
            <Button variant="ghost" size="xs" onClick={onRefreshTech} loading={techLoading}>
              <RefreshCw size={11} />
              刷新
            </Button>
          </div>
        }
        bodyClassName="flex flex-col gap-2.5"
      >
        <div className="flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
          <Cpu size={13} className="text-[var(--accent-cyan)] shrink-0" />
          <span>点击任意科技节点即时切换激活状态，全局作用于肉鸽开局、战利品结算与楼层视野。</span>
        </div>

        {!techNodes.length ? (
          <div className="text-center py-8 text-[12px] text-[var(--text-muted)] border border-dashed border-[var(--border-default)] rounded-[2px]">
            {techLoading ? "正在加载 20 节点科技树..." : "暂无科技树节点数据"}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {STUDIO_TECH_BRANCHES.map((branch) => {
              const list = branches.get(branch.key) || [];
              const bActive = list.filter((n) => n.enabled).length;
              return (
                <div
                  key={branch.key}
                  className="flex flex-col gap-1.5 p-2.5 bg-[var(--bg-inset)]/70 border border-[var(--border-default)] rounded-[2px]"
                >
                  <div className="flex items-center justify-between pb-1.5 mb-0.5 border-b border-[var(--border-subtle)]">
                    <div className="flex items-center gap-1.5">
                      <span className="ak-mono text-[10px] font-bold tracking-[0.14em] text-[var(--text-dim)]">
                        {branch.code}
                      </span>
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {branch.label}分支
                      </span>
                    </div>
                    <Badge tone={bActive > 0 ? branch.tone : "neutral"}>
                      {bActive} / {list.length}
                    </Badge>
                  </div>

                  {list.map((node) => (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => onToggleTech(node.id, !node.enabled)}
                      className={`group text-left w-full p-2 rounded-[2px] border transition-colors cursor-pointer ${
                        node.enabled
                          ? "bg-[var(--active-bg)] border-[var(--active-bar)] text-[var(--active-text)]"
                          : "bg-[var(--bg-panel)] border-[var(--border-default)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[12px] font-semibold truncate">{node.name}</span>
                        <span
                          className={`inline-flex items-center justify-center w-4 h-4 rounded-[1px] shrink-0 border ${
                            node.enabled
                              ? "bg-[var(--accent-yellow)] border-[var(--accent-yellow)] text-[#090a0d]"
                              : "border-[var(--border-strong)] text-transparent"
                          }`}
                        >
                          <Check size={11} strokeWidth={3} />
                        </span>
                      </div>
                      <div
                        className={`text-[11px] mt-1 leading-snug ${
                          node.enabled
                            ? "text-[var(--active-text)]/80"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {node.desc || node.id}
                      </div>
                    </button>
                  ))}
                </div>
              );
            })}
          </div>
        )}
      </Panel>
    </div>
  );
};
