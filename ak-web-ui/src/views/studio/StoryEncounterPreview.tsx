import React, { useMemo } from "react";
import { ArrowRight, CheckCircle2, Lock, RefreshCw, RotateCcw, Terminal } from "lucide-react";
import { Badge, Button } from "../../components";
import { safeNum } from "../../api/client";
import {
  formatEffectSummary,
  interpolateSegments,
  type StoryChoiceDraft,
  type StoryPackDraft,
  type StorySceneDraft,
} from "./storyTypes";

export interface StoryEncounterPreviewProps {
  story: StoryPackDraft;
  scene: StorySceneDraft | null;
  context: Record<string, string | number>;
  contextSource: "default" | "server";
  previewLoading: boolean;
  simFlags: Record<string, boolean>;
  simContextDelta: { gold: number; hope: number; hp: number; shield: number };
  onSyncServerPreview: () => void;
  onResetSim: () => void;
  onSimulateChoice: (choice: StoryChoiceDraft) => void;
  onJumpScene: (sceneId: string) => void;
}

export const StoryEncounterPreview: React.FC<StoryEncounterPreviewProps> = ({
  story,
  scene,
  context,
  contextSource,
  previewLoading,
  simFlags,
  simContextDelta,
  onSyncServerPreview,
  onResetSim,
  onSimulateChoice,
  onJumpScene,
}) => {
  const effectiveCtx: Record<string, string | number> = useMemo(
    () => ({
      ...context,
      gold: safeNum(context.gold, 12) + simContextDelta.gold,
      hope: safeNum(context.hope, 4) + simContextDelta.hope,
      hp: Math.max(0, safeNum(context.hp, 10) + simContextDelta.hp),
      shield: Math.max(0, safeNum(context.shield, 0) + simContextDelta.shield),
      theme: story.theme || String(context.theme || "rogue_5"),
    }),
    [context, simContextDelta, story.theme],
  );

  const hasSimChanges =
    simContextDelta.gold !== 0 ||
    simContextDelta.hope !== 0 ||
    simContextDelta.hp !== 0 ||
    simContextDelta.shield !== 0 ||
    Object.keys(simFlags).length > 0;

  const evalChoiceLock = (ch: StoryChoiceDraft): string[] => {
    const reasons: string[] = [];
    if (ch.cond.min_gold > 0 && Number(effectiveCtx.gold) < ch.cond.min_gold) {
      reasons.push(`需源石锭 ≥ ${ch.cond.min_gold}`);
    }
    if (ch.cond.min_hope > 0 && Number(effectiveCtx.hope) < ch.cond.min_hope) {
      reasons.push(`需希望 ≥ ${ch.cond.min_hope}`);
    }
    if (ch.cond.min_hp > 0 && Number(effectiveCtx.hp) < ch.cond.min_hp) {
      reasons.push(`需生命 ≥ ${ch.cond.min_hp}`);
    }
    if (ch.cond.require_flag.trim() && !simFlags[ch.cond.require_flag.trim()]) {
      reasons.push(`需旗标 ${ch.cond.require_flag.trim()}`);
    }
    return reasons;
  };

  const renderInterpolated = (text: string) => {
    const segs = interpolateSegments(text, effectiveCtx);
    return segs.map((seg, i) =>
      seg.token ? (
        <span
          key={i}
          title={`来自变量 {{${seg.token}}}`}
          className="ak-mono font-semibold px-1 py-0.2 mx-0.5 rounded-[1px] bg-[var(--accent-cyan-soft)] text-[var(--accent-cyan)] border-b border-[var(--accent-cyan-border)]"
        >
          {seg.text}
        </span>
      ) : (
        <React.Fragment key={i}>{seg.text}</React.Fragment>
      ),
    );
  };

  const activeFlags = Object.entries(simFlags).filter(([, v]) => v);

  return (
    <div className="ak-panel ak-reticle flex flex-col h-full overflow-hidden border-t-2 border-t-[var(--accent-yellow)]">
      {/* Terminal Top Header */}
      <div className="px-3.5 py-2.5 border-b border-[var(--border-default)] bg-[var(--bg-elevated)] flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Terminal size={14} className="text-[var(--accent-yellow)] endfield:text-[var(--text-primary)] shrink-0" />
          <div className="min-w-0">
            <div className="ak-mono text-[10px] tracking-[0.16em] uppercase text-[var(--text-muted)] leading-none">
              PRTS // ENCOUNTER TERMINAL
            </div>
            <div className="text-[12.5px] font-semibold text-[var(--text-primary)] mt-0.5 truncate">
              实机事件终端预览
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {hasSimChanges && (
            <Button variant="ghost" size="xs" onClick={onResetSim} title="重置交互模拟状态">
              <RotateCcw size={11} />
            </Button>
          )}
          <Button
            variant="secondary"
            size="xs"
            loading={previewLoading}
            onClick={onSyncServerPreview}
            title="调用服务端 /preview 接口拉取当前存档的实时变量"
          >
            <RefreshCw size={11} />
            实机变量
          </Button>
        </div>
      </div>

      {/* Live Context Telemetry Strip */}
      <div className="px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-inset)] shrink-0">
        <div className="flex items-center justify-between gap-2 mb-1.5">
          <span className="ak-mono text-[9.5px] uppercase tracking-[0.14em] text-[var(--text-dim)]">
            LIVE CONTEXT · {contextSource === "server" ? "已同步存档" : "实时本地预览"}
          </span>
          <span className="ak-mono text-[10px] text-[var(--accent-cyan)]">
            {String(effectiveCtx.theme)}
          </span>
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 px-2 py-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="text-[10px] text-[var(--text-dim)] shrink-0">队长</span>
              <span className="ak-mono text-[11.5px] font-semibold text-[var(--text-primary)] truncate">
                {String(effectiveCtx.captain)}
              </span>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[10px] text-[var(--text-dim)]">区域</span>
              <span className="ak-mono text-[11.5px] font-semibold text-[var(--accent-cyan)]">
                Z{String(effectiveCtx.zone)}
              </span>
            </div>
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            <div className="px-2 py-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
              <div className="text-[9.5px] text-[var(--text-dim)]">源石锭</div>
              <div className="ak-mono text-[11.5px] font-semibold text-[var(--accent-amber)]">
                {String(effectiveCtx.gold)}
              </div>
            </div>
            <div className="px-2 py-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
              <div className="text-[9.5px] text-[var(--text-dim)]">希望</div>
              <div className="ak-mono text-[11.5px] font-semibold text-[var(--accent-cyan)]">
                {String(effectiveCtx.hope)}
              </div>
            </div>
            <div className="px-2 py-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
              <div className="text-[9.5px] text-[var(--text-dim)]">生命</div>
              <div className="ak-mono text-[11.5px] font-semibold text-[var(--accent-emerald)]">
                {String(effectiveCtx.hp)}
              </div>
            </div>
            <div className="px-2 py-1 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px]">
              <div className="text-[9.5px] text-[var(--text-dim)]">护盾</div>
              <div className="ak-mono text-[11.5px] font-semibold text-[var(--text-primary)]">
                +{String(effectiveCtx.shield)}
              </div>
            </div>
          </div>
        </div>
        {activeFlags.length > 0 && (
          <div className="flex items-center gap-1 flex-wrap mt-1.5">
            <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">FLAGS:</span>
            {activeFlags.map(([k]) => (
              <Badge key={k} tone="yellow">
                {k}
              </Badge>
            ))}
          </div>
        )}
      </div>

      {/* Encounter Stage Display */}
      <div className="flex-1 min-h-0 overflow-y-auto ak-scroll p-3.5 flex flex-col gap-3 bg-[var(--bg-canvas)]/45">
        {!scene ? (
          <div className="text-center py-10 text-[12px] text-[var(--text-muted)]">
            请在左侧选择或创建一个剧情场景
          </div>
        ) : (
          <>
            {/* Arknights IS Encounter Frame */}
            <div className="relative bg-[var(--bg-panel)] border border-[var(--border-strong)] rounded-[2px] overflow-hidden">
              {/* Top Hazard Strip + Encounter Classification */}
              <div className="ak-hazard-bar opacity-85" />
              <div className="px-3.5 pt-3 pb-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65">
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="ak-mono text-[9.5px] font-semibold tracking-[0.18em] uppercase text-[var(--accent-yellow)] endfield:text-[#7c6500]">
                    ENCOUNTER // 不期而遇
                  </span>
                  <span className="ak-mono text-[10px] text-[var(--text-dim)]">
                    {scene.scene_id}
                  </span>
                </div>
                <h3 className="text-[16px] font-bold tracking-tight text-[var(--text-primary)] m-0 leading-snug">
                  {scene.title ? renderInterpolated(scene.title) : scene.scene_id}
                </h3>
              </div>

              {/* Narrative Text Box */}
              <div className="px-3.5 py-3.5 text-[13px] leading-[1.75] text-[var(--text-secondary)] whitespace-pre-wrap">
                {scene.body ? (
                  renderInterpolated(scene.body)
                ) : (
                  <span className="text-[var(--text-dim)] italic">（正文为空，在中间栏输入剧情脚本以实时预览）</span>
                )}
              </div>

              {/* Scene Footer Metadata */}
              <div className="px-3.5 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-inset)]/60 flex items-center justify-between gap-2">
                <span className="ak-mono text-[9.5px] text-[var(--text-dim)] truncate">
                  CARRIER: {scene.carrier_scene_id || story.carrier_scene_id || "AUTO"}
                </span>
                <span className="ak-mono text-[9.5px] text-[var(--text-dim)]">
                  {scene.choices.length} CHOICES
                </span>
              </div>
            </div>

            {/* Interactive Choice Buttons */}
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="ak-mono text-[10px] tracking-[0.14em] uppercase text-[var(--text-muted)]">
                  选择行动 // SELECT DECISION
                </span>
                <span className="text-[10.5px] text-[var(--text-dim)]">点击可模拟跳转</span>
              </div>

              {scene.choices.length === 0 ? (
                <div className="p-3 text-center text-[11.5px] text-[var(--text-dim)] border border-dashed border-[var(--border-default)] rounded-[2px]">
                  当前场景暂无分支选项
                </div>
              ) : (
                scene.choices.map((ch, idx) => {
                  const lockReasons = evalChoiceLock(ch);
                  const locked = lockReasons.length > 0;
                  const targetExists = Boolean(
                    ch.next_scene_id && story.scenes.some((s) => s.scene_id === ch.next_scene_id),
                  );
                  return (
                    <button
                      key={`${ch.choice_id}-${idx}`}
                      type="button"
                      onClick={() => onSimulateChoice(ch)}
                      className={`group relative w-full text-left p-2.5 pl-3.5 rounded-[2px] border transition-all cursor-pointer ${
                        locked
                          ? "bg-[var(--bg-inset)]/70 border-[var(--border-default)] opacity-75 hover:opacity-100"
                          : "bg-[var(--bg-panel)] border-[var(--border-default)] hover:border-[var(--accent-yellow)] endfield:hover:border-[#0e1116] hover:bg-[var(--bg-elevated)]"
                      }`}
                    >
                      <div
                        className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                          locked
                            ? "bg-[var(--border-strong)]"
                            : "bg-[var(--accent-yellow)] endfield:bg-[#0e1116]"
                        }`}
                      />

                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {locked ? (
                            <Lock size={12} className="text-[var(--accent-crimson)] shrink-0" />
                          ) : (
                            <CheckCircle2 size={12} className="text-[var(--accent-emerald)] shrink-0" />
                          )}
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)] leading-snug">
                            {ch.label ? renderInterpolated(ch.label) : ch.choice_id}
                          </span>
                        </div>
                        {ch.next_scene_id ? (
                          <span className="ak-mono text-[10px] inline-flex items-center gap-0.5 text-[var(--accent-cyan)] shrink-0">
                            <ArrowRight size={10} />
                            {ch.next_scene_id}
                          </span>
                        ) : (
                          <span className="ak-mono text-[9.5px] text-[var(--text-dim)] shrink-0">END</span>
                        )}
                      </div>

                      {ch.desc && (
                        <div className="text-[11.5px] text-[var(--text-muted)] mt-1 leading-snug">
                          {renderInterpolated(ch.desc)}
                        </div>
                      )}

                      {ch.hint && (
                        <div className="text-[11px] text-[var(--accent-amber)] mt-1">
                          {renderInterpolated(ch.hint)}
                        </div>
                      )}

                      {/* Condition & Effect Pills */}
                      <div className="flex items-center gap-1 flex-wrap mt-2">
                        {lockReasons.map((r, ri) => (
                          <Badge key={`lk-${ri}`} tone="crimson">
                            {r}
                          </Badge>
                        ))}
                        {ch.effects.map((ef, ei) => {
                          const sum = formatEffectSummary(ef);
                          return (
                            <Badge key={`ef-${ei}`} tone={sum.tone}>
                              {sum.label}
                            </Badge>
                          );
                        })}
                        {ch.next_scene_id && !targetExists && (
                          <Badge tone="crimson">缺失目标场景</Badge>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Scene Flow Quick Strip */}
            {story.scenes.length > 1 && (
              <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center gap-1.5 flex-wrap">
                <span className="ak-mono text-[9.5px] uppercase text-[var(--text-dim)] mr-1">FLOW:</span>
                {story.scenes.map((sc, i) => {
                  const active = sc.scene_id === scene.scene_id;
                  return (
                    <button
                      key={`${sc.scene_id}-${i}`}
                      type="button"
                      onClick={() => onJumpScene(sc.scene_id)}
                      className={`ak-mono text-[10px] px-1.5 py-0.5 rounded-[2px] border cursor-pointer transition-colors ${
                        active
                          ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--active-bar)] font-semibold"
                          : "bg-[var(--bg-panel)] text-[var(--text-muted)] border-[var(--border-default)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {String(i + 1).padStart(2, "0")} {sc.scene_id}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
