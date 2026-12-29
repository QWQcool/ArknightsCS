import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  BookmarkPlus,
  Edit3,
  Package,
  Plus,
  Search,
  Sparkles,
  Ticket,
  Trash2,
} from "lucide-react";
import { api, qp } from "../api/client";
import {
  Badge,
  Button,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Panel,
  Select,
} from "../components";
import { useApp } from "../store/appStore";
import {
  ROGUE_THEMES,
  type Rlv2RelicItem,
  type Rlv2StateData,
} from "./core/rlv2Types";

interface BuiltinPreset {
  id: string;
  name: string;
  desc: string;
  relic_ids: string[];
  relics: Array<{ id: string; name: string; usage?: string }>;
}

interface CustomPreset {
  id?: string;
  preset_id?: string;
  name?: string;
  theme?: string;
  desc?: string;
  relic_ids?: string[];
  relics?: Array<string | { id: string; name?: string }>;
}

interface CatalogItem {
  id: string;
  name?: string;
  type?: string;
  usage?: string;
  desc?: string;
}

export default function RelicsView() {
  const { playerId, refreshTick, getPlayerEpoch, isStaleEpoch, toast } = useApp();

  const [theme, setTheme] = useState<string>("rogue_5");
  const themeInitializedRef = useRef<boolean>(false);

  const [rlv2, setRlv2] = useState<Rlv2StateData | null>(null);
  const [presets, setPresets] = useState<BuiltinPreset[]>([]);
  const [customPresets, setCustomPresets] = useState<CustomPreset[]>([]);

  // Custom preset creation form
  const [cpName, setCpName] = useState<string>("");
  const [cpDesc, setCpDesc] = useState<string>("");

  // Catalog search
  const [searchQ, setSearchQ] = useState<string>("");
  const [kind, setKind] = useState<string>("relic");
  const [catalogTotal, setCatalogTotal] = useState<number>(0);
  const [catalogItems, setCatalogItems] = useState<CatalogItem[]>([]);

  // Layer edit modal
  const [layerModalRelic, setLayerModalRelic] = useState<Rlv2RelicItem | null>(null);
  const [layerModalPlayerId, setLayerModalPlayerId] = useState<string>("");
  const [layerInput, setLayerInput] = useState<string>("1");

  const [busy, setBusy] = useState<string>("");

  const loadRlv2 = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    try {
      const data = await api<Rlv2StateData>(`/api/admin/rlv2/state${qp({ player_id: reqPlayer })}`);
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(data);
      if (data.active && data.theme && !themeInitializedRef.current) {
        themeInitializedRef.current = true;
        setTheme(data.theme);
      }
    } catch {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(null);
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch]);

  const loadPresetsAndCustom = useCallback(
    async (targetTheme: string) => {
      try {
        const [pData, cpData] = await Promise.all([
          api<{ presets?: BuiltinPreset[] }>(`/api/admin/rlv2/presets${qp({ theme: targetTheme })}`),
          api<{ presets?: CustomPreset[]; items?: CustomPreset[] }>(
            `/api/admin/rlv2/custom-presets${qp({ theme: targetTheme })}`,
          ),
        ]);
        setPresets(pData.presets ?? []);
        setCustomPresets(cpData.presets ?? cpData.items ?? []);
      } catch (e) {
        toast(`加载藏品套装失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [toast],
  );

  const searchCatalog = useCallback(
    async (targetTheme: string, q: string, targetKind: string) => {
      try {
        const data = await api<{ total: number; items: CatalogItem[] }>(
          `/api/admin/rlv2/catalog${qp({ theme: targetTheme, q: q.trim(), kind: targetKind, limit: 80 })}`,
        );
        setCatalogTotal(data.total ?? data.items.length);
        setCatalogItems(data.items ?? []);
      } catch (e) {
        toast(`检索藏品失败: ${e instanceof Error ? e.message : String(e)}`, "err");
      }
    },
    [toast],
  );

  useEffect(() => {
    setLayerModalRelic(null);
    setLayerModalPlayerId("");
  }, [playerId]);

  useEffect(() => {
    themeInitializedRef.current = false;
    setRlv2(null);
    void loadRlv2();
  }, [loadRlv2, refreshTick]);

  useEffect(() => {
    void loadPresetsAndCustom(theme);
  }, [theme, loadPresetsAndCustom, refreshTick]);

  // Debounced catalog search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void searchCatalog(theme, searchQ, kind);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [theme, searchQ, kind, searchCatalog, refreshTick]);

  const handleApplyBuiltinPreset = async (presetId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`preset-${presetId}`);
    try {
      const res = await api<{ added: string[]; state: Rlv2StateData }>("/api/admin/rlv2/relics", {
        method: "POST",
        body: { player_id: reqPlayer, action: "apply_preset", preset_id: presetId },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(res.state);
      toast(`套装已装备，新增 ${res.added?.length ?? 0} 件藏品`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`装备套装失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleSaveCustomPreset = async () => {
    const name = cpName.trim();
    if (!name) {
      toast("请输入自定义预设名称", "warn");
      return;
    }
    const owned = rlv2?.relics ?? [];
    const seen = new Set<string>();
    const relicIds: string[] = [];
    for (const r of owned) {
      if (r.id && !seen.has(r.id)) {
        seen.add(r.id);
        relicIds.push(r.id);
      }
    }
    if (!relicIds.length) {
      toast("当前对局尚未持有任何藏品，无法存为预设", "warn");
      return;
    }
    setBusy("save-cp");
    try {
      await api("/api/admin/rlv2/custom-presets", {
        method: "POST",
        body: { name, theme, relic_ids: relicIds, desc: cpDesc.trim() },
      });
      setCpName("");
      setCpDesc("");
      toast(`已保存自定义预设 "${name}"（${relicIds.length} 件）`, "ok");
      await loadPresetsAndCustom(theme);
    } catch (e) {
      toast(`保存自定义预设失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleApplyCustomPreset = async (presetId: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`cp-apply-${presetId}`);
    try {
      const res = await api<{ added?: string[]; state?: Rlv2StateData }>(
        `/api/admin/rlv2/custom-presets/${encodeURIComponent(presetId)}/apply`,
        {
          method: "POST",
          body: { player_id: reqPlayer },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      if (res.state) setRlv2(res.state);
      else await loadRlv2();
      toast(
        Array.isArray(res.added)
          ? `已应用自定义预设，新增 ${res.added.length} 件藏品`
          : "已应用自定义预设",
        "ok",
      );
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`应用自定义预设失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDeleteCustomPreset = async (presetId: string) => {
    setBusy(`cp-del-${presetId}`);
    try {
      await api(`/api/admin/rlv2/custom-presets/${encodeURIComponent(presetId)}`, {
        method: "DELETE",
      });
      toast("自定义预设已删除", "ok");
      await loadPresetsAndCustom(theme);
    } catch (e) {
      toast(`删除失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleAddCatalogItem = async (item: CatalogItem, addKind: "relic" | "ticket") => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`cat-${item.id}`);
    try {
      if (addKind === "ticket") {
        const res = await api<{ ticket_item_id?: string; state: Rlv2StateData }>(
          "/api/admin/rlv2/tickets",
          {
            method: "POST",
            body: {
              player_id: reqPlayer,
              action: "grant",
              ticket_id: item.id,
              count: 1,
              free: true,
              push_pending: true,
            },
          },
        );
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        setRlv2(res.state);
        toast(`已发放招募券 ${res.ticket_item_id || item.id}`, "ok");
      } else {
        const res = await api<{ state: Rlv2StateData }>("/api/admin/rlv2/relics", {
          method: "POST",
          body: { player_id: reqPlayer, action: "add", relic_id: item.id, count: 1 },
        });
        if (isStaleEpoch(reqEpoch, reqPlayer)) return;
        setRlv2(res.state);
        toast(`已添加藏品 ${item.name || item.id}`, "ok");
      }
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`添加失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleRemoveOwnedRelic = async (relicIndex: string) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`rm-${relicIndex}`);
    try {
      const res = await api<{ state: Rlv2StateData }>("/api/admin/rlv2/relics", {
        method: "POST",
        body: { player_id: reqPlayer, action: "remove", relic_id: relicIndex },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(res.state);
      toast(`已移除藏品 ${relicIndex}`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`移除失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const closeLayerModal = () => {
    setLayerModalRelic(null);
    setLayerModalPlayerId("");
  };

  const handleConfirmLayerEdit = async () => {
    if (!layerModalRelic) return;
    if (!layerModalPlayerId || layerModalPlayerId !== playerId) {
      closeLayerModal();
      toast("当前玩家存档已切换，已取消本次藏品层数修改", "warn");
      return;
    }
    const layer = Number.parseInt(layerInput, 10);
    if (Number.isNaN(layer) || layer < 1) {
      toast("层数必须为不小于 1 的整数", "warn");
      return;
    }
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = layerModalPlayerId;
    const targetKey = layerModalRelic.index || layerModalRelic.id;
    setBusy("set-layer");
    try {
      const res = await api<{ state: Rlv2StateData }>("/api/admin/rlv2/relics", {
        method: "POST",
        body: { player_id: reqPlayer, action: "set_layer", relic_id: targetKey, layer },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setRlv2(res.state);
      closeLayerModal();
      toast(`已将 ${layerModalRelic.name || targetKey} 设为 ${layer} 层`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`修改层数失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const ownedRelics = rlv2?.relics ?? [];

  return (
    <div className="space-y-4">
      <PageHeader
        code="03 // RELIC ENCYCLOPEDIA & PRESETS"
        title="藏品百科与套装"
        subtitle="一键装备主题强力套装、保存自定义流派预设、模糊搜索藏品与招募券并精确调控已持有层数"
        actions={
          <div className="flex items-center gap-2">
            <span className="text-[11.5px] text-[var(--text-muted)]">主题库</span>
            <Select
              compact
              mono
              value={theme}
              onChange={(e) => setTheme(e.target.value)}
              className="!w-56"
            >
              {ROGUE_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.id} · {t.name}
                </option>
              ))}
            </Select>
          </div>
        }
      />

      {/* Built-in Theme Presets */}
      <Panel title="一键主题强力套装" code={theme.toUpperCase()} accent="yellow">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-2.5">
          {presets.map((p) => (
            <div
              key={p.id}
              className="flex flex-col justify-between gap-2.5 p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] hover:border-[var(--border-strong)] transition-colors"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[13px] font-bold text-[var(--text-primary)] m-0 truncate">
                    {p.name}
                  </h3>
                  <Badge tone="neutral">{p.relic_ids.length} 件</Badge>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] m-0 leading-snug">{p.desc}</p>
                <div className="flex flex-wrap gap-1 pt-1">
                  {(p.relics ?? []).slice(0, 6).map((r) => (
                    <span
                      key={r.id}
                      title={r.usage || r.id}
                      className="px-1.5 py-0.5 text-[10.5px] bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[var(--text-secondary)] rounded-[2px]"
                    >
                      {r.name}
                    </span>
                  ))}
                  {(p.relics?.length ?? 0) > 6 && (
                    <span className="ak-mono text-[10px] text-[var(--text-dim)] px-1 py-0.5">
                      +{p.relics.length - 6}
                    </span>
                  )}
                </div>
              </div>
              <Button
                variant="secondary"
                size="xs"
                loading={busy === `preset-${p.id}`}
                onClick={() => void handleApplyBuiltinPreset(p.id)}
                className="w-full"
              >
                <Sparkles size={12} />
                一键装备 ({p.relic_ids.length} 件)
              </Button>
            </div>
          ))}
        </div>
      </Panel>

      {/* Custom Relic Presets CRUD */}
      <Panel
        title="我的自定义藏品预设"
        code="CUSTOM PRESETS"
        actions={<Badge tone="emerald">{customPresets.length} 套</Badge>}
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
            <Input
              compact
              className="md:col-span-4"
              value={cpName}
              onChange={(e) => setCpName(e.target.value)}
              placeholder="输入预设名称（例如：国王攻速流）"
            />
            <Input
              compact
              className="md:col-span-5"
              value={cpDesc}
              onChange={(e) => setCpDesc(e.target.value)}
              placeholder="备注说明（可选）"
            />
            <Button
              variant="primary"
              size="sm"
              loading={busy === "save-cp"}
              onClick={() => void handleSaveCustomPreset()}
              className="md:col-span-3"
            >
              <BookmarkPlus size={13} />
              保存当前持有为预设
            </Button>
          </div>

          {customPresets.length === 0 ? (
            <div className="text-center py-4 text-[12px] text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-[2px]">
              当前主题暂无自定义藏品预设
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
              {customPresets.map((cp) => {
                const pid = cp.id || cp.preset_id || "";
                const rids = cp.relic_ids ?? [];
                const previewItems = (cp.relics ?? rids).slice(0, 8);
                return (
                  <div
                    key={pid}
                    className="flex flex-col justify-between gap-2.5 p-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px]"
                  >
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[var(--text-primary)] truncate">
                          {cp.name || pid}
                        </span>
                        <Badge tone="neutral">{rids.length} 件</Badge>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] m-0 truncate">
                        {cp.desc || `${rids.length} 件藏品组合`}
                      </p>
                      <div className="flex flex-wrap gap-1">
                        {previewItems.map((r, idx) => (
                          <span
                            key={`${pid}-${idx}`}
                            className="px-1.5 py-0.5 text-[10px] ak-mono bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[var(--text-secondary)] rounded-[2px]"
                          >
                            {typeof r === "string" ? r : r.name || r.id}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        variant="cyan"
                        size="xs"
                        loading={busy === `cp-apply-${pid}`}
                        onClick={() => void handleApplyCustomPreset(pid)}
                        className="flex-1"
                      >
                        应用
                      </Button>
                      <Button
                        variant="danger"
                        size="xs"
                        loading={busy === `cp-del-${pid}`}
                        onClick={() => void handleDeleteCustomPreset(pid)}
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

      {/* Catalog Search + Owned Relics */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        <Panel
          title="中文藏品与道具检索库"
          code="CATALOG"
          className="xl:col-span-7"
          actions={
            <Badge tone="neutral">
              {catalogTotal} 条匹配（显示 {catalogItems.length}）
            </Badge>
          }
        >
          <div className="space-y-3">
            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search
                  size={13}
                  className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-dim)] pointer-events-none"
                />
                <Input
                  compact
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="输入中文名、效果关键词或 ID（如：国王、金酒、攻速）..."
                  className="pl-8"
                />
              </div>
              <Select
                compact
                value={kind}
                onChange={(e) => setKind(e.target.value)}
                className="!w-36 shrink-0"
              >
                <option value="relic">仅藏品</option>
                <option value="ticket">招募券</option>
                <option value="capsule">道具/机制物</option>
                <option value="all">全部类型</option>
              </Select>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => void searchCatalog(theme, searchQ, kind)}
              >
                搜索
              </Button>
            </div>

            {catalogItems.length === 0 ? (
              <EmptyState icon={<Package size={20} />} title="未找到匹配的藏品或道具" />
            ) : (
              <div className="space-y-1.5 max-h-[460px] overflow-y-auto ak-scroll pr-1">
                {catalogItems.map((it) => {
                  const itemType = String(it.type || "").toUpperCase();
                  const isRelic = itemType === "RELIC" || (!itemType && kind === "relic");
                  const isTicket =
                    itemType === "RECRUIT_TICKET" ||
                    (!itemType && (kind === "ticket" || kind === "tickets"));

                  return (
                    <div
                      key={it.id}
                      className="flex items-center justify-between gap-3 px-3 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px] hover:border-[var(--border-strong)] transition-colors"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                            {it.name || it.id}
                          </span>
                          <Badge tone={isTicket ? "amber" : isRelic ? "cyan" : "neutral"}>
                            {it.type || "ITEM"}
                          </Badge>
                          <span className="ak-mono text-[10.5px] text-[var(--text-dim)]">{it.id}</span>
                        </div>
                        {(it.usage || it.desc) && (
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5 leading-snug line-clamp-2">
                            {it.usage || it.desc}
                          </div>
                        )}
                      </div>
                      <div className="shrink-0">
                        {isRelic ? (
                          <Button
                            variant="cyan"
                            size="xs"
                            loading={busy === `cat-${it.id}`}
                            onClick={() => void handleAddCatalogItem(it, "relic")}
                          >
                            <Plus size={12} />
                            添加
                          </Button>
                        ) : isTicket ? (
                          <Button
                            variant="primary"
                            size="xs"
                            loading={busy === `cat-${it.id}`}
                            onClick={() => void handleAddCatalogItem(it, "ticket")}
                          >
                            <Ticket size={12} />
                            发放招募券
                          </Button>
                        ) : (
                          <Button
                            variant="ghost"
                            size="xs"
                            disabled
                            title={`类型 ${itemType || kind} 暂不支持直接注入`}
                          >
                            暂不支持
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Panel>

        <Panel
          title="当前已持有藏品"
          code="INVENTORY"
          className="xl:col-span-5"
          actions={<Badge tone="yellow">{ownedRelics.length} 件</Badge>}
        >
          {ownedRelics.length === 0 ? (
            <EmptyState
              icon={<Package size={20} />}
              title="当前对局尚未持有藏品"
              description="从左侧检索库添加藏品或点击上方主题套装一键装备"
            />
          ) : (
            <div className="space-y-1.5 max-h-[505px] overflow-y-auto ak-scroll pr-1">
              {ownedRelics.map((r) => (
                <div
                  key={r.index}
                  className="flex items-center justify-between gap-2.5 px-3 py-2 bg-[var(--bg-elevated)] border border-[var(--border-subtle)] rounded-[2px] hover:border-[var(--border-strong)]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-[12.5px] font-semibold text-[var(--text-primary)] truncate">
                        {r.name || r.id}
                      </span>
                      <Badge tone="yellow">x{r.layer}</Badge>
                      <span className="ak-mono text-[10px] text-[var(--text-dim)]">{r.index}</span>
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] mt-0.5 truncate">
                      {r.usage || r.id}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        setLayerModalRelic(r);
                        setLayerModalPlayerId(playerId);
                        setLayerInput(String(r.layer || 1));
                      }}
                    >
                      <Edit3 size={11} />
                      层数
                    </Button>
                    <Button
                      variant="danger"
                      size="xs"
                      loading={busy === `rm-${r.index}`}
                      onClick={() => void handleRemoveOwnedRelic(r.index)}
                    >
                      <Trash2 size={11} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      {/* Layer Edit Modal */}
      <Modal
        open={Boolean(layerModalRelic)}
        onClose={closeLayerModal}
        title={`设置藏品层数 — ${layerModalRelic?.name || layerModalRelic?.id || ""}`}
        code={layerModalRelic ? `${layerModalPlayerId || playerId} · ${layerModalRelic.index}` : undefined}
        widthClass="max-w-sm"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={closeLayerModal}>
              取消
            </Button>
            <Button
              variant="primary"
              size="sm"
              loading={busy === "set-layer"}
              onClick={() => void handleConfirmLayerEdit()}
            >
              确认写入
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="目标叠加层数 / 数量" hint=">= 1" htmlFor="relic-layer-input">
            <Input
              id="relic-layer-input"
              type="number"
              mono
              min={1}
              value={layerInput}
              onChange={(e) => setLayerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleConfirmLayerEdit();
              }}
            />
          </Field>
          <div className="flex items-center gap-1.5 flex-wrap">
            {[1, 5, 10, 50, 99].map((v) => (
              <Button
                key={v}
                variant="secondary"
                size="xs"
                onClick={() => setLayerInput(String(v))}
              >
                x{v}
              </Button>
            ))}
          </div>
        </div>
      </Modal>
    </div>
  );
}
