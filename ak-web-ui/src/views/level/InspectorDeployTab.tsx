/* ArknightsCS Web GM — S5 Right Inspector Tab 3: Official Engine Carrier Bindings & arksim-v2 Bridge */

import React, { useState } from "react";
import {
  Copy,
  Download,
  ExternalLink,
  FolderOutput,
  Link2,
  Radio,
  Save,
  Search,
  Unlink,
  Upload,
} from "lucide-react";
import { Badge, Button, Field, Input, ToggleSwitch } from "../../components";
import { api, qp } from "../../api/client";
import type {
  AkLevel,
  LevelBinding,
  SimulatorBridgeConfig,
  StageCatalogItem,
} from "./types";

export interface InspectorDeployTabProps {
  level: AkLevel;
  isPersistedClean: boolean;
  persistedGuardReason?: string;
  bindings: LevelBinding[];
  simConfig: SimulatorBridgeConfig;
  simStatus: { online: boolean | null; latencyMs: number | null; label: string };
  simResult: { text: string; isErr: boolean } | null;
  onBindCarrier: (stageId: string) => Promise<void>;
  onUnbindCarrier: (stageId: string) => Promise<void>;
  onSimConfigChange: (patch: Partial<SimulatorBridgeConfig>) => void;
  onSaveSimConfig: () => Promise<void>;
  onProbeSim: () => Promise<void>;
  onExportArksimJson: () => Promise<void>;
  onCopyArksimJson: () => Promise<void>;
  onImportArksimTrigger: () => void;
  onWriteToSimDir: () => Promise<void>;
  onOpenExternalSim: () => void;
}

export const InspectorDeployTab: React.FC<InspectorDeployTabProps> = ({
  level,
  isPersistedClean,
  persistedGuardReason,
  bindings,
  simConfig,
  simStatus,
  simResult,
  onBindCarrier,
  onUnbindCarrier,
  onSimConfigChange,
  onSaveSimConfig,
  onProbeSim,
  onExportArksimJson,
  onCopyArksimJson,
  onImportArksimTrigger,
  onWriteToSimDir,
  onOpenExternalSim,
}) => {
  const [stageQuery, setStageQuery] = useState("");
  const [stageResults, setStageResults] = useState<StageCatalogItem[] | null>(null);
  const [stageSearching, setStageSearching] = useState(false);
  const [bindStageId, setBindStageId] = useState("");
  const [bindingBusy, setBindingBusy] = useState(false);
  const [simBusy, setSimBusy] = useState(false);

  const searchStages = async () => {
    setStageSearching(true);
    try {
      const data = await api<any>(`/api/admin/studio/stages${qp({ q: stageQuery.trim() })}`);
      const list: StageCatalogItem[] = Array.isArray(data)
        ? data
        : data.stages || data.items || [];
      setStageResults(list.slice(0, 40));
    } catch {
      setStageResults([]);
    } finally {
      setStageSearching(false);
    }
  };

  const handleBind = async () => {
    if (!bindStageId.trim()) return;
    setBindingBusy(true);
    try {
      await onBindCarrier(bindStageId.trim());
    } finally {
      setBindingBusy(false);
    }
  };

  const withSimBusy = async (fn: () => Promise<void>) => {
    setSimBusy(true);
    try {
      await fn();
    } finally {
      setSimBusy(false);
    }
  };

  const statusTone =
    simStatus.online === true ? "emerald" : simStatus.online === false ? "crimson" : "neutral";

  return (
    <div className="flex flex-col gap-3 p-3">
      {/* Section A: Arknights.exe Official Carrier Stage Binding */}
      <div className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Link2 size={12} className="text-[var(--accent-cyan)]" />
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
              实机载体关挂载
            </span>
          </div>
          <Badge tone="cyan" className="!text-[9.5px]">
            <span id="studio-level-bindings-tag">{bindings.length} 已挂载</span>
          </Badge>
        </div>

        <p className="text-[11px] text-[var(--text-muted)] leading-snug m-0">
          将当前关卡 <span className="ak-mono text-[var(--text-primary)]">{level.id || "--"}</span> 劫持挂载到
          Arknights.exe 官服载体关（LevelUtils::LoadLevel）。
        </p>

        {/* Official Stage Search */}
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void searchStages();
          }}
        >
          <Input
            id="studio-level-stage-query"
            compact
            value={stageQuery}
            placeholder="检索官服载体关（如 1-7 / main_00-01）"
            onChange={(e) => setStageQuery(e.target.value)}
            className="flex-1 min-w-0"
          />
          <Button type="submit" size="xs" variant="secondary" loading={stageSearching} className="h-[28px]">
            <Search size={11} />
          </Button>
        </form>

        {stageResults !== null && (
          <div
            id="studio-level-stage-results"
            className="flex flex-col gap-1 max-h-[108px] overflow-y-auto ak-scroll"
          >
            {stageResults.length === 0 ? (
              <div className="text-[11px] text-[var(--text-dim)] text-center py-1.5">
                未找到匹配载体关
              </div>
            ) : (
              stageResults.map((st, idx) => {
                const sid = String(st.stage_id || st.id || st.level_id || "");
                const code = st.code || "";
                const name = st.name || sid;
                return (
                  <button
                    key={`${sid}-${idx}`}
                    type="button"
                    onClick={() => setBindStageId(sid)}
                    className="w-full px-2 py-1 bg-[var(--bg-panel)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-between gap-2 text-left text-[11px] cursor-pointer"
                  >
                    <span className="text-[var(--text-primary)] truncate">
                      <strong>{code ? `${code} ` : ""}</strong>
                      {name}
                    </span>
                    <span className="ak-mono text-[10px] text-[var(--text-muted)] shrink-0">
                      {sid}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}

        {/* Bind Action */}
        {!isPersistedClean && (
          <div className="px-2 py-1.5 bg-[var(--accent-amber-soft)] border border-[var(--accent-amber-border)] rounded-[2px] text-[10.5px] text-[var(--accent-amber)] leading-snug">
            {persistedGuardReason || "请先保存当前关卡草稿，再执行实机挂载或导出目录写入"}
          </div>
        )}
        <div className="flex items-center gap-1.5">
          <Input
            id="studio-level-bind-stage"
            mono
            compact
            value={bindStageId}
            placeholder="输入载体 stage_id（如 main_00-01）"
            onChange={(e) => setBindStageId(e.target.value)}
            className="flex-1 min-w-0"
          />
          <Button
            size="xs"
            variant="primary"
            loading={bindingBusy}
            disabled={!bindStageId.trim() || !isPersistedClean}
            title={!isPersistedClean ? persistedGuardReason : undefined}
            onClick={() => void handleBind()}
            className="h-[28px] shrink-0"
          >
            挂载
          </Button>
        </div>

        {/* Bound Carriers List */}
        <div className="flex flex-col gap-1 pt-1 border-t border-[var(--border-subtle)]">
          {bindings.length === 0 ? (
            <div className="text-[11px] text-[var(--text-dim)] text-center py-1">
              暂无已挂载载体关
            </div>
          ) : (
            bindings.map((b, idx) => {
              const sid = String(b.stage_id || b.stageId || "");
              const lkey = String(b.level_key || b.levelKey || b.level_id || "");
              const cname = String(b.custom_level_name || b.name || lkey || "--");
              return (
                <div
                  key={`${sid}-${idx}`}
                  className="px-2 py-1.5 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1">
                    <div className="ak-mono text-[11px] font-semibold text-[var(--text-primary)] truncate">
                      {sid}
                    </div>
                    <div className="text-[10px] text-[var(--text-muted)] truncate">
                      {cname} {lkey ? `(${lkey})` : ""}
                    </div>
                  </div>
                  <Button
                    size="xs"
                    variant="danger"
                    onClick={() => void onUnbindCarrier(sid)}
                    title={`解绑 ${sid}`}
                  >
                    <Unlink size={10} />
                    <span>解绑</span>
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Section B: Clean-Room arksim-v2 Browser Simulator Bridge */}
      <div className="p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Radio size={12} className="text-[var(--accent-yellow)] endfield:text-[#7c6500]" />
            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
              arksim-v2 模拟器联动
            </span>
          </div>
          <Badge tone={statusTone}>
            <span id="studio-sim-status-pill">{simStatus.label}</span>
          </Badge>
        </div>

        {/* Bridge Config Form */}
        <div className="flex flex-col gap-2">
          <div className="flex items-end gap-2">
            <Field label="模拟器主机 (host:port)" htmlFor="studio-sim-host" className="flex-1">
              <Input
                id="studio-sim-host"
                mono
                compact
                value={simConfig.simulator_host}
                placeholder="127.0.0.1:5173"
                onChange={(e) => onSimConfigChange({ simulator_host: e.target.value })}
              />
            </Field>
            <div className="flex flex-col items-center gap-1 shrink-0 pb-0.5">
              <span className="ak-mono text-[10px] text-[var(--text-muted)]">HTTPS</span>
              <ToggleSwitch
                id="studio-sim-https"
                checked={simConfig.use_https}
                onChange={(v) => onSimConfigChange({ use_https: v })}
                accent="cyan"
                ariaLabel="启用 HTTPS 连接外部模拟器"
              />
            </div>
          </div>

          <Field label="本地导出目录 (可选)" htmlFor="studio-sim-export-dir">
            <Input
              id="studio-sim-export-dir"
              mono
              compact
              value={simConfig.export_dir}
              placeholder="留空则使用服务器默认目录"
              onChange={(e) => onSimConfigChange({ export_dir: e.target.value })}
            />
          </Field>

          <Field label="联动备注" htmlFor="studio-sim-notes">
            <Input
              id="studio-sim-notes"
              compact
              value={simConfig.notes}
              placeholder="本地开发模拟器说明..."
              onChange={(e) => onSimConfigChange({ notes: e.target.value })}
            />
          </Field>
        </div>

        {/* Config / Probe / Open Controls */}
        <div className="grid grid-cols-3 gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            disabled={simBusy}
            onClick={() => void withSimBusy(onSaveSimConfig)}
          >
            <Save size={11} />
            <span>保存配置</span>
          </Button>
          <Button
            size="xs"
            variant="cyan"
            disabled={simBusy}
            onClick={() => void withSimBusy(onProbeSim)}
          >
            <Radio size={11} />
            <span>TCP 探测</span>
          </Button>
          <Button
            size="xs"
            variant="primary"
            onClick={onOpenExternalSim}
            title="安全新窗口打开外部模拟器 (noopener,noreferrer)"
          >
            <ExternalLink size={11} />
            <span>打开模拟器</span>
          </Button>
        </div>

        {/* arksim-v2 JSON Exchange Controls */}
        <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
          <Button size="xs" variant="secondary" onClick={() => void onExportArksimJson()}>
            <Download size={11} />
            <span>导出 v2 JSON</span>
          </Button>
          <Button size="xs" variant="secondary" onClick={() => void onCopyArksimJson()}>
            <Copy size={11} />
            <span>复制 v2 JSON</span>
          </Button>
          <Button size="xs" variant="secondary" onClick={onImportArksimTrigger}>
            <Upload size={11} />
            <span>导入 v2 草稿</span>
          </Button>
          <Button
            size="xs"
            variant="secondary"
            disabled={simBusy || !isPersistedClean}
            title={!isPersistedClean ? persistedGuardReason : undefined}
            onClick={() => void withSimBusy(onWriteToSimDir)}
          >
            <FolderOutput size={11} />
            <span>写入导出目录</span>
          </Button>
        </div>

        {/* Telemetry Output Box */}
        {simResult && (
          <div
            id="studio-sim-result-box"
            className={`px-2.5 py-1.5 bg-[var(--bg-inset)] border border-[var(--border-subtle)] border-l-2 rounded-[2px] ak-mono text-[10.5px] break-all ${
              simResult.isErr
                ? "border-l-[var(--accent-crimson)] text-[var(--accent-crimson)]"
                : "border-l-[var(--accent-cyan)] text-[var(--text-secondary)]"
            }`}
          >
            {simResult.text}
          </div>
        )}
      </div>
    </div>
  );
};
