/* ArknightsCS Web GM — S5 Collapsible Metadata & Level Options Drawer */

import React from "react";
import { X } from "lucide-react";
import { Badge, Field, Input, Select, ToggleSwitch } from "../../components";
import { safeNum } from "../../api/client";
import type { AkLevel } from "./types";

export interface MetadataDrawerProps {
  level: AkLevel;
  originalId: string;
  onUpdate: (updater: (prev: AkLevel) => AkLevel) => void;
  onClose: () => void;
}

const DIFFICULTIES = ["NORMAL", "HARD", "EX", "BOSS", "TUTORIAL"];

export const MetadataDrawer: React.FC<MetadataDrawerProps> = ({
  level,
  originalId,
  onUpdate,
  onClose,
}) => {
  const opts = level.options;
  const costIncreaseTime = safeNum(opts.costIncreaseTime, 1.0);
  const moveMultiplier = safeNum(opts.moveMultiplier, 0.5);
  const maxPlayTime = safeNum(opts.maxPlayTime, -1);
  const steeringEnabled = opts.steeringEnabled !== undefined ? Boolean(opts.steeringEnabled) : true;

  const setOpt = (key: string, val: unknown) => {
    onUpdate((prev) => ({
      ...prev,
      options: {
        ...prev.options,
        [key]: val,
      },
    }));
  };

  return (
    <div
      data-testid="s5-metadata-drawer"
      className="ak-panel border-t-2 border-t-[var(--accent-yellow)] px-3.5 py-2.5 shrink-0 flex flex-col gap-2.5 bg-[var(--bg-panel)]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--accent-yellow)] endfield:text-[#7c6500] font-semibold">
            LEVEL METADATA &amp; OPTIONS
          </span>
          <Badge tone={level.builtin ? "amber" : "cyan"}>
            {level.builtin ? "内置模板（修改 ID 可另存）" : originalId ? `已持久化: ${originalId}` : "新建草稿"}
          </Badge>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="收起元数据抽屉"
          className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[2px] cursor-pointer"
        >
          <X size={13} />
        </button>
      </div>

      {/* Row 1: Identity & Tags */}
      <div className="grid grid-cols-12 gap-2.5">
        <Field label="关卡 ID (slug)" htmlFor="studio-level-id" className="col-span-3">
          <Input
            id="studio-level-id"
            mono
            compact
            value={level.id}
            placeholder="my_stage_01"
            onChange={(e) =>
              onUpdate((prev) => ({ ...prev, id: e.target.value }))
            }
          />
        </Field>
        <Field label="关卡名称" htmlFor="studio-level-name" className="col-span-3">
          <Input
            id="studio-level-name"
            compact
            value={level.name}
            placeholder="未命名关卡"
            onChange={(e) =>
              onUpdate((prev) => ({ ...prev, name: e.target.value }))
            }
          />
        </Field>
        <Field label="难度标签" htmlFor="studio-level-difficulty" className="col-span-2">
          <Select
            id="studio-level-difficulty"
            mono
            compact
            value={level.difficulty || "NORMAL"}
            onChange={(e) =>
              onUpdate((prev) => ({ ...prev, difficulty: e.target.value }))
            }
          >
            {DIFFICULTIES.map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="简介说明" htmlFor="studio-level-desc" className="col-span-4">
          <Input
            id="studio-level-desc"
            compact
            value={level.description}
            placeholder="简述地形机制、高台位与出怪波次..."
            onChange={(e) =>
              onUpdate((prev) => ({ ...prev, description: e.target.value }))
            }
          />
        </Field>
      </div>

      {/* Row 2: Tactical Battle Options (Preserving all official options!) */}
      <div className="grid grid-cols-12 gap-2.5 items-end pt-1 border-t border-[var(--border-subtle)]">
        <Field label="初始费用" htmlFor="studio-level-init-cost" className="col-span-2">
          <Input
            id="studio-level-init-cost"
            type="number"
            min={0}
            max={999}
            mono
            compact
            value={opts.initialCost}
            onChange={(e) => setOpt("initialCost", Math.max(0, Math.round(safeNum(e.target.value, 12))))}
          />
        </Field>
        <Field label="费用上限" htmlFor="studio-level-max-cost" className="col-span-2">
          <Input
            id="studio-level-max-cost"
            type="number"
            min={1}
            max={999}
            mono
            compact
            value={opts.maxCost}
            onChange={(e) => setOpt("maxCost", Math.max(1, Math.round(safeNum(e.target.value, 99))))}
          />
        </Field>
        <Field label="目标生命" htmlFor="studio-level-max-life" className="col-span-1">
          <Input
            id="studio-level-max-life"
            type="number"
            min={1}
            max={999}
            mono
            compact
            value={opts.maxLifePoint}
            onChange={(e) => setOpt("maxLifePoint", Math.max(1, Math.round(safeNum(e.target.value, 3))))}
          />
        </Field>
        <Field label="部署上限" htmlFor="studio-level-char-limit" className="col-span-1">
          <Input
            id="studio-level-char-limit"
            type="number"
            min={1}
            max={99}
            mono
            compact
            value={opts.characterLimit}
            onChange={(e) => setOpt("characterLimit", Math.max(1, Math.round(safeNum(e.target.value, 8))))}
          />
        </Field>
        <Field label="回费间隔(s)" hint="costInc" htmlFor="studio-level-cost-inc" className="col-span-2">
          <Input
            id="studio-level-cost-inc"
            type="number"
            min={0.1}
            step={0.1}
            mono
            compact
            value={costIncreaseTime}
            onChange={(e) => setOpt("costIncreaseTime", Math.max(0.1, safeNum(e.target.value, 1.0)))}
          />
        </Field>
        <Field label="移速系数" hint="moveMul" htmlFor="studio-level-move-mul" className="col-span-1">
          <Input
            id="studio-level-move-mul"
            type="number"
            min={0.05}
            step={0.05}
            mono
            compact
            value={moveMultiplier}
            onChange={(e) => setOpt("moveMultiplier", Math.max(0.05, safeNum(e.target.value, 0.5)))}
          />
        </Field>
        <Field label="限时(-1无)" htmlFor="studio-level-max-play-time" className="col-span-1">
          <Input
            id="studio-level-max-play-time"
            type="number"
            min={-1}
            step={10}
            mono
            compact
            value={maxPlayTime}
            onChange={(e) => setOpt("maxPlayTime", Math.max(-1, safeNum(e.target.value, -1)))}
          />
        </Field>
        <div className="col-span-2 flex items-center justify-between gap-2 h-[28px] px-2 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
          <span className="text-[11px] text-[var(--text-secondary)] truncate" title="steeringEnabled">
            平滑转向
          </span>
          <ToggleSwitch
            checked={steeringEnabled}
            onChange={(v) => setOpt("steeringEnabled", v)}
            accent="cyan"
            ariaLabel="切换平滑转向 steeringEnabled"
          />
        </div>
      </div>
    </div>
  );
};
