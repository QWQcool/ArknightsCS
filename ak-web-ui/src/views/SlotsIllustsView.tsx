import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircle2,
  Crosshair,
  FlipHorizontal2,
  FolderPlus,
  ImagePlus,
  Layers,
  Link2,
  Move,
  RefreshCw,
  RotateCcw,
  Save,
  Sparkles,
  Trash2,
  Unlink,
  Upload,
} from "lucide-react";
import { api, fmtBytes, fmtTime, qp, readFileAsDataUrl, safeNum } from "../api/client";
import {
  getPortraitTransforms,
  savePortraitTransform,
  type PortraitTransform,
} from "../api/extApi";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  RangeSlider,
  Select,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";

interface SlotItem {
  slot_id?: string;
  id?: string;
  name?: string;
  kind?: string;
  note?: string;
  preset?: string;
  char_count?: number;
  created_at?: number;
  updated_at?: number;
}

function getSlotPresetBadge(slot: SlotItem): { label: string; tone: "amber" | "cyan" } | null {
  const raw = String(slot.kind || slot.preset || "").trim().toLowerCase();
  if (!raw || raw === "snapshot") return null;
  if (raw === "preset_all_max" || raw === "all_max") {
    return { label: "预设 · 全图鉴满练", tone: "amber" };
  }
  if (raw === "preset_starter_rlv2" || raw === "starter_rlv2") {
    return { label: "预设 · 肉鸽开荒", tone: "cyan" };
  }
  if (raw.startsWith("preset_")) {
    return { label: `预设 · ${raw.slice("preset_".length)}`, tone: "amber" };
  }
  return { label: raw, tone: "amber" };
}

interface IllustFileItem {
  filename?: string;
  name?: string;
  width?: number;
  height?: number;
  size?: number;
  size_bytes?: number;
  protected?: boolean;
}

interface SuggestedTarget {
  target_id?: string;
  id?: string;
  label?: string;
  name?: string;
}

interface IllustStateResp {
  config?: {
    enabled?: boolean;
    missing_use_placeholder_png?: boolean;
    overrides?: Record<string, string>;
  };
  enabled?: boolean;
  missing_use_placeholder_png?: boolean;
  files?: Array<string | IllustFileItem>;
  images?: Array<string | IllustFileItem>;
  suggested_targets?: Array<string | SuggestedTarget>;
  overrides?:
    | Record<string, string>
    | Array<{ target_id?: string; id?: string; filename?: string; file?: string }>;
}

const clampOffset = (v: number) =>
  Math.round(Math.max(-500, Math.min(500, v)) * 10000) / 10000;
const clampOffsetInt = (v: number) => Math.max(-500, Math.min(500, Math.round(v)));
const clampScale = (v: number) =>
  Math.round(Math.max(0.25, Math.min(3.0, v)) * 10000) / 10000;

export default function SlotsIllustsView() {
  const {
    playerId,
    refreshTick,
    getPlayerEpoch,
    isStaleEpoch,
    triggerRefreshAll,
    toast,
  } = useApp();

  // --- Slots State ---
  const [slots, setSlots] = useState<SlotItem[]>([]);
  const [slotName, setSlotName] = useState<string>("");
  const [slotNote, setSlotNote] = useState<string>("");

  // --- Illusts State ---
  const [illustEnabled, setIllustEnabled] = useState<boolean>(true);
  const [usePlaceholder, setUsePlaceholder] = useState<boolean>(false);
  const [illustFiles, setIllustFiles] = useState<IllustFileItem[]>([]);
  const [suggestedTargets, setSuggestedTargets] = useState<Array<{ id: string; label: string }>>(
    [],
  );
  const [overrides, setOverrides] = useState<Array<[string, string]>>([]);
  const [imgVersion, setImgVersion] = useState<number>(1);

  // --- Ext 4a: Portrait Calibration State ---
  const [transforms, setTransforms] = useState<Record<string, PortraitTransform>>({});
  const [calibFilename, setCalibFilename] = useState<string>("");
  const [calibKey, setCalibKey] = useState<string>("");
  const [calibOffsetX, setCalibOffsetX] = useState<number>(0);
  const [calibOffsetY, setCalibOffsetY] = useState<number>(0);
  const [calibScale, setCalibScale] = useState<number>(1);
  const [calibFlipX, setCalibFlipX] = useState<boolean>(false);
  const [isDraggingStage, setIsDraggingStage] = useState<boolean>(false);
  const dragOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origOffsetX: number;
    origOffsetY: number;
  } | null>(null);
  const calibStageRef = useRef<HTMLDivElement | null>(null);
  const calibSectionRef = useRef<HTMLDivElement | null>(null);

  // Upload form
  const [uploadFilename, setUploadFilename] = useState<string>("");
  const [uploadBase64, setUploadBase64] = useState<string>("");
  const [uploadPreviewUrl, setUploadPreviewUrl] = useState<string>("");
  const [uploadMeta, setUploadMeta] = useState<string>("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Bind override form
  const [bindTargetSelect, setBindTargetSelect] = useState<string>("");
  const [bindTargetCustom, setBindTargetCustom] = useState<string>("");
  const [bindFileSelect, setBindFileSelect] = useState<string>("");

  const [busy, setBusy] = useState<string>("");

  const applyTransformToSliders = useCallback(
    (key: string, fn: string, map: Record<string, PortraitTransform>) => {
      const t = map[key] || map[fn];
      setCalibOffsetX(clampOffset(safeNum(t?.offset_x, 0)));
      setCalibOffsetY(clampOffset(safeNum(t?.offset_y, 0)));
      setCalibScale(clampScale(safeNum(t?.scale, 1)));
      setCalibFlipX(Boolean(t?.flip_x));
    },
    [],
  );

  const loadSlots = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const data = await api<{ slots?: SlotItem[] }>(
        `/api/admin/slots${qp({ player_id: reqPlayer })}`,
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSlots(data.slots ?? []);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`加载存档槽位失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch, toast]);

  const loadIllusts = useCallback(async () => {
    try {
      const [data, txResp] = await Promise.all([
        api<IllustStateResp>("/api/admin/illusts/state"),
        getPortraitTransforms().catch(() => ({ ok: true, transforms: {} })),
      ]);
      const cfg = data.config ?? data;
      setIllustEnabled(Boolean(cfg.enabled));
      setUsePlaceholder(Boolean(cfg.missing_use_placeholder_png));

      const rawFiles = data.files ?? data.images ?? [];
      const normFiles: IllustFileItem[] = rawFiles.map((f) =>
        typeof f === "string" ? { filename: f } : f,
      );
      setIllustFiles(normFiles);

      const rawTargets = data.suggested_targets ?? [];
      setSuggestedTargets(
        rawTargets
          .map((t) => {
            if (typeof t === "string") return { id: t, label: t };
            const id = t.target_id || t.id || "";
            const nm = t.label || t.name;
            return { id, label: nm ? `${nm} (${id})` : id };
          })
          .filter((x) => Boolean(x.id)),
      );

      const rawOv = data.overrides ?? data.config?.overrides ?? {};
      const entries: Array<[string, string]> = Array.isArray(rawOv)
        ? rawOv
            .map((o): [string, string] => [o.target_id || o.id || "", o.filename || o.file || ""])
            .filter(([k]) => Boolean(k))
        : Object.entries(rawOv);
      setOverrides(entries);
      setTransforms(txResp.transforms ?? {});
      setImgVersion((v) => v + 1);

      // Auto-select an initial PNG for the Calibration Studio if none is selected
      setCalibFilename((prevFn) => {
        const names = normFiles.map((f) => f.filename || f.name || "").filter(Boolean);
        if (prevFn && names.includes(prevFn)) return prevFn;
        const preferred = names.find((n) => n !== "_placeholder.png") || names[0] || "";
        if (preferred) {
          const matchedOv = entries.find(([, fn]) => fn === preferred);
          const nextKey = matchedOv ? matchedOv[0] : preferred;
          setCalibKey(nextKey);
          applyTransformToSliders(nextKey, preferred, txResp.transforms ?? {});
        }
        return preferred;
      });
    } catch (e) {
      toast(`加载立绘工坊失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [toast, applyTransformToSliders]);

  useEffect(() => {
    setSlots([]);
    void loadSlots();
  }, [loadSlots, refreshTick]);

  useEffect(() => {
    void loadIllusts();
  }, [loadIllusts, refreshTick]);

  const handleSelectForCalibration = (
    filename: string,
    overrideKey?: string,
    scrollIntoView = false,
  ) => {
    const matchedOv = overrides.find(([, fn]) => fn === filename);
    const resolvedKey = overrideKey || matchedOv?.[0] || filename;
    setCalibFilename(filename);
    setCalibKey(resolvedKey);
    applyTransformToSliders(resolvedKey, filename, transforms);
    if (scrollIntoView) {
      calibSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  };

  const handleCalibKeySelect = (nextKey: string) => {
    setCalibKey(nextKey);
    const matchedOv = overrides.find(([tid]) => tid === nextKey);
    const nextFn = matchedOv ? matchedOv[1] : calibFilename;
    if (matchedOv && matchedOv[1]) {
      setCalibFilename(matchedOv[1]);
    }
    applyTransformToSliders(nextKey, nextFn, transforms);
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !calibFilename) return;
    e.preventDefault();
    dragOriginRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origOffsetX: calibOffsetX,
      origOffsetY: calibOffsetY,
    };
    setIsDraggingStage(true);
    try {
      calibStageRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if capture is unsupported
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const dx = e.clientX - origin.startX;
    const dy = e.clientY - origin.startY;
    setCalibOffsetX(clampOffsetInt(origin.origOffsetX + dx));
    setCalibOffsetY(clampOffsetInt(origin.origOffsetY + dy));
  };

  const finishStageDrag = () => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    dragOriginRef.current = null;
    setIsDraggingStage(false);
    try {
      calibStageRef.current?.releasePointerCapture(origin.pointerId);
    } catch {
      // Ignore
    }
  };

  const handleSaveTransform = async (reset = false) => {
    const targetKey = calibKey.trim() || calibFilename.trim();
    if (!targetKey) {
      toast("请先选择要校准的 PNG 文件或干员目标 Key", "warn");
      return;
    }
    setBusy(reset ? "calib-reset" : "calib-save");
    try {
      const res = await savePortraitTransform({
        key: targetKey,
        offset_x: reset ? 0 : calibOffsetX,
        offset_y: reset ? 0 : calibOffsetY,
        scale: reset ? 1 : calibScale,
        flip_x: reset ? false : calibFlipX,
        reset,
      });
      setTransforms(res.transforms ?? {});
      if (reset) {
        setCalibOffsetX(0);
        setCalibOffsetY(0);
        setCalibScale(1);
        setCalibFlipX(false);
        toast(`已重置 ${targetKey} 的校准参数为默认`, "ok");
      } else {
        toast(`已保存 ${targetKey} 校准参数 (X:${calibOffsetX}, Y:${calibOffsetY}, ${calibScale}x)`, "ok");
      }
    } catch (e) {
      toast(`保存校准参数失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const hasSavedTransform = useMemo(() => {
    const k = calibKey.trim() || calibFilename.trim();
    return Boolean(k && transforms[k]);
  }, [calibKey, calibFilename, transforms]);

  const handleSaveSlot = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("slot-save");
    try {
      await api("/api/admin/slots", {
        method: "POST",
        body: {
          player_id: reqPlayer,
          name: slotName.trim() || "未命名槽位",
          note: slotNote.trim(),
        },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSlotName("");
      setSlotNote("");
      toast("当前存档已保存为新槽位", "ok");
      await loadSlots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`保存槽位失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleCreatePresetSlot = async (preset: "all_max" | "starter_rlv2") => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`preset-${preset}`);
    try {
      await api("/api/admin/slots/preset", {
        method: "POST",
        body: { player_id: reqPlayer, preset },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已生成预设存档槽位: ${preset}`, "ok");
      await loadSlots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`生成预设槽位失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleActivateSlot = async (slotId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`act-${slotId}`);
    try {
      await api(`/api/admin/slots/${encodeURIComponent(slotId)}/activate`, {
        method: "POST",
        body: { player_id: reqPlayer, create_backup: true },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast("已切换存档槽位（原存档已自动备份）", "ok");
      await triggerRefreshAll();
      await loadSlots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`切换槽位失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDeleteSlot = async (slotId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`del-slot-${slotId}`);
    try {
      await api(
        `/api/admin/slots/${encodeURIComponent(slotId)}${qp({ player_id: reqPlayer })}`,
        { method: "DELETE" },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast("槽位已删除", "ok");
      await loadSlots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`删除槽位失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const updateIllustCfg = async (patch: Record<string, unknown>, okMsg: string, busyKey: string) => {
    setBusy(busyKey);
    try {
      await api("/api/admin/illusts/config", {
        method: "POST",
        body: { ...patch, trigger_reload: true },
      });
      toast(okMsg, "ok");
      await loadIllusts();
    } catch (e) {
      toast(`更新立绘配置失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handlePickPng = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const commaIdx = dataUrl.indexOf(",");
      setUploadBase64(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl);
      setUploadPreviewUrl(dataUrl);
      setUploadMeta(`${file.name} · ${fmtBytes(file.size)}`);
      if (!uploadFilename.trim()) {
        setUploadFilename(file.name.endsWith(".png") ? file.name : `${file.name}.png`);
      }
    } catch (err) {
      toast(`读取图片失败: ${err instanceof Error ? err.message : String(err)}`, "err");
    }
  };

  const handleUploadPng = async () => {
    const filename = uploadFilename.trim();
    if (!filename) {
      toast("请填写目标文件名（例如 touch_e2.png）", "warn");
      return;
    }
    if (!uploadBase64) {
      toast("请先选择本地 PNG 文件", "warn");
      return;
    }
    setBusy("upload-png");
    try {
      await api("/api/admin/illusts/upload", {
        method: "POST",
        body: { filename, data_base64: uploadBase64 },
      });
      setUploadFilename("");
      setUploadBase64("");
      setUploadPreviewUrl("");
      setUploadMeta("");
      toast(`已上传自定义立绘 ${filename}`, "ok");
      await loadIllusts();
      handleSelectForCalibration(filename, filename, false);
    } catch (e) {
      toast(`上传失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleBindOverride = async () => {
    const targetId = bindTargetCustom.trim() || bindTargetSelect.trim();
    const filename = bindFileSelect.trim();
    if (!targetId || !filename) {
      toast("请选择目标 ID 和要绑定的 PNG 文件", "warn");
      return;
    }
    await updateIllustCfg(
      { set_override: { target_id: targetId, filename } },
      `已绑定 ${targetId} -> ${filename} 并热重载`,
      "bind-ov",
    );
  };

  const handleDeleteIllust = async (filename: string) => {
    setBusy(`del-il-${filename}`);
    try {
      await api(`/api/admin/illusts/file/${encodeURIComponent(filename)}`, {
        method: "DELETE",
      });
      toast(`已删除 ${filename}`, "ok");
      await loadIllusts();
    } catch (e) {
      toast(`删除立绘失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        code="10 // PROFILE SLOTS & CUSTOM ILLUST WORKSHOP"
        title="存档槽位与立绘工坊"
        subtitle="同一玩家账号下自由切换多套独立存档进度（自动备份防误覆盖），并上传/绑定/实时校准本地自定义 PNG 干员立绘"
      />

      {/* Section 1: Multi-Save Profile Slots */}
      <Panel
        title="多存档槽位管理"
        code={`${slots.length} SLOTS`}
        accent="yellow"
        actions={
          <Button variant="ghost" size="xs" onClick={() => void loadSlots()}>
            <RefreshCw size={12} />
            刷新槽位
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <Field label="槽位名称">
              <Input
                compact
                value={slotName}
                onChange={(e) => setSlotName(e.target.value)}
                placeholder="例如：主力满练备份 / 肉鸽开荒档"
              />
            </Field>
            <Field label="备注说明（可选）">
              <Input
                compact
                value={slotNote}
                onChange={(e) => setSlotNote(e.target.value)}
                placeholder="记录干员进度、藏品流派或版本备注"
              />
            </Field>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant="primary"
              size="sm"
              chamfer
              loading={busy === "slot-save"}
              onClick={() => void handleSaveSlot()}
            >
              <FolderPlus size={13} />
              保存当前存档为槽位
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={busy === "preset-all_max"}
              onClick={() => void handleCreatePresetSlot("all_max")}
            >
              <Sparkles size={13} />
              生成全图鉴满练档 (all_max)
            </Button>
            <Button
              variant="secondary"
              size="sm"
              loading={busy === "preset-starter_rlv2"}
              onClick={() => void handleCreatePresetSlot("starter_rlv2")}
            >
              <Layers size={13} />
              生成肉鸽开荒档 (starter_rlv2)
            </Button>
          </div>

          {slots.length === 0 ? (
            <EmptyState
              title="暂无存档槽位"
              description="可保存当前存档为独立槽位，或一键生成全图鉴满练/肉鸽开荒预设档"
            />
          ) : (
            <div className="space-y-2">
              {slots.map((s) => {
                const sid = s.slot_id || s.id || "";
                const presetBadge = getSlotPresetBadge(s);
                return (
                  <div
                    key={sid}
                    className="relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 pl-4 pr-3 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                  >
                    <span
                      className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                        presetBadge
                          ? presetBadge.tone === "cyan"
                            ? "bg-[var(--accent-cyan)]"
                            : "bg-[var(--accent-amber)]"
                          : "bg-[var(--border-strong)]"
                      }`}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {s.name || sid}
                        </span>
                        {presetBadge && <Badge tone={presetBadge.tone}>{presetBadge.label}</Badge>}
                        <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">{sid}</span>
                      </div>
                      <div className="flex items-center gap-3 flex-wrap text-[11px] text-[var(--text-muted)]">
                        {s.note && <span>{s.note}</span>}
                        {s.char_count != null && <span className="ak-mono">干员 {s.char_count}</span>}
                        <span className="ak-mono text-[var(--text-dim)]">{fmtTime(s.created_at)}</span>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Button
                        variant="cyan"
                        size="xs"
                        loading={busy === `act-${sid}`}
                        onClick={() => void handleActivateSlot(sid)}
                      >
                        <CheckCircle2 size={12} />
                        激活切换 (先自动备份)
                      </Button>
                      <Button
                        variant="danger"
                        size="xs"
                        loading={busy === `del-slot-${sid}`}
                        onClick={() => void handleDeleteSlot(sid)}
                      >
                        <Trash2 size={11} />
                        删除
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Panel>

      {/* Section 2: Custom Illustration Workshop */}
      <Panel
        title="可视化自定义立绘工坊"
        code={`${illustFiles.length} PNG`}
        accent="cyan"
        actions={
          <Button variant="ghost" size="xs" onClick={() => void loadIllusts()}>
            <RefreshCw size={12} />
            刷新立绘库
          </Button>
        }
      >
        <div className="space-y-4">
          {/* Two config toggles */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            <div className="flex items-center justify-between gap-3 px-3 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
              <div>
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  启用自定义立绘热替换
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  开启本地 PNG 替换与精二缺失立绘回退机制
                </div>
              </div>
              <ToggleSwitch
                checked={illustEnabled}
                onChange={(next) =>
                  void updateIllustCfg(
                    { enabled: next, missing_use_placeholder_png: usePlaceholder },
                    "已更新立绘开关并通知客户端热重载",
                    "tog-en",
                  )
                }
                ariaLabel="启用自定义立绘"
              />
            </div>

            <div className="flex items-center justify-between gap-3 px-3 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]">
              <div>
                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                  缺失立绘回退至占位图
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  未匹配到立绘时回退使用 _placeholder.png
                </div>
              </div>
              <ToggleSwitch
                checked={usePlaceholder}
                accent="cyan"
                onChange={(next) =>
                  void updateIllustCfg(
                    { enabled: illustEnabled, missing_use_placeholder_png: next },
                    "已更新占位图策略并热重载",
                    "tog-ph",
                  )
                }
                ariaLabel="缺失立绘使用占位图"
              />
            </div>
          </div>

          {/* Upload + Bind panels */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
            <div className="p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-3">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                上传自定义 PNG 立绘
              </div>
              <Field label="目标文件名 (.png)">
                <Input
                  compact
                  mono
                  value={uploadFilename}
                  onChange={(e) => setUploadFilename(e.target.value)}
                  placeholder="例如：touch_e2.png"
                />
              </Field>
              <div className="flex items-center gap-2 flex-wrap">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".png,image/png"
                  className="hidden"
                  onChange={(e) => void handlePickPng(e)}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <ImagePlus size={13} />
                  选择本地 PNG
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy === "upload-png"}
                  onClick={() => void handleUploadPng()}
                >
                  <Upload size={13} />
                  上传 PNG
                </Button>
              </div>
              {uploadPreviewUrl && (
                <div className="p-2.5 bg-[var(--bg-panel)] border border-[var(--border-subtle)] rounded-[2px] flex items-center gap-3">
                  <img
                    src={uploadPreviewUrl}
                    alt="本地 PNG 预览"
                    className="w-16 h-16 object-contain bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]"
                  />
                  <div className="ak-mono text-[11px] text-[var(--text-muted)] break-all">
                    {uploadMeta}
                  </div>
                </div>
              )}
            </div>

            <div className="p-3.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-2.5">
              <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                绑定立绘覆盖规则 (Override)
              </div>
              <Field label="推荐目标">
                <Select
                  compact
                  mono
                  value={bindTargetSelect}
                  onChange={(e) => setBindTargetSelect(e.target.value)}
                >
                  <option value="">(选择推荐目标...)</option>
                  {suggestedTargets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="或手动输入 target_id" hint="优先于下拉选择">
                <Input
                  compact
                  mono
                  value={bindTargetCustom}
                  onChange={(e) => setBindTargetCustom(e.target.value)}
                  placeholder="例如：illust_char_613_acmedc_2"
                />
              </Field>
              <Field label="绑定 PNG 文件">
                <Select
                  compact
                  mono
                  value={bindFileSelect}
                  onChange={(e) => setBindFileSelect(e.target.value)}
                >
                  <option value="">(选择 PNG 文件...)</option>
                  {illustFiles.map((f) => {
                    const fn = f.filename || f.name || "";
                    return (
                      <option key={fn} value={fn}>
                        {fn}
                      </option>
                    );
                  })}
                </Select>
              </Field>
              <div className="pt-1">
                <Button
                  variant="primary"
                  size="sm"
                  chamfer
                  loading={busy === "bind-ov"}
                  onClick={() => void handleBindOverride()}
                >
                  <Link2 size={13} />
                  绑定并热重载
                </Button>
              </div>
            </div>
          </div>

          {/* Ext 4a: Interactive Local Portrait Calibration Studio */}
          <div
            ref={calibSectionRef}
            className="ak-panel ak-reticle border-t-2 border-t-[var(--accent-yellow)] p-3.5 space-y-3.5"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2 min-w-0">
                <Crosshair size={14} className="text-[var(--accent-yellow)] shrink-0" />
                <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                  立绘位置与缩放实时校准台 (Portrait Calibration)
                </span>
                <Badge tone={hasSavedTransform ? "emerald" : "neutral"}>
                  {hasSavedTransform ? "已保存校准参数" : "默认参数"}
                </Badge>
              </div>
              <span className="ak-mono text-[10.5px] text-[var(--text-muted)]">
                支持在 16:9 预览框内直接按住拖拽，或点击下方 PNG 图库自动切换目标
              </span>
            </div>

            {/* Key & PNG Selector Row */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              <Field label="预览 PNG 文件" hint="点击下方图库可快速切换">
                <Select
                  compact
                  mono
                  value={calibFilename}
                  onChange={(e) => handleSelectForCalibration(e.target.value)}
                >
                  <option value="">(选择本地 PNG 预览...)</option>
                  {illustFiles.map((f) => {
                    const fn = f.filename || f.name || "";
                    return (
                      <option key={fn} value={fn}>
                        {fn}
                      </option>
                    );
                  })}
                </Select>
              </Field>
              <Field label="保存校准目标键 (key)" hint="PNG 文件名或干员/立绘 ID">
                <div className="flex items-center gap-1.5">
                  <Input
                    compact
                    mono
                    value={calibKey}
                    onChange={(e) => setCalibKey(e.target.value)}
                    placeholder="如：touch_e2.png 或 illust_char_618_acrbot_2"
                    className="flex-1"
                  />
                  {overrides.length > 0 && (
                    <Select
                      compact
                      mono
                      aria-label="选择已绑定目标键"
                      value={overrides.some(([tid]) => tid === calibKey) ? calibKey : ""}
                      onChange={(e) => {
                        if (e.target.value) handleCalibKeySelect(e.target.value);
                      }}
                      className="!w-[155px] shrink-0"
                    >
                      <option value="">绑定目标...</option>
                      {overrides.map(([tid]) => (
                        <option key={tid} value={tid}>
                          {tid}
                        </option>
                      ))}
                    </Select>
                  )}
                </div>
              </Field>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-4 items-start">
              {/* Interactive 16:9 Game Operator Portrait Stage */}
              <div className="space-y-1.5">
                <div
                  ref={calibStageRef}
                  onPointerDown={handleStagePointerDown}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={finishStageDrag}
                  onPointerCancel={finishStageDrag}
                  className={`relative w-full aspect-video overflow-hidden rounded-[2px] border border-[var(--border-strong)] bg-[var(--bg-inset)] flex items-center justify-center select-none touch-none ${
                    calibFilename
                      ? isDraggingStage
                        ? "cursor-grabbing ring-1 ring-[var(--accent-yellow)]"
                        : "cursor-grab"
                      : ""
                  }`}
                >
                  {/* Subtle PRTS Tactical Alignment Grid */}
                  <div
                    className="absolute inset-0 pointer-events-none"
                    style={{
                      backgroundImage:
                        "linear-gradient(to right, var(--border-subtle) 1px, transparent 1px), linear-gradient(to bottom, var(--border-subtle) 1px, transparent 1px)",
                      backgroundSize: "32px 32px",
                      opacity: 0.55,
                    }}
                  />

                  {/* Rule-of-thirds & Center Crosshairs */}
                  <div className="absolute inset-0 pointer-events-none">
                    <div className="absolute left-1/2 top-0 bottom-0 w-[1px] bg-[var(--accent-cyan)]/35" />
                    <div className="absolute top-1/2 left-0 right-0 h-[1px] bg-[var(--accent-cyan)]/35" />
                    <div className="absolute left-1/3 top-0 bottom-0 border-l border-dashed border-[var(--border-strong)]/40" />
                    <div className="absolute left-2/3 top-0 bottom-0 border-l border-dashed border-[var(--border-strong)]/40" />
                    <div className="absolute top-1/3 left-0 right-0 border-t border-dashed border-[var(--border-strong)]/40" />
                    <div className="absolute top-2/3 left-0 right-0 border-t border-dashed border-[var(--border-strong)]/40" />
                  </div>

                  {/* Live Local PNG Portrait */}
                  {calibFilename ? (
                    <img
                      src={`/api/admin/illusts/file/${encodeURIComponent(calibFilename)}?v=${imgVersion}`}
                      alt={calibFilename}
                      draggable={false}
                      className="max-h-[92%] max-w-[92%] object-contain pointer-events-none select-none will-change-transform"
                      style={{
                        transform: `translate(${calibOffsetX}px, ${calibOffsetY}px) scale(${
                          calibFlipX ? -calibScale : calibScale
                        }, ${calibScale})`,
                      }}
                    />
                  ) : (
                    <div className="relative z-10 text-center px-4 space-y-1">
                      <div className="ak-mono text-[11px] text-[var(--text-muted)]">
                        NO PORTRAIT SELECTED
                      </div>
                      <div className="text-[12px] text-[var(--text-dim)]">
                        请上传或从下方图库选择任意 PNG 立绘开始校准
                      </div>
                    </div>
                  )}

                  {/* Safe-Zone Silhouette Frame Overlay */}
                  <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                    <div className="relative w-[36%] h-[84%] border border-dashed border-[var(--accent-yellow)]/65 rounded-[1px]">
                      <span className="absolute -top-[1px] -left-[1px] w-3 h-3 border-t-2 border-l-2 border-[var(--accent-yellow)]" />
                      <span className="absolute -top-[1px] -right-[1px] w-3 h-3 border-t-2 border-r-2 border-[var(--accent-yellow)]" />
                      <span className="absolute -bottom-[1px] -left-[1px] w-3 h-3 border-b-2 border-l-2 border-[var(--accent-yellow)]" />
                      <span className="absolute -bottom-[1px] -right-[1px] w-3 h-3 border-b-2 border-r-2 border-[var(--accent-yellow)]" />
                      {/* Head & Shoulder Guide */}
                      <div className="absolute top-[11%] left-1/2 -translate-x-1/2 w-[34%] aspect-square rounded-full border border-dashed border-[var(--accent-yellow)]/35" />
                      <div className="absolute bottom-1.5 left-1/2 -translate-x-1/2 px-1.5 py-0.5 bg-[var(--bg-panel)]/85 border border-[var(--border-default)] ak-mono text-[9px] text-[var(--accent-yellow)] whitespace-nowrap">
                        SAFE ZONE · STANDING
                      </div>
                    </div>
                  </div>

                  {/* Corner HUD Badges */}
                  <div className="absolute top-2 left-2 pointer-events-none flex items-center gap-1.5">
                    <span className="px-1.5 py-0.5 bg-[var(--bg-panel)]/90 border border-[var(--border-default)] ak-mono text-[9.5px] text-[var(--text-primary)]">
                      16:9 STAGE
                    </span>
                    {calibKey && (
                      <span className="px-1.5 py-0.5 bg-[var(--bg-panel)]/90 border border-[var(--accent-cyan-border)] ak-mono text-[9.5px] text-[var(--accent-cyan)] max-w-[200px] truncate">
                        {calibKey}
                      </span>
                    )}
                  </div>
                  <div className="absolute top-2 right-2 pointer-events-none">
                    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-[var(--bg-panel)]/90 border border-[var(--border-default)] ak-mono text-[9.5px] text-[var(--text-muted)]">
                      <Move size={10} />
                      拖拽移动
                    </span>
                  </div>
                  <div className="absolute bottom-2 left-2 pointer-events-none">
                    <span className="px-2 py-0.5 bg-[var(--bg-panel)]/90 border border-[var(--border-default)] ak-mono text-[10px] text-[var(--text-secondary)]">
                      X:{calibOffsetX} · Y:{calibOffsetY} · {calibScale.toFixed(2)}× ·{" "}
                      {calibFlipX ? "FLIP" : "NORM"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Right: Sliders, Numeric Inputs, Flip Toggle & Save/Reset */}
              <div className="p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] space-y-3">
                {/* Offset X */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      水平偏移 Offset X
                    </span>
                    <Input
                      type="number"
                      compact
                      mono
                      min={-500}
                      max={500}
                      step="any"
                      value={calibOffsetX}
                      onChange={(e) => setCalibOffsetX(clampOffset(safeNum(e.target.value, 0)))}
                      className="!w-[78px] !h-[24px] text-right !text-[11.5px]"
                    />
                  </div>
                  <RangeSlider
                    value={calibOffsetX}
                    min={-500}
                    max={500}
                    step={1}
                    presets={[-250, -100, 0, 100, 250]}
                    onChange={(v) => setCalibOffsetX(clampOffsetInt(v))}
                  />
                </div>

                {/* Offset Y */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      垂直偏移 Offset Y
                    </span>
                    <Input
                      type="number"
                      compact
                      mono
                      min={-500}
                      max={500}
                      step="any"
                      value={calibOffsetY}
                      onChange={(e) => setCalibOffsetY(clampOffset(safeNum(e.target.value, 0)))}
                      className="!w-[78px] !h-[24px] text-right !text-[11.5px]"
                    />
                  </div>
                  <RangeSlider
                    value={calibOffsetY}
                    min={-500}
                    max={500}
                    step={1}
                    presets={[-250, -100, 0, 100, 250]}
                    onChange={(v) => setCalibOffsetY(clampOffsetInt(v))}
                  />
                </div>

                {/* Scale */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-[var(--text-secondary)]">
                      缩放比例 Scale
                    </span>
                    <Input
                      type="number"
                      compact
                      mono
                      min={0.25}
                      max={3.0}
                      step="any"
                      value={calibScale}
                      onChange={(e) => setCalibScale(clampScale(safeNum(e.target.value, 1)))}
                      className="!w-[78px] !h-[24px] text-right !text-[11.5px]"
                    />
                  </div>
                  <RangeSlider
                    value={calibScale}
                    min={0.25}
                    max={3.0}
                    step={0.05}
                    unit="×"
                    presets={[0.5, 1, 1.5, 2, 3]}
                    onChange={(v) => setCalibScale(clampScale(v))}
                  />
                </div>

                {/* Flip X */}
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]">
                  <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--text-primary)]">
                    <FlipHorizontal2 size={13} className="text-[var(--accent-cyan)]" />
                    水平镜像 (flip_x)
                  </span>
                  <ToggleSwitch
                    checked={calibFlipX}
                    accent="cyan"
                    onChange={setCalibFlipX}
                    ariaLabel="水平镜像翻转"
                  />
                </div>

                {/* Save & Reset */}
                <div className="flex items-center gap-2 pt-1">
                  <Button
                    variant="primary"
                    size="sm"
                    chamfer
                    loading={busy === "calib-save"}
                    disabled={!calibKey.trim() && !calibFilename.trim()}
                    onClick={() => void handleSaveTransform(false)}
                    className="flex-1"
                  >
                    <Save size={12} />
                    保存校准参数
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={busy === "calib-reset"}
                    disabled={!calibKey.trim() && !calibFilename.trim()}
                    onClick={() => void handleSaveTransform(true)}
                  >
                    <RotateCcw size={12} />
                    重置默认
                  </Button>
                </div>
              </div>
            </div>
          </div>

          {/* Active Overrides Table */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                已生效覆盖绑定规则
              </span>
              <Badge tone="neutral">{overrides.length} 条</Badge>
            </div>
            <div className="overflow-x-auto border border-[var(--border-default)] rounded-[2px]">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead className="bg-[var(--bg-elevated)] border-b border-[var(--border-default)] text-[var(--text-muted)] text-[11px] ak-mono">
                  <tr>
                    <th className="py-2 px-3 font-medium">目标 ID</th>
                    <th className="py-2 px-3 font-medium">绑定 PNG</th>
                    <th className="py-2 px-3 font-medium">预览</th>
                    <th className="py-2 px-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {overrides.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-[var(--text-muted)]">
                        暂无覆盖绑定规则
                      </td>
                    </tr>
                  ) : (
                    overrides.map(([tid, fn]) => (
                      <tr key={tid} className="hover:bg-[var(--bg-hover)]/45">
                        <td className="py-2 px-3 ak-mono text-[var(--text-primary)]">{tid}</td>
                        <td className="py-2 px-3 ak-mono text-[var(--text-secondary)]">{fn}</td>
                        <td className="py-1.5 px-3">
                          <img
                            src={`/api/admin/illusts/file/${encodeURIComponent(fn)}?v=${imgVersion}`}
                            alt={fn}
                            loading="lazy"
                            className="w-9 h-9 object-contain bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px]"
                          />
                        </td>
                        <td className="py-2 px-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant="cyan"
                              size="xs"
                              onClick={() => handleSelectForCalibration(fn, tid, true)}
                            >
                              <Crosshair size={11} />
                              校准
                            </Button>
                            <Button
                              variant="danger"
                              size="xs"
                              loading={busy === `ub-${tid}`}
                              onClick={() =>
                                void updateIllustCfg(
                                  { remove_override: tid },
                                  `已解绑 ${tid}`,
                                  `ub-${tid}`,
                                )
                              }
                            >
                              <Unlink size={11} />
                              解绑
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* PNG Gallery */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                PNG 图库
              </span>
              <span className="text-[11px] text-[var(--text-dim)]">
                点击任意缩略图即可同步加载到上方校准台
              </span>
            </div>
            {illustFiles.length === 0 ? (
              <EmptyState title="暂无自定义 PNG 文件" />
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2.5">
                {illustFiles.map((f) => {
                  const fn = f.filename || f.name || "";
                  const isProtected = fn === "_placeholder.png" || Boolean(f.protected);
                  const isActiveCalib = calibFilename === fn;
                  const dims = f.width && f.height ? `${f.width}×${f.height}` : "--";
                  const sz = fmtBytes(f.size ?? f.size_bytes);
                  return (
                    <div
                      key={fn}
                      className={`flex flex-col justify-between gap-2 p-2.5 bg-[var(--bg-elevated)] border rounded-[2px] transition-colors ${
                        isActiveCalib
                          ? "border-[var(--accent-yellow)] ring-1 ring-[var(--accent-yellow-border)]"
                          : "border-[var(--border-default)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSelectForCalibration(fn, undefined, true)}
                        title={`点击校准 ${fn}`}
                        className="aspect-square w-full bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-center overflow-hidden cursor-pointer relative group"
                      >
                        <img
                          src={`/api/admin/illusts/file/${encodeURIComponent(fn)}?v=${imgVersion}`}
                          alt={fn}
                          loading="lazy"
                          className="max-w-full max-h-full object-contain"
                        />
                        {transforms[fn] && (
                          <span className="absolute top-1 right-1 px-1 py-0.5 bg-[var(--bg-panel)]/90 border border-[var(--accent-emerald-border)] text-[var(--accent-emerald)] ak-mono text-[8.5px] leading-none">
                            已校准
                          </span>
                        )}
                      </button>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="ak-mono text-[11px] text-[var(--text-primary)] truncate"
                            title={fn}
                          >
                            {fn}
                          </span>
                          {isProtected && <Badge tone="amber">受保护</Badge>}
                        </div>
                        <div className="ak-mono text-[10px] text-[var(--text-muted)]">
                          {dims} · {sz}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          variant={isActiveCalib ? "cyan" : "secondary"}
                          size="xs"
                          onClick={() => handleSelectForCalibration(fn, undefined, true)}
                          className="flex-1"
                        >
                          <Crosshair size={11} />
                          校准
                        </Button>
                        <Button
                          variant="danger"
                          size="xs"
                          disabled={isProtected}
                          loading={busy === `del-il-${fn}`}
                          onClick={() => void handleDeleteIllust(fn)}
                          title="删除 PNG"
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
      </Panel>
    </div>
  );
}
