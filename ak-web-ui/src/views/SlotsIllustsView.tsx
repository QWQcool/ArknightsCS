import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle2,
  FolderPlus,
  ImagePlus,
  Layers,
  Link2,
  RefreshCw,
  Sparkles,
  Trash2,
  Unlink,
  Upload,
} from "lucide-react";
import { api, fmtBytes, fmtTime, qp, readFileAsDataUrl } from "../api/client";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  Select,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";

interface SlotItem {
  slot_id?: string;
  id?: string;
  name?: string;
  note?: string;
  preset?: string;
  active?: boolean;
  char_count?: number;
  created_at?: number;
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
  overrides?: Record<string, string> | Array<{ target_id?: string; id?: string; filename?: string; file?: string }>;
}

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
  const [suggestedTargets, setSuggestedTargets] = useState<Array<{ id: string; label: string }>>([]);
  const [overrides, setOverrides] = useState<Array<[string, string]>>([]);
  const [imgVersion, setImgVersion] = useState<number>(1);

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
      const data = await api<IllustStateResp>("/api/admin/illusts/state");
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
      setImgVersion((v) => v + 1);
    } catch (e) {
      toast(`加载立绘工坊失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    }
  }, [toast]);

  useEffect(() => {
    setSlots([]);
    void loadSlots();
  }, [loadSlots, refreshTick]);

  useEffect(() => {
    void loadIllusts();
  }, [loadIllusts, refreshTick]);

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
        subtitle="同一玩家账号下自由切换多套独立存档进度（自动备份防误覆盖），并上传/绑定本地自定义 PNG 干员立绘"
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
                return (
                  <div
                    key={sid}
                    className="relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 pl-4 pr-3 py-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                  >
                    <span
                      className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                        s.active ? "bg-[var(--accent-emerald)]" : "bg-[var(--border-strong)]"
                      }`}
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                          {s.name || sid}
                        </span>
                        {s.active && <Badge tone="emerald">ACTIVE</Badge>}
                        {s.preset && <Badge tone="amber">{s.preset}</Badge>}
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
            <div className="text-[12px] font-semibold text-[var(--text-primary)]">PNG 图库</div>
            {illustFiles.length === 0 ? (
              <EmptyState title="暂无自定义 PNG 文件" />
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-2.5">
                {illustFiles.map((f) => {
                  const fn = f.filename || f.name || "";
                  const isProtected = fn === "_placeholder.png" || Boolean(f.protected);
                  const dims = f.width && f.height ? `${f.width}×${f.height}` : "--";
                  const sz = fmtBytes(f.size ?? f.size_bytes);
                  return (
                    <div
                      key={fn}
                      className="flex flex-col justify-between gap-2 p-2.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                    >
                      <div className="aspect-square w-full bg-[var(--bg-inset)] border border-[var(--border-subtle)] rounded-[2px] flex items-center justify-center overflow-hidden">
                        <img
                          src={`/api/admin/illusts/file/${encodeURIComponent(fn)}?v=${imgVersion}`}
                          alt={fn}
                          loading="lazy"
                          className="max-w-full max-h-full object-contain"
                        />
                      </div>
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
                      <Button
                        variant="danger"
                        size="xs"
                        disabled={isProtected}
                        loading={busy === `del-il-${fn}`}
                        onClick={() => void handleDeleteIllust(fn)}
                        className="w-full"
                      >
                        <Trash2 size={11} />
                        删除
                      </Button>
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
