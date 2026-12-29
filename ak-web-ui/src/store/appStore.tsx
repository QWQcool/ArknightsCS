import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import type { AdminStatus, ThemeMode, ToastItem, ToastKind, ViewId } from "../types/api";

const THEME_STORAGE_KEY = "ak_webgm_theme";
const SIDEBAR_STORAGE_KEY = "ak_webgm_sidebar_collapsed";

const VALID_VIEWS: ReadonlySet<string> = new Set<ViewId>([
  "overview",
  "rlv2-build",
  "relics",
  "snapshots",
  "special-ops",
  "trainer",
  "mod-sandbox",
  "box-save",
  "gacha-sandbox",
  "slots-illusts",
  "studio-level",
  "studio-map",
  "studio-story",
  "studio-char",
  "studio-bundle",
  "studio-reports",
]);

function readInitialTheme(): ThemeMode {
  try {
    const attr = document.documentElement.getAttribute("data-theme");
    if (attr === "prts-dark" || attr === "endfield-light") return attr;
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === "prts-dark" || saved === "endfield-light") return saved;
  } catch {
    // Ignore storage errors in restricted contexts
  }
  return "prts-dark";
}

function readInitialView(): ViewId {
  try {
    const hash = window.location.hash.replace(/^#\/?/, "").trim();
    if (hash && VALID_VIEWS.has(hash)) return hash as ViewId;
    const sp = new URLSearchParams(window.location.search);
    const qv = sp.get("view");
    if (qv && VALID_VIEWS.has(qv)) return qv as ViewId;
  } catch {
    // Ignore
  }
  return "overview";
}

function readInitialSidebarCollapsed(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export interface AppContextValue {
  theme: ThemeMode;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;

  activeView: ViewId;
  setActiveView: (view: ViewId, opts?: { force?: boolean }) => boolean;

  status: AdminStatus | null;
  statusLoading: boolean;
  statusError: string | null;

  players: string[];
  playerId: string;
  setPlayerId: (id: string) => void;
  playerEpoch: number;
  getPlayerEpoch: () => number;
  isStaleEpoch: (reqEpoch: number, reqPlayerId?: string) => boolean;

  refreshStatus: () => Promise<AdminStatus | null>;
  refreshTick: number;
  triggerRefreshAll: () => Promise<void>;

  toasts: ToastItem[];
  toast: (msg: string, kind?: ToastKind) => void;
  dismissToast: (id: number) => void;

  dirtyViews: ReadonlySet<ViewId>;
  setViewDirty: (view: ViewId, dirty: boolean) => void;

  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;

  paletteOpen: boolean;
  setPaletteOpen: (v: boolean) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [theme, setThemeState] = useState<ThemeMode>(readInitialTheme);
  const [activeView, setActiveViewState] = useState<ViewId>(readInitialView);
  const [status, setStatus] = useState<AdminStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState<boolean>(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [players, setPlayers] = useState<string[]>([]);
  const [playerId, setPlayerIdState] = useState<string>("");
  const [playerEpoch, setPlayerEpochState] = useState<number>(0);
  const [refreshTick, setRefreshTick] = useState<number>(0);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [dirtyViews, setDirtyViews] = useState<Set<ViewId>>(() => new Set());
  const [sidebarCollapsed, setSidebarCollapsedState] = useState<boolean>(readInitialSidebarCollapsed);
  const [paletteOpen, setPaletteOpen] = useState<boolean>(false);

  const playerEpochRef = useRef<number>(0);
  const playerIdRef = useRef<string>("");
  const dirtyViewsRef = useRef<Set<ViewId>>(dirtyViews);
  const activeViewRef = useRef<ViewId>(activeView);
  const toastSeqRef = useRef<number>(1);
  const toastTimersRef = useRef<Map<number, number>>(new Map());

  dirtyViewsRef.current = dirtyViews;
  activeViewRef.current = activeView;

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore
    }
  }, [theme]);

  const setTheme = useCallback((next: ThemeMode) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === "prts-dark" ? "endfield-light" : "prts-dark"));
  }, []);

  const setSidebarCollapsed = useCallback((v: boolean) => {
    setSidebarCollapsedState(v);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, v ? "1" : "0");
    } catch {
      // Ignore
    }
  }, []);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    (msg: string, kind: ToastKind = "ok") => {
      const id = toastSeqRef.current++;
      setToasts((prev) => [...prev.slice(-4), { id, msg, kind }]);
      const timer = window.setTimeout(() => {
        toastTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
      toastTimersRef.current.set(id, timer);
    },
    [],
  );

  useEffect(() => {
    return () => {
      toastTimersRef.current.forEach((t) => window.clearTimeout(t));
      toastTimersRef.current.clear();
    };
  }, []);

  const setViewDirty = useCallback((view: ViewId, dirty: boolean) => {
    setDirtyViews((prev) => {
      const has = prev.has(view);
      if (dirty === has) return prev;
      const next = new Set(prev);
      if (dirty) next.add(view);
      else next.delete(view);
      return next;
    });
  }, []);

  const setActiveView = useCallback((next: ViewId, opts?: { force?: boolean }): boolean => {
    const current = activeViewRef.current;
    if (next === current) return true;
    if (!opts?.force && dirtyViewsRef.current.has(current)) {
      const proceed = window.confirm("当前工坊仍有未保存修改，确定离开并继续切换页面吗？");
      if (!proceed) return false;
    }
    setActiveViewState(next);
    try {
      if (window.location.hash !== `#${next}`) {
        window.history.replaceState(null, "", `#${next}`);
      }
    } catch {
      // Ignore history errors
    }
    return true;
  }, []);

  const setPlayerId = useCallback((nextId: string) => {
    if (nextId === playerIdRef.current) return;
    playerIdRef.current = nextId;
    playerEpochRef.current += 1;
    setPlayerIdState(nextId);
    setPlayerEpochState(playerEpochRef.current);
  }, []);

  const getPlayerEpoch = useCallback(() => playerEpochRef.current, []);

  const isStaleEpoch = useCallback((reqEpoch: number, reqPlayerId?: string) => {
    if (reqEpoch !== playerEpochRef.current) return true;
    if (reqPlayerId !== undefined && reqPlayerId !== playerIdRef.current) return true;
    return false;
  }, []);

  const refreshStatus = useCallback(async (): Promise<AdminStatus | null> => {
    setStatusLoading(true);
    try {
      const data = await api<AdminStatus>("/api/admin/status");
      setStatus(data);
      setStatusError(null);

      const list =
        Array.isArray(data.players) && data.players.length > 0
          ? data.players
          : [data.default_player || "default"];
      setPlayers(list);

      const currentId = playerIdRef.current;
      if (!currentId || !list.includes(currentId)) {
        const resolved = data.default_player && list.includes(data.default_player)
          ? data.default_player
          : list[0];
        const changed = currentId !== "" && currentId !== resolved;
        playerIdRef.current = resolved;
        setPlayerIdState(resolved);
        if (changed) {
          playerEpochRef.current += 1;
          setPlayerEpochState(playerEpochRef.current);
        }
      }
      return data;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setStatusError(msg);
      return null;
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const triggerRefreshAll = useCallback(async () => {
    await refreshStatus();
    setRefreshTick((t) => t + 1);
  }, [refreshStatus]);

  // Initial status fetch
  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  // Global keyboard shortcuts: Ctrl+K / Cmd+K for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // Protect unsaved Studio drafts on tab close/reload
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyViewsRef.current.size > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const value = useMemo<AppContextValue>(
    () => ({
      theme,
      setTheme,
      toggleTheme,
      activeView,
      setActiveView,
      status,
      statusLoading,
      statusError,
      players,
      playerId,
      setPlayerId,
      playerEpoch,
      getPlayerEpoch,
      isStaleEpoch,
      refreshStatus,
      refreshTick,
      triggerRefreshAll,
      toasts,
      toast,
      dismissToast,
      dirtyViews,
      setViewDirty,
      sidebarCollapsed,
      setSidebarCollapsed,
      paletteOpen,
      setPaletteOpen,
    }),
    [
      theme,
      setTheme,
      toggleTheme,
      activeView,
      setActiveView,
      status,
      statusLoading,
      statusError,
      players,
      playerId,
      setPlayerId,
      playerEpoch,
      getPlayerEpoch,
      isStaleEpoch,
      refreshStatus,
      refreshTick,
      triggerRefreshAll,
      toasts,
      toast,
      dismissToast,
      dirtyViews,
      setViewDirty,
      sidebarCollapsed,
      setSidebarCollapsed,
      paletteOpen,
      setPaletteOpen,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used inside <AppProvider>");
  }
  return ctx;
}
