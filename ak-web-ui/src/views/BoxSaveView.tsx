import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  Edit3,
  Eye,
  FileUp,
  History,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
} from "lucide-react";
import { api, downloadJson, fmtTime, qp, readFileAsText } from "../api/client";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  OperatorClassIcon,
  PageHeader,
  Panel,
  Select,
  Textarea,
} from "../components";
import { useApp } from "../store/appStore";

interface BoxCharItem {
  char_id: string;
  name: string;
  profession?: string;
  profession_cn?: string;
  evolvePhase: number;
  level: number;
  potentialRank: number;
  mainSkillLvl: number;
}

interface ImportPreviewResp {
  format: string;
  channel?: string;
  recommended_mode?: string;
  full_restore_only?: boolean;
  nickname?: string;
  level?: number | string;
  uid?: string;
  char_count?: number;
  skin_count?: number;
  squad_count?: number;
  stage_count?: number;
  has_rlv2?: boolean;
  warnings?: string[];
}

interface ImportBackupItem {
  id: string;
  created_at?: number;
  reason?: string;
}

type SectionKey = "chars" | "profile" | "squads" | "skins" | "stages" | "inventory" | "rlv2";

const IMPORT_SECTION_SPECS: ReadonlyArray<{ key: SectionKey; label: string }> = [
  { key: "chars", label: "干员练度" },
  { key: "profile", label: "博士资料" },
  { key: "squads", label: "编队" },
  { key: "skins", label: "皮肤" },
  { key: "stages", label: "关卡进度" },
  { key: "inventory", label: "仓库物品" },
  { key: "rlv2", label: "肉鸽进度" },
];

const DEFAULT_SECTIONS: Record<SectionKey, boolean> = {
  chars: true,
  profile: true,
  squads: true,
  skins: true,
  stages: false,
  inventory: false,
  rlv2: false,
};

const ALL_TRUE_SECTIONS: Record<SectionKey, boolean> = {
  chars: true,
  profile: true,
  squads: true,
  skins: true,
  stages: true,
  inventory: true,
  rlv2: true,
};

const CHANNEL_MAP: Record<string, string> = {
  bilibili: "B服",
  official: "官服",
  private: "私服存档",
  unknown: "未标注",
};

function isFullRestoreOnlyFormat(fmt?: string | null): boolean {
  return (
    fmt === "openbachelors_player_export_v1" ||
    fmt === "openbachelors_v1" ||
    fmt === "raw_delta"
  );
}

function isFullRestoreOnlyPayload(parsed: unknown): boolean {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.format === "string" && isFullRestoreOnlyFormat(obj.format)) return true;
  if (
    !obj.user &&
    !obj.data &&
    obj.modified &&
    typeof obj.modified === "object" &&
    obj.deleted &&
    typeof obj.deleted === "object"
  ) {
    return true;
  }
  return false;
}

export default function BoxSaveView() {
  const {
    playerId,
    setPlayerId,
    refreshTick,
    getPlayerEpoch,
    isStaleEpoch,
    triggerRefreshAll,
    toast,
  } = useApp();

  // Left: Operator Box Search & Edit
  const [boxQuery, setBoxQuery] = useState<string>("");
  const [boxChars, setBoxChars] = useState<BoxCharItem[]>([]);
  const [boxLoading, setBoxLoading] = useState<boolean>(false);
  const [editingChar, setEditingChar] = useState<BoxCharItem | null>(null);
  const [editingPlayerId, setEditingPlayerId] = useState<string>("");
  const [editEvolve, setEditEvolve] = useState<string>("2");
  const [editLevel, setEditLevel] = useState<string>("90");
  const [editPotential, setEditPotential] = useState<string>("5");
  const [editSkillLv, setEditSkillLv] = useState<string>("7");
  const [editSpec, setEditSpec] = useState<string>("");

  // Right: Save I/O
  const [importMode, setImportMode] = useState<"strict" | "merge">("strict");
  const [targetPlayer, setTargetPlayer] = useState<string>("");
  const [sections, setSections] = useState<Record<SectionKey, boolean>>(DEFAULT_SECTIONS);
  const [fullRestoreOnly, setFullRestoreOnly] = useState<boolean>(false);
  const [fullOnlyFmtName, setFullOnlyFmtName] = useState<string>("");
  const [saveJsonText, setSaveJsonText] = useState<string>("");
  const [preview, setPreview] = useState<ImportPreviewResp | null>(null);
  const [backups, setBackups] = useState<ImportBackupItem[]>([]);
  const [selectedBackup, setSelectedBackup] = useState<string>("");
  const [busy, setBusy] = useState<string>("");

  const fileInputRef = useRef<HTMLInputElement>(null);

  const searchBoxChars = useCallback(
    async (qOverride?: string) => {
      if (!playerId) return;
      const reqEpoch = getPlayerEpoch();
      const reqPlayer = playerId;
      const q = (qOverride !== undefined ? qOverride : boxQuery).trim();
      setBoxLoading(true);
      try {
        const data = await api<{ chars?: BoxCharItem[] }>(
          `/api/admin/player/chars${qp({ player_id: reqPlayer, q, limit: 40 })}`,
        );
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        setBoxChars(data.chars ?? []);
      } catch (e) {
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        toast(`检索仓库干员失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      } finally {
        if (!isStaleEpoch(reqEpoch, reqPlayer)) setBoxLoading(false);
      }
    },
    [playerId, boxQuery, getPlayerEpoch, isStaleEpoch, toast],
  );

  const loadBackups = useCallback(
    async (targetOverride?: string) => {
      if (!playerId) return;
      const reqEpoch = getPlayerEpoch();
      const reqPlayer = playerId;
      const effTarget = (targetOverride !== undefined ? targetOverride : targetPlayer).trim() || reqPlayer;
      try {
        const data = await api<{ backups?: ImportBackupItem[] }>(
          `/api/admin/player/import/backups${qp({ player_id: effTarget })}`,
        );
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        const list = data.backups ?? [];
        setBackups(list);
        setSelectedBackup((prev) =>
          list.some((b) => b.id === prev) ? prev : (list[0]?.id ?? ""),
        );
      } catch {
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        setBackups([]);
        setSelectedBackup("");
      }
    },
    [playerId, targetPlayer, getPlayerEpoch, isStaleEpoch],
  );

  useEffect(() => {
    setEditingChar(null);
    setEditingPlayerId("");
  }, [playerId]);

  useEffect(() => {
    setPreview(null);
    setFullRestoreOnly(false);
    setFullOnlyFmtName("");
    setBoxChars([]);
    void searchBoxChars("");
    void loadBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playerId, refreshTick]);

  const applyFullRestoreLock = (isFullOnly: boolean, fmtName = "") => {
    setFullRestoreOnly(isFullOnly);
    setFullOnlyFmtName(isFullOnly ? fmtName : "");
    if (isFullOnly) {
      setImportMode("strict");
      setSections({ ...ALL_TRUE_SECTIONS });
    }
  };

  const handleMaxChar = async (charId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`max-${charId}`);
    try {
      await api("/api/admin/player/char", {
        method: "POST",
        body: { player_id: reqPlayer, char_id: charId, max_all: true },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已拉满 ${charId}`, "ok");
      await searchBoxChars();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`拉满失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const closeEditModal = () => {
    setEditingChar(null);
    setEditingPlayerId("");
  };

  const openEditModal = (c: BoxCharItem) => {
    setEditingChar(c);
    setEditingPlayerId(playerId);
    setEditEvolve(String(c.evolvePhase ?? 2));
    setEditLevel(String(c.level ?? 90));
    setEditPotential(String(c.potentialRank ?? 0));
    setEditSkillLv(String(c.mainSkillLvl ?? 7));
    setEditSpec("");
  };

  const handleConfirmCharEdit = async () => {
    if (!editingChar) return;
    if (!editingPlayerId || editingPlayerId !== playerId) {
      closeEditModal();
      toast("当前玩家存档已切换，已取消本次干员编辑", "warn");
      return;
    }
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = editingPlayerId;
    const payload: Record<string, unknown> = {
      player_id: reqPlayer,
      char_id: editingChar.char_id,
      evolvePhase: Number.parseInt(editEvolve, 10),
      level: Number.parseInt(editLevel, 10),
      potentialRank: Number.parseInt(editPotential, 10),
      mainSkillLvl: Number.parseInt(editSkillLv, 10),
    };
    const trimmedSpec = editSpec.trim();
    if (trimmedSpec !== "") {
      const parsedSpec = Number.parseInt(trimmedSpec, 10);
      if (Number.isNaN(parsedSpec) || parsedSpec < 0 || parsedSpec > 3) {
        toast("批量专精等级必须为 0 – 3，或选择保持原样", "warn");
        return;
      }
      payload.specializeLevel = parsedSpec;
    }
    setBusy("edit-char");
    try {
      await api("/api/admin/player/char", {
        method: "POST",
        body: payload,
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已修改 ${editingChar.name} (${editingChar.char_id})`, "ok");
      closeEditModal();
      await searchBoxChars();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`修改干员失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleExportSave = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("export");
    try {
      const data = await api<Record<string, unknown>>(
        `/api/admin/player/export${qp({ player_id: reqPlayer })}`,
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length === 0) {
        throw new Error("服务端返回了空的存档数据");
      }
      const text = JSON.stringify(data, null, 2);
      setSaveJsonText(text);
      setPreview(null);
      applyFullRestoreLock(true, "openbachelors_player_export_v1");
      downloadJson(`arknightscs_${reqPlayer || "save"}_${Math.floor(Date.now() / 1000)}.json`, text);
      toast("存档已导出并下载", "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`导出失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const runPreviewFromText = async (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      toast("请先粘贴或读取存档 JSON", "warn");
      return;
    }
    setBusy("preview");
    try {
      const parsed = JSON.parse(trimmed);
      const localFullOnly = isFullRestoreOnlyPayload(parsed);
      const mode = localFullOnly ? "strict" : importMode;
      const prev = await api<ImportPreviewResp>("/api/admin/player/import/preview", {
        method: "POST",
        body: { data: parsed, mode, sections },
      });
      const fullOnly = Boolean(prev.full_restore_only || isFullRestoreOnlyFormat(prev.format));
      setPreview(prev);
      applyFullRestoreLock(fullOnly, prev.format);
      toast(`解析成功: ${prev.format}（${prev.char_count ?? 0} 名干员）`, "ok");
    } catch (e) {
      toast(`预览失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleFilePick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      setSaveJsonText(text);
      await runPreviewFromText(text);
    } catch (err) {
      toast(`读取文件失败: ${err instanceof Error ? err.message : String(err)}`, "err");
    }
  };

  const handleConfirmImport = async () => {
    const rawText = saveJsonText.trim();
    if (!rawText) {
      toast("请先粘贴或选择存档 JSON", "warn");
      return;
    }
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("import");
    try {
      const parsed = JSON.parse(rawText);
      const localFullOnly = isFullRestoreOnlyPayload(parsed);
      const prev = await api<ImportPreviewResp>("/api/admin/player/import/preview", {
        method: "POST",
        body: {
          data: parsed,
          mode: localFullOnly ? "strict" : importMode,
          sections,
        },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      const fullOnly = Boolean(prev.full_restore_only || isFullRestoreOnlyFormat(prev.format));
      setPreview(prev);

      if (fullOnly) {
        const hasUnchecked = Object.values(sections).some((v) => !v);
        applyFullRestoreLock(true, prev.format);
        if (importMode !== "strict" || hasUnchecked) {
          toast(
            `格式 ${prev.format} 仅支持 strict 整档覆盖还原，已锁定为 strict；请确认后再次点击「确认导入」。`,
            "warn",
          );
          return;
        }
      } else {
        applyFullRestoreLock(false);
      }

      const effMode = fullOnly ? "strict" : importMode;
      const effSections = fullOnly ? { ...ALL_TRUE_SECTIONS } : sections;
      const targetPid = targetPlayer.trim() || reqPlayer;

      const res = await api<{ format: string; mode: string; player_id: string; warnings?: string[] }>(
        "/api/admin/player/import",
        {
          method: "POST",
          body: {
            player_id: reqPlayer,
            target_player_id: targetPid || undefined,
            mode: effMode,
            sections: effSections,
            create_backup: true,
            data: parsed,
          },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      const warnSuffix = res.warnings?.length ? `（告警 ${res.warnings.length} 条）` : "";
      toast(`导入成功 [${res.format}/${res.mode}] -> ${res.player_id}${warnSuffix}`, "ok");
      if (targetPid && targetPid !== reqPlayer) {
        setPlayerId(targetPid);
      }
      await triggerRefreshAll();
      await loadBackups(targetPid);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`导入失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleRestoreBackup = async () => {
    if (!selectedBackup) {
      toast("请先选择要回滚的备份", "warn");
      return;
    }
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    const targetPid = targetPlayer.trim() || reqPlayer;
    setBusy("restore-bak");
    try {
      await api(
        `/api/admin/player/import/backups/${encodeURIComponent(selectedBackup)}/restore${qp({
          player_id: targetPid,
        })}`,
        { method: "POST" },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已回滚至备份 ${selectedBackup}`, "ok");
      await triggerRefreshAll();
      await loadBackups(targetPid);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`回滚备份失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        code="08 // OPERATOR BOX & SAVE I/O"
        title="干员仓库与存档导入"
        subtitle="检索并实时调整全仓库干员精英化、等级、潜能与技能专精；支持 B服/官服 syncData、森空岛、MAA 与私服多格式存档导入导出"
      />

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* Left: Operator Box GM */}
        <Panel
          title="全仓库干员练度编辑"
          code="BOX GM"
          className="xl:col-span-6"
          actions={<Badge tone="neutral">{boxChars.length} 条结果</Badge>}
        >
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-dim)] pointer-events-none"
                />
                <Input
                  compact
                  value={boxQuery}
                  onChange={(e) => setBoxQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void searchBoxChars();
                  }}
                  placeholder="搜索干员中文名 / ID（如：阿米娅、维什戴尔、char_002）..."
                  className="pl-8"
                />
              </div>
              <Button
                variant="primary"
                size="sm"
                loading={boxLoading}
                onClick={() => void searchBoxChars()}
              >
                查询
              </Button>
            </div>

            {boxChars.length === 0 ? (
              <EmptyState
                title={boxLoading ? "正在检索干员仓库..." : "未找到匹配干员"}
                description="输入干员中文名或 char_id 点击查询"
              />
            ) : (
              <div className="space-y-1.5 max-h-[560px] overflow-y-auto ak-scroll pr-1">
                {boxChars.map((c) => (
                  <div
                    key={c.char_id}
                    className="flex items-center justify-between gap-2.5 px-3 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px] hover:border-[var(--border-strong)] transition-colors"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      <div className="w-7 h-7 shrink-0 flex items-center justify-center bg-[var(--bg-panel)] border border-[var(--border-default)] rounded-[2px]">
                        <OperatorClassIcon profession={c.profession} size={15} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {c.name}
                          </span>
                          <Badge tone="neutral">{c.profession_cn || c.profession || "--"}</Badge>
                          <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">
                            {c.char_id}
                          </span>
                        </div>
                        <div className="ak-mono text-[11px] text-[var(--text-muted)] mt-0.5">
                          精{c.evolvePhase} Lv.{c.level} · 潜能{c.potentialRank + 1} · 技能Lv.
                          {c.mainSkillLvl}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        variant="cyan"
                        size="xs"
                        loading={busy === `max-${c.char_id}`}
                        onClick={() => void handleMaxChar(c.char_id)}
                      >
                        <Sparkles size={11} />
                        满练
                      </Button>
                      <Button variant="secondary" size="xs" onClick={() => openEditModal(c)}>
                        <Edit3 size={11} />
                        编辑
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>

        {/* Right: Smart Multi-Format Save I/O & Backups */}
        <Panel
          title="智能存档导入 / 导出"
          code="SAVE I/O"
          accent="yellow"
          className="xl:col-span-6"
          actions={
            <Button
              variant="secondary"
              size="xs"
              loading={busy === "export"}
              onClick={() => void handleExportSave()}
            >
              <Download size={12} />
              导出当前存档
            </Button>
          }
        >
          <div className="space-y-3">
            <div className="text-[11.5px] text-[var(--text-muted)] leading-relaxed">
              自动识别：B服/官服 <code>syncData</code> · 森空岛 <code>player/info</code> · MAA 导出
              JSON · 私服存档 JSON · 原始 <code>delta</code>；导入前自动创建可回滚备份。
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Field label="导入模式" hint={fullRestoreOnly ? "已锁定 strict" : undefined}>
                <Select
                  compact
                  value={importMode}
                  onChange={(e) => setImportMode(e.target.value as "strict" | "merge")}
                >
                  <option value="strict">strict（忠实还原目标干员库）</option>
                  <option value="merge" disabled={fullRestoreOnly}>
                    merge（保留私服全图鉴 + 同步练度）
                  </option>
                </Select>
              </Field>
              <Field label="目标玩家槽位" hint="留空=当前玩家">
                <Input
                  compact
                  mono
                  value={targetPlayer}
                  onChange={(e) => setTargetPlayer(e.target.value)}
                  placeholder="例如：bili_1000001"
                />
              </Field>
            </div>

            {/* Section toggles */}
            <div className="flex flex-wrap gap-x-3.5 gap-y-1.5 px-3 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px]">
              {IMPORT_SECTION_SPECS.map((sec) => (
                <label
                  key={sec.key}
                  className={`inline-flex items-center gap-1.5 text-[11.5px] select-none ${
                    fullRestoreOnly
                      ? "opacity-60 cursor-not-allowed text-[var(--text-muted)]"
                      : "cursor-pointer text-[var(--text-secondary)]"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={sections[sec.key]}
                    disabled={fullRestoreOnly}
                    onChange={(e) =>
                      setSections((prev) => ({ ...prev, [sec.key]: e.target.checked }))
                    }
                  />
                  <span>{sec.label}</span>
                </label>
              ))}
            </div>

            {fullRestoreOnly && (
              <Banner tone="warn" title="整档覆盖限制 (full_restore_only)">
                当前存档格式{fullOnlyFmtName ? ` (${fullOnlyFmtName})` : ""}仅支持{" "}
                <code>strict</code> 全量还原（会替换完整 delta / pending_delta /
                扩展数据），已自动锁定为 <code>strict</code> 并禁用局部分区与{" "}
                <code>merge</code> 模式。
              </Banner>
            )}

            <div className="flex items-center gap-2 flex-wrap">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => void handleFilePick(e)}
              />
              <Button
                variant="secondary"
                size="sm"
                onClick={() => fileInputRef.current?.click()}
              >
                <FileUp size={13} />
                读取 JSON 文件
              </Button>
              <Button
                variant="secondary"
                size="sm"
                loading={busy === "preview"}
                onClick={() => void runPreviewFromText(saveJsonText)}
              >
                <Eye size={13} />
                解析预览
              </Button>
              <Button
                variant="primary"
                size="sm"
                chamfer
                loading={busy === "import"}
                onClick={() => void handleConfirmImport()}
              >
                <Upload size={13} />
                确认导入 (自动备份)
              </Button>
            </div>

            <Textarea
              mono
              rows={7}
              value={saveJsonText}
              onChange={(e) => {
                setSaveJsonText(e.target.value);
                setPreview(null);
                applyFullRestoreLock(false);
              }}
              placeholder="导出的 JSON 会显示在此处，也可粘贴 B服/官服 syncData、森空岛 player/info 或 MAA JSON..."
            />

            {preview && (
              <div className="p-3 bg-[var(--bg-inset)] border border-[var(--border-default)] border-l-[3px] border-l-[var(--accent-cyan)] rounded-[2px] space-y-1 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-2">
                  <span>
                    格式: <code className="text-[var(--text-primary)]">{preview.format}</code>
                  </span>
                  <span>
                    渠道:{" "}
                    <strong>
                      {CHANNEL_MAP[preview.channel || ""] || preview.channel || "--"}
                    </strong>
                  </span>
                  <span>
                    推荐模式: <code>{preview.recommended_mode || "--"}</code>
                  </span>
                </div>
                <div className="text-[var(--text-secondary)] ak-mono">
                  博士 {preview.nickname || "-"} (Lv.{preview.level ?? "-"} · UID{" "}
                  {preview.uid || "-"}) · 干员 {preview.char_count ?? 0} · 皮肤{" "}
                  {preview.skin_count ?? 0} · 编队 {preview.squad_count ?? 0} · 关卡{" "}
                  {preview.stage_count ?? 0} · 肉鸽 {preview.has_rlv2 ? "有" : "无"}
                </div>
                {preview.warnings && preview.warnings.length > 0 && (
                  <div className="text-[var(--accent-amber)] pt-1">
                    告警 ({preview.warnings.length}): {preview.warnings.slice(0, 5).join(" | ")}
                  </div>
                )}
              </div>
            )}

            {/* Import Backups Rollback Bar */}
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                  <History size={12} />
                  导入前自动备份回滚
                </span>
                <Badge tone="neutral">{backups.length} 份备份</Badge>
              </div>
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <Select
                  compact
                  mono
                  value={selectedBackup}
                  onChange={(e) => setSelectedBackup(e.target.value)}
                  className="flex-1"
                >
                  {backups.length === 0 ? (
                    <option value="">(暂无导入备份)</option>
                  ) : (
                    backups.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.id} · {fmtTime(b.created_at)} · {b.reason || "backup"}
                      </option>
                    ))
                  )}
                </Select>
                <Button variant="ghost" size="sm" onClick={() => void loadBackups()}>
                  <RefreshCw size={12} />
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={!selectedBackup}
                  loading={busy === "restore-bak"}
                  onClick={() => void handleRestoreBackup()}
                >
                  <RotateCcw size={12} />
                  回滚备份
                </Button>
              </div>
            </div>
          </div>
        </Panel>
      </div>

      {/* Operator Edit Modal */}
      <Modal
        open={Boolean(editingChar)}
        onClose={closeEditModal}
        title={`编辑干员练度 — ${editingChar?.name || ""}`}
        code={editingChar ? `${editingPlayerId || playerId} · ${editingChar.char_id}` : undefined}
        widthClass="max-w-md"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={closeEditModal}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={busy === "edit-char"}
              onClick={() => void handleConfirmCharEdit()}
            >
              保存修改
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="精英化阶段" hint="0 / 1 / 2">
            <Input
              type="number"
              mono
              min={0}
              max={2}
              value={editEvolve}
              onChange={(e) => setEditEvolve(e.target.value)}
            />
          </Field>
          <Field label="干员等级" hint="1 – 90">
            <Input
              type="number"
              mono
              min={1}
              max={90}
              value={editLevel}
              onChange={(e) => setEditLevel(e.target.value)}
            />
          </Field>
          <Field label="潜能索引" hint="0=1潜, 5=满潜">
            <Input
              type="number"
              mono
              min={0}
              max={5}
              value={editPotential}
              onChange={(e) => setEditPotential(e.target.value)}
            />
          </Field>
          <Field label="通用技能等级" hint="1 – 7">
            <Input
              type="number"
              mono
              min={1}
              max={7}
              value={editSkillLv}
              onChange={(e) => setEditSkillLv(e.target.value)}
            />
          </Field>
          <Field label="批量专精覆写" hint="默认保持原样（选择 0–3 会解锁全部技能）" className="col-span-2">
            <Select
              mono
              value={editSpec}
              onChange={(e) => setEditSpec(e.target.value)}
            >
              <option value="">保持现有专精与技能解锁（不修改）</option>
              <option value="0">全部技能设为 0 专精（批量覆写）</option>
              <option value="1">全部技能设为 专精 I（批量覆写）</option>
              <option value="2">全部技能设为 专精 II（批量覆写）</option>
              <option value="3">全部技能设为 专精 III（批量覆写）</option>
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}
