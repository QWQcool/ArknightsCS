import React, { useCallback, useEffect, useState } from "react";
import { Camera, History, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { api, fmtTime, qp } from "../api/client";
import {
  Badge,
  Button,
  EmptyState,
  Input,
  PageHeader,
  Panel,
  ToggleSwitch,
} from "../components";
import { useApp } from "../store/appStore";

interface Rlv2SnapshotItem {
  id: string;
  name: string;
  auto?: boolean;
  theme?: string;
  zone?: number;
  gold?: number;
  hope?: number;
  hp_current?: number;
  hp_max?: number;
  relic_count?: number;
  char_count?: number;
  created_at?: number;
}

export default function SnapshotsView() {
  const {
    status,
    playerId,
    refreshTick,
    getPlayerEpoch,
    isStaleEpoch,
    refreshStatus,
    toast,
  } = useApp();

  const [snapshots, setSnapshots] = useState<Rlv2SnapshotItem[]>([]);
  const [loading, setLoading] = useState<boolean>(false);
  const [snapName, setSnapName] = useState<string>("");
  const [busy, setBusy] = useState<string>("");

  const autoSlEnabled = Boolean(status?.config?.auto_sl);

  const loadSnapshots = useCallback(async () => {
    if (!playerId) return;
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setLoading(true);
    try {
      const data = await api<{ snapshots?: Rlv2SnapshotItem[] }>(
        `/api/admin/rlv2/snapshots${qp({ player_id: reqPlayer })}`,
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSnapshots(data.snapshots ?? []);
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`加载快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      if (!isStaleEpoch(reqEpoch, reqPlayer)) setLoading(false);
    }
  }, [playerId, getPlayerEpoch, isStaleEpoch, toast]);

  useEffect(() => {
    setSnapshots([]);
    void loadSnapshots();
  }, [loadSnapshots, refreshTick]);

  const handleToggleAutoSl = async (next: boolean) => {
    setBusy("auto-sl");
    try {
      await api("/api/admin/config", {
        method: "POST",
        body: { auto_sl: next },
      });
      await refreshStatus();
      toast(`自动肉鸽 SL 快照已${next ? "开启" : "关闭"}`, "ok");
    } catch (e) {
      toast(`切换自动 SL 失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleCreate = async () => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy("create");
    try {
      const res = await api<{ snapshot: { name: string } }>("/api/admin/rlv2/snapshots", {
        method: "POST",
        body: { player_id: reqPlayer, name: snapName.trim() },
      });
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      setSnapName("");
      toast(`已保存快照: ${res.snapshot.name}`, "ok");
      await loadSnapshots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`保存快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleRestore = async (snap: Rlv2SnapshotItem) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`restore-${snap.id}`);
    try {
      const res = await api<{ restored: { name: string } }>(
        `/api/admin/rlv2/snapshots/${encodeURIComponent(snap.id)}/restore`,
        {
          method: "POST",
          body: { player_id: reqPlayer },
        },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`已恢复快照: ${res.restored?.name || snap.name}`, "ok");
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`恢复快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  const handleDelete = async (snap: Rlv2SnapshotItem) => {
    const reqEpoch = getPlayerEpoch();
    const reqPlayer = playerId;
    setBusy(`del-${snap.id}`);
    try {
      await api(
        `/api/admin/rlv2/snapshots/${encodeURIComponent(snap.id)}${qp({ player_id: reqPlayer })}`,
        { method: "DELETE" },
      );
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast("快照已删除", "ok");
      await loadSnapshots();
    } catch (e) {
      if (isStaleEpoch(reqEpoch, reqPlayer)) return;
      toast(`删除快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <PageHeader
        code="04 // ROGUELIKE SAVE / LOAD SNAPSHOTS"
        title="SL 存档快照"
        subtitle="随时保存肉鸽进度并在翻车、商店刷新或分支选择前一键回档，支持自动滚动记录最近 15 个节点"
        badge={
          <Badge tone={autoSlEnabled ? "emerald" : "neutral"}>
            自动 SL: {autoSlEnabled ? "已开启" : "已关闭"}
          </Badge>
        }
        actions={
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-2 text-[12px] text-[var(--text-secondary)] cursor-pointer">
              <ToggleSwitch
                checked={autoSlEnabled}
                disabled={busy === "auto-sl"}
                onChange={(next) => void handleToggleAutoSl(next)}
                ariaLabel="自动 SL 开关"
              />
              <span>自动 SL</span>
            </label>
            <Button variant="secondary" size="sm" loading={loading} onClick={() => void loadSnapshots()}>
              <RefreshCw size={13} />
              刷新
            </Button>
          </div>
        }
      />

      <Panel
        title="肉鸽进度快照记录"
        code={`${snapshots.length} SNAPSHOTS`}
        accent="cyan"
        reticle
      >
        <div className="space-y-4">
          {/* Manual capture bar */}
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <Input
              value={snapName}
              onChange={(e) => setSnapName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleCreate();
              }}
              placeholder="输入快照备注名称（例如：5层BOSS前 / 诡意行商采购前）..."
              className="flex-1"
            />
            <Button
              variant="primary"
              chamfer
              loading={busy === "create"}
              onClick={() => void handleCreate()}
            >
              <Camera size={13} />
              保存当前进度快照
            </Button>
          </div>

          {snapshots.length === 0 ? (
            <EmptyState
              icon={<History size={24} />}
              title={loading ? "正在读取快照记录..." : "暂无快照记录"}
              description="进入集成战略对局后，点击上方按钮保存手动回档点，或开启右上角自动 SL"
            />
          ) : (
            <div className="space-y-2">
              {snapshots.map((s) => (
                <div
                  key={s.id}
                  className={`relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-3 pl-4 pr-3.5 py-3 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] hover:border-[var(--border-strong)] transition-colors`}
                >
                  <span
                    className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                      s.auto ? "bg-[var(--accent-amber)]" : "bg-[var(--accent-emerald)]"
                    }`}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {s.name}
                      </span>
                      <Badge tone={s.auto ? "amber" : "emerald"}>
                        {s.auto ? "AUTO" : "MANUAL"}
                      </Badge>
                      <Badge tone="neutral">
                        {s.theme || "--"} · Z{s.zone ?? 0}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-3 flex-wrap ak-mono text-[11px] text-[var(--text-muted)]">
                      <span>源石锭 {s.gold ?? 0}</span>
                      <span>希望 {s.hope ?? 0}</span>
                      <span>
                        生命 {s.hp_current ?? 0}/{s.hp_max ?? 0}
                      </span>
                      <span>藏品 {s.relic_count ?? 0}</span>
                      <span>干员 {s.char_count ?? 0}</span>
                      <span className="text-[var(--text-dim)]">{fmtTime(s.created_at)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      variant="cyan"
                      size="sm"
                      loading={busy === `restore-${s.id}`}
                      onClick={() => void handleRestore(s)}
                    >
                      <RotateCcw size={12} />
                      恢复进度 (SL)
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      loading={busy === `del-${s.id}`}
                      onClick={() => void handleDelete(s)}
                    >
                      <Trash2 size={12} />
                      删除
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
