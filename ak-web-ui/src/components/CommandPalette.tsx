import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, Moon, RefreshCw, Search, Sun, Zap } from "lucide-react";
import { api } from "../api/client";
import { useApp } from "../store/appStore";
import { NAV_GROUP_MAP, NAV_ITEMS } from "./navConfig";
import { useOverlayDialog } from "./Primitives";

interface PaletteEntry {
  id: string;
  category: "NAV" | "ACTION";
  code: string;
  label: string;
  sub: string;
  keywords: string;
  run: () => void | Promise<void>;
}

export const CommandPalette: React.FC = () => {
  const {
    paletteOpen,
    setPaletteOpen,
    setActiveView,
    theme,
    toggleTheme,
    playerId,
    toast,
    triggerRefreshAll,
  } = useApp();

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const closePalette = useCallback(() => setPaletteOpen(false), [setPaletteOpen]);
  useOverlayDialog(paletteOpen, dialogRef, closePalette, false);

  const entries = useMemo<PaletteEntry[]>(() => {
    const navEntries: PaletteEntry[] = NAV_ITEMS.map((item) => {
      const grp = NAV_GROUP_MAP[item.group];
      return {
        id: `nav-${item.id}`,
        category: "NAV",
        code: item.code,
        label: item.label,
        sub: `${grp.label} · ${item.enLabel}`,
        keywords: `${item.label} ${item.shortLabel} ${item.enLabel} ${item.description} ${item.keywords.join(" ")}`.toLowerCase(),
        run: () => {
          setActiveView(item.id);
        },
      };
    });

    const quickActions: PaletteEntry[] = [
      {
        id: "act-theme",
        category: "ACTION",
        code: "UI",
        label: theme === "prts-dark" ? "切换至终末地冷白主题 (Endfield Light)" : "切换至罗德岛 PRTS 暗黑主题 (PRTS Dark)",
        sub: "即时切换明暗工业主题并持久化",
        keywords: "theme 主题 暗黑 冷白 终末地 endfield prts dark light",
        run: () => {
          toggleTheme();
        },
      },
      {
        id: "act-refresh",
        category: "ACTION",
        code: "SYNC",
        label: "刷新全局状态与当前页面数据",
        sub: "重新拉取 /api/admin/status 并刷新当前视图",
        keywords: "refresh reload 刷新 同步 状态",
        run: async () => {
          await triggerRefreshAll();
          toast("已刷新全局状态", "info");
        },
      },
      {
        id: "act-rich",
        category: "ACTION",
        code: "GM",
        label: "肉鸽快捷：源石锭 999 + 希望 99",
        sub: "写入当前玩家的集成战略对局",
        keywords: "gold hope 源石锭 希望 肉鸽 快捷 rich",
        run: async () => {
          try {
            await api("/api/admin/rlv2/property", {
              method: "POST",
              body: { player_id: playerId, gold: 999, hope: 99 },
            });
            toast("已设置源石锭 999 / 希望 99", "ok");
            await triggerRefreshAll();
          } catch (e) {
            toast(`操作失败: ${e instanceof Error ? e.message : String(e)}`, "err");
          }
        },
      },
      {
        id: "act-snapshot",
        category: "ACTION",
        code: "SL",
        label: "肉鸽快捷：立即保存手动 SL 快照",
        sub: "为当前玩家保存即时肉鸽回档点",
        keywords: "sl snapshot 快照 保存 备份",
        run: async () => {
          try {
            await api("/api/admin/rlv2/snapshots", {
              method: "POST",
              body: { player_id: playerId, name: "快捷命令快照" },
            });
            toast("已保存手动 SL 快照", "ok");
          } catch (e) {
            toast(`保存快照失败: ${e instanceof Error ? e.message : String(e)}`, "err");
          }
        },
      },
      {
        id: "act-currencies",
        category: "ACTION",
        code: "GM",
        label: "发放无限抽卡与养成货币",
        sub: "合成玉 999,999 · 寻访凭证 999 · 源石 9,999 · 龙门币 99,999,999",
        keywords: "currency 货币 合成玉 龙门币 抽卡 源石",
        run: async () => {
          try {
            await api("/api/admin/player/currencies", {
              method: "POST",
              body: {
                player_id: playerId,
                diamond_shard: 999999,
                gacha_ticket: 999,
                ten_gacha_ticket: 99,
                android_diamond: 9999,
                gold: 99999999,
              },
            });
            toast("已发放无限抽卡与养成货币", "ok");
          } catch (e) {
            toast(`发放失败: ${e instanceof Error ? e.message : String(e)}`, "err");
          }
        },
      },
      {
        id: "act-unlock-stages",
        category: "ACTION",
        code: "GM",
        label: "全关卡三星解锁",
        sub: "解锁当前玩家全部主线/活动/突袭关卡",
        keywords: "unlock stage 关卡 解锁 三星",
        run: async () => {
          try {
            const res = await api<{ unlocked_count?: number; count?: number }>(
              "/api/admin/player/unlock-stages",
              { method: "POST", body: { player_id: playerId, prefix: "" } },
            );
            const cnt = res.unlocked_count ?? res.count;
            toast(cnt != null ? `已全关卡三星解锁（共 ${cnt} 关）` : "已执行全关卡三星解锁", "ok");
          } catch (e) {
            toast(`解锁失败: ${e instanceof Error ? e.message : String(e)}`, "err");
          }
        },
      },
    ];

    return [...navEntries, ...quickActions];
  }, [theme, playerId, setActiveView, toggleTheme, triggerRefreshAll, toast]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    const terms = q.split(/\s+/).filter(Boolean);
    return entries.filter((e) => terms.every((t) => e.keywords.includes(t) || e.label.toLowerCase().includes(t)));
  }, [entries, query]);

  useEffect(() => {
    if (paletteOpen) {
      setQuery("");
      setSelectedIdx(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [paletteOpen]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  const executeEntry = (entry?: PaletteEntry) => {
    if (!entry) return;
    setPaletteOpen(false);
    void entry.run();
  };

  if (!paletteOpen) return null;

  const isImeComposing = (e: React.KeyboardEvent) =>
    Boolean(e.nativeEvent.isComposing || e.keyCode === 229);

  const moveSelection = (delta: number, focusButton = false) => {
    if (!filtered.length) return;
    setSelectedIdx((prev) => {
      const next = (prev + delta + filtered.length) % filtered.length;
      if (focusButton) {
        window.requestAnimationFrame(() => itemRefs.current[next]?.focus());
      } else {
        itemRefs.current[next]?.scrollIntoView({ block: "nearest" });
      }
      return next;
    });
  };

  const content = (
    <div
      className="fixed inset-0 z-[65] flex items-start justify-center pt-[11vh] px-4 bg-[var(--bg-overlay)] backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setPaletteOpen(false);
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="快捷指令面板"
        tabIndex={-1}
        className="ak-panel ak-reticle w-full max-w-[580px] overflow-hidden shadow-2xl outline-none"
      >
        <div className="flex items-center gap-2.5 px-3.5 h-11 border-b border-[var(--border-default)] bg-[var(--bg-elevated)]">
          <Search size={15} className="text-[var(--accent-cyan)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isImeComposing(e)) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                moveSelection(1, false);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                moveSelection(-1, false);
              } else if (e.key === "Enter") {
                e.preventDefault();
                executeEntry(filtered[selectedIdx]);
              }
            }}
            placeholder="跳转全部 16 个工作台，或执行快捷 GM 指令..."
            className="flex-1 bg-transparent border-none outline-none text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-dim)]"
          />
          <kbd className="ak-mono text-[10px] px-1.5 py-0.5 bg-[var(--bg-canvas)] border border-[var(--border-default)] text-[var(--text-muted)] rounded-[2px]">
            ESC
          </kbd>
        </div>

        <div className="max-h-[380px] overflow-y-auto ak-scroll p-1.5">
          {filtered.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-[var(--text-muted)]">
              未找到匹配工作台或指令
            </div>
          ) : (
            filtered.map((entry, idx) => {
              const active = idx === selectedIdx;
              const isAction = entry.category === "ACTION";
              return (
                <button
                  key={entry.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  onMouseEnter={() => setSelectedIdx(idx)}
                  onFocus={() => setSelectedIdx(idx)}
                  onKeyDown={(e) => {
                    if (isImeComposing(e)) return;
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      moveSelection(1, true);
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      moveSelection(-1, true);
                    }
                  }}
                  onClick={() => executeEntry(entry)}
                  className={`w-full flex items-center gap-3 px-2.5 py-2 text-left rounded-[2px] transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--active-bg)] text-[var(--active-text)] shadow-[inset_3px_0_0_var(--active-bar)]"
                      : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <span
                    className={`ak-mono text-[10px] w-9 text-center py-0.5 rounded-[1px] shrink-0 ${
                      active
                        ? "bg-[var(--active-bar)] text-[var(--accent-yellow-ink)] font-bold"
                        : isAction
                          ? "bg-[var(--accent-cyan-soft)] text-[var(--accent-cyan)]"
                          : "bg-[var(--bg-inset)] text-[var(--text-muted)]"
                    }`}
                  >
                    {entry.code}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-[12.5px] font-medium truncate flex items-center gap-1.5">
                      {isAction &&
                        (entry.id === "act-theme" ? (
                          theme === "prts-dark" ? <Sun size={12} /> : <Moon size={12} />
                        ) : entry.id === "act-refresh" ? (
                          <RefreshCw size={12} />
                        ) : (
                          <Zap size={12} />
                        ))}
                      <span className="truncate">{entry.label}</span>
                    </div>
                    <div
                      className={`text-[11px] truncate ${
                        active ? "opacity-75" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {entry.sub}
                    </div>
                  </div>
                  {active && <ArrowRight size={13} className="shrink-0 opacity-80" />}
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between px-3.5 py-1.5 border-t border-[var(--border-subtle)] bg-[var(--bg-elevated)]/60 ak-mono text-[10px] text-[var(--text-dim)]">
          <span>PRTS COMMAND PALETTE // ↑↓ 选择 · ENTER 执行</span>
          <span>16 WORKBENCHES + QUICK GM</span>
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" ? createPortal(content, document.body) : content;
};
