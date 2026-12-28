import React from "react";
import {
  ChevronLeft,
  ChevronRight,
  Moon,
  RefreshCw,
  Search,
  Sliders,
  Sun,
} from "lucide-react";
import { useApp } from "../store/appStore";
import { NAV_GROUPS, NAV_GROUP_MAP, NAV_ITEMS, NAV_ITEM_MAP } from "./navConfig";
import { CommandPalette } from "./CommandPalette";
import { ToastContainer } from "./ToastContainer";

export interface AppShellProps {
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({ children }) => {
  const {
    theme,
    setTheme,
    activeView,
    setActiveView,
    status,
    statusLoading,
    players,
    playerId,
    setPlayerId,
    triggerRefreshAll,
    dirtyViews,
    sidebarCollapsed,
    setSidebarCollapsed,
    setPaletteOpen,
  } = useApp();

  const currentNav = NAV_ITEM_MAP[activeView];
  const currentGroup = NAV_GROUP_MAP[currentNav.group];
  const trainerCount = status?.trainer_enabled_count ?? 0;

  return (
    <div
      className="h-screen w-screen flex overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]"
      data-active-view={activeView}
    >
      {/* Left Collapsible Tactical Sidebar */}
      <aside
        className={`shrink-0 h-full flex flex-col bg-[var(--bg-rail)] border-r border-[var(--border-default)] transition-[width] duration-150 select-none z-20 ${
          sidebarCollapsed ? "w-[64px]" : "w-[236px]"
        }`}
        aria-label="主导航栏"
      >
        {/* Brand Block (52px aligned with topbar) */}
        <div className="h-[52px] shrink-0 flex items-center gap-2.5 px-3 border-b border-[var(--border-default)] relative">
          <button
            type="button"
            onClick={() => setActiveView("overview")}
            className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
            title="RHODES ISLAND // ArknightsCS PRTS Console"
          >
            <div className="w-8 h-8 shrink-0 flex items-center justify-center bg-[var(--active-bg)] border border-[var(--border-strong)] ak-chamfer-sm text-[var(--accent-yellow)] endfield:bg-[#0e1116] endfield:border-[#0e1116]">
              <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
                <polygon points="12,2 21,7 21,17 12,22 3,17 3,7" />
                <polygon points="12,6.4 16.8,9.2 16.8,14.8 12,17.6 7.2,14.8 7.2,9.2" opacity="0.45" />
                <polygon points="12,9.4 14.6,12 12,14.6 9.4,12" fill="currentColor" stroke="none" />
              </svg>
            </div>
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="ak-mono text-[12.5px] font-bold tracking-[0.06em] leading-none text-[var(--text-primary)] truncate">
                  PRTS<span className="text-[var(--text-dim)] mx-1">//</span>AK
                  <span className="text-[var(--accent-cyan)]">CS</span>
                </div>
                <div className="ak-mono text-[9.5px] tracking-[0.14em] text-[var(--text-dim)] mt-1 truncate">
                  RHODES TERMINAL
                </div>
              </div>
            )}
          </button>
          <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-gradient-to-r from-[var(--accent-yellow)] via-[var(--accent-yellow)]/25 to-transparent opacity-70" />
        </div>

        {/* Navigation Groups (All 16 direct routes visible cleanly!) */}
        <nav className="flex-1 overflow-y-auto ak-scroll py-2 px-2 flex flex-col gap-2.5">
          {NAV_GROUPS.map((group) => {
            const items = NAV_ITEMS.filter((item) => item.group === group.id);
            return (
              <div key={group.id} className="flex flex-col gap-0.5">
                {!sidebarCollapsed ? (
                  <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
                    <span className="ak-mono text-[9.5px] font-semibold tracking-[0.16em] uppercase text-[var(--text-dim)]">
                      {group.code} // {group.label}
                    </span>
                  </div>
                ) : (
                  <div className="h-[1px] bg-[var(--border-subtle)] mx-2 my-1" />
                )}

                {items.map((item) => {
                  const active = activeView === item.id;
                  const dirty = dirtyViews.has(item.id);
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-nav={item.id}
                      aria-current={active ? "page" : undefined}
                      title={sidebarCollapsed ? `${item.code} ${item.label}` : item.description}
                      onClick={() => setActiveView(item.id)}
                      className={`group relative w-full flex items-center rounded-[2px] transition-colors cursor-pointer ${
                        sidebarCollapsed ? "justify-center h-[32px] px-0" : "gap-2 h-[30px] px-2.5"
                      } ${
                        active
                          ? "bg-[var(--active-bg)] text-[var(--active-text)] font-semibold"
                          : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {active && (
                        <span className="absolute left-0 top-0.5 bottom-0.5 w-[3px] bg-[var(--active-bar)]" />
                      )}
                      <Icon
                        size={14}
                        className={`shrink-0 ${
                          active
                            ? "text-[var(--active-sub)]"
                            : "text-[var(--text-muted)] group-hover:text-[var(--text-primary)]"
                        }`}
                      />
                      {!sidebarCollapsed && (
                        <>
                          <span className="text-[12px] truncate flex-1 text-left leading-none">
                            {item.label}
                          </span>
                          {dirty ? (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-[var(--accent-amber)] shrink-0"
                              title="有未保存修改"
                            />
                          ) : (
                            <span
                              className={`ak-mono text-[9.5px] shrink-0 ${
                                active
                                  ? "text-[var(--active-sub)] font-bold"
                                  : "text-[var(--text-dim)] opacity-70"
                              }`}
                            >
                              {item.code}
                            </span>
                          )}
                        </>
                      )}
                      {sidebarCollapsed && dirty && (
                        <span className="absolute top-1 right-1.5 w-1.5 h-1.5 rounded-full bg-[var(--accent-amber)]" />
                      )}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </nav>

        {/* Sidebar Collapse Footer */}
        <div className="h-[38px] shrink-0 border-t border-[var(--border-default)] px-2 flex items-center justify-between">
          {!sidebarCollapsed && (
            <span className="ak-mono text-[9.5px] tracking-[0.14em] text-[var(--text-dim)] px-1 truncate">
              OFFLINE // LOCALHOST
            </span>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            title={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
            aria-label={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
            className={`p-1.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[2px] cursor-pointer ${
              sidebarCollapsed ? "mx-auto" : ""
            }`}
          >
            {sidebarCollapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
          </button>
        </div>
      </aside>

      {/* Main Column: 52px Top Command Bar + Viewport */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* 52px Top Command Bar */}
        <header className="h-[52px] shrink-0 flex items-center justify-between gap-3 px-4 bg-[var(--bg-rail)] border-b border-[var(--border-default)] z-10">
          {/* Breadcrumb */}
          <div className="flex items-center gap-2 min-w-0">
            <span className="ak-mono text-[10px] font-semibold tracking-[0.14em] uppercase px-1.5 py-0.5 bg-[var(--bg-elevated)] border border-[var(--border-default)] text-[var(--text-muted)] rounded-[2px] shrink-0">
              {currentGroup.code} {currentGroup.label}
            </span>
            <span className="ak-mono text-[var(--text-dim)] text-[11px] shrink-0">/</span>
            <span className="text-[13px] font-semibold text-[var(--text-primary)] whitespace-nowrap shrink-0">
              {currentNav.label}
            </span>
            <span className="ak-mono text-[10px] tracking-[0.12em] uppercase text-[var(--text-dim)] hidden 2xl:inline truncate">
              // {currentNav.enLabel}
            </span>
          </div>

          {/* Right Command Controls */}
          <div className="flex items-center gap-2 shrink-0">
            {/* Ctrl+K Command Palette Trigger */}
            <button
              type="button"
              data-testid="cmd-palette-trigger"
              onClick={() => setPaletteOpen(true)}
              className="hidden md:inline-flex items-center gap-2 h-7 px-2.5 bg-[var(--bg-inset)] border border-[var(--border-default)] hover:border-[var(--border-strong)] rounded-[2px] text-[11.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors cursor-pointer"
              title="打开快捷指令面板 (Ctrl+K)"
            >
              <Search size={12} />
              <span className="hidden lg:inline">搜索工作台 / 快捷 GM</span>
              <kbd className="ak-mono text-[10px] px-1 py-0.2 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[1px] text-[var(--text-secondary)]">
                Ctrl+K
              </kbd>
            </button>

            {/* Compact Live Telemetry Pills */}
            <div className="hidden xl:flex items-center gap-1.5">
              <span
                id="pill-game-port"
                className="ak-mono inline-flex items-center gap-1.5 h-7 px-2 text-[10.5px] bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] text-[var(--text-secondary)]"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-emerald)] ak-pulse-dot" />
                GAME :{status?.game_port ?? 8443}
              </span>
              <span
                id="pill-admin-port"
                className="ak-mono inline-flex items-center h-7 px-2 text-[10.5px] bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] text-[var(--accent-cyan)]"
              >
                ADMIN :{status?.admin_port ?? 8444}
              </span>
            </div>

            {/* Active Cheats Indicator (Clickable -> Trainer) */}
            <button
              type="button"
              id="pill-trainer-cnt"
              onClick={() => setActiveView("trainer")}
              title="点击跳转到战斗修改器"
              className={`ak-mono inline-flex items-center gap-1.5 h-7 px-2 text-[10.5px] rounded-[2px] border transition-colors cursor-pointer ${
                trainerCount > 0
                  ? "bg-[var(--accent-yellow-soft)] border-[var(--accent-yellow-border)] text-[var(--accent-yellow)] endfield:bg-[#0e1116] endfield:text-[#ffe600] endfield:border-[#0e1116] font-semibold"
                  : "bg-[var(--bg-elevated)] border-[var(--border-default)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Sliders size={11} />
              <span>修改器 {trainerCount}</span>
            </button>

            {/* Player Selector + Refresh */}
            <div className="flex items-center gap-1 bg-[var(--bg-elevated)] border border-[var(--border-default)] rounded-[2px] pl-2 pr-1 h-7">
              <span className="ak-mono text-[9.5px] uppercase tracking-wider text-[var(--text-dim)] hidden sm:inline">
                UID
              </span>
              <select
                id="player-select"
                data-testid="player-select"
                aria-label="切换玩家存档"
                value={playerId}
                onChange={(e) => setPlayerId(e.target.value)}
                className="bg-transparent border-none outline-none ak-mono text-[11.5px] text-[var(--text-primary)] max-w-[148px] cursor-pointer pr-1"
              >
                {(players.length > 0 ? players : [playerId || "default"]).map((pid) => (
                  <option key={pid} value={pid} className="bg-[var(--bg-panel)] text-[var(--text-primary)]">
                    {pid}
                  </option>
                ))}
              </select>
              <button
                type="button"
                id="btn-refresh-all"
                data-testid="btn-refresh-all"
                onClick={() => void triggerRefreshAll()}
                title="刷新全部状态与当前视图"
                aria-label="刷新状态"
                className="p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] rounded-[1px] cursor-pointer"
              >
                <RefreshCw size={12} className={statusLoading ? "animate-spin" : ""} />
              </button>
            </div>

            {/* Dual Theme Switch: PRTS 暗黑 / 终末地冷白 */}
            <div
              data-testid="theme-toggle"
              className="inline-flex items-center bg-[var(--bg-inset)] border border-[var(--border-default)] rounded-[2px] p-0.5 h-7"
              role="group"
              aria-label="主题切换"
            >
              <button
                type="button"
                data-theme-btn="prts-dark"
                onClick={() => setTheme("prts-dark")}
                title="罗德岛 PRTS 暗黑主题"
                className={`inline-flex items-center gap-1 px-2 h-full rounded-[1px] text-[11px] transition-colors cursor-pointer ${
                  theme === "prts-dark"
                    ? "bg-[var(--accent-yellow)] text-[#090a0d] font-semibold"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Moon size={11} />
                <span className="hidden sm:inline">PRTS</span>
              </button>
              <button
                type="button"
                data-theme-btn="endfield-light"
                onClick={() => setTheme("endfield-light")}
                title="终末地冷白工业主题"
                className={`inline-flex items-center gap-1 px-2 h-full rounded-[1px] text-[11px] transition-colors cursor-pointer ${
                  theme === "endfield-light"
                    ? "bg-[#0e1116] text-white font-semibold shadow-[inset_0_-2px_0_#ffe600]"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Sun size={11} />
                <span className="hidden sm:inline">终末地</span>
              </button>
            </div>
          </div>
        </header>

        {/* Main Content Viewport */}
        <main
          className={`flex-1 min-h-0 overflow-y-auto ak-scroll ak-dot-grid ${
            currentNav.workbench ? "p-3" : "p-4 md:p-5"
          }`}
        >
          <div className={currentNav.workbench ? "h-full min-h-0 w-full" : "max-w-[1440px] mx-auto"}>
            {children}
          </div>
        </main>
      </div>

      <CommandPalette />
      <ToastContainer />
    </div>
  );
};
