import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Download,
  FilePlus2,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { api, downloadJson, readFileAsText, safeNum } from "../api/client";
import { useApp } from "../store/appStore";
import { Badge, Button, Field, Input, Panel, Select } from "../components";
import { ROGUE_THEMES } from "./studio/mapTypes";
import {
  DEFAULT_PREVIEW_CONTEXT,
  STORY_EFFECT_TYPES,
  STORY_TEMPLATE_VARS,
  buildStoryPayload,
  cloneStory,
  createStarterStory,
  deleteStoryScene,
  nextChoiceId,
  nextSceneId,
  renameStoryScene,
  type StoryChoiceDraft,
  type StoryEffectDraft,
  type StoryPackDraft,
  type StorySceneDraft,
  type StorySummaryItem,
} from "./studio/storyTypes";
import { StoryEncounterPreview } from "./studio/StoryEncounterPreview";

export default function StudioStoryView() {
  const { playerId, refreshTick, toast, setViewDirty } = useApp();

  const [stories, setStories] = useState<StorySummaryItem[]>([]);
  const [story, setStory] = useState<StoryPackDraft>(() => createStarterStory());
  const [originalId, setOriginalId] = useState<string>("");
  const [activeStoryId, setActiveStoryId] = useState<string>("");
  const [dirty, setDirty] = useState<boolean>(false);
  const [selectedSceneIdx, setSelectedSceneIdx] = useState<number>(0);

  const [loadingList, setLoadingList] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [activating, setActivating] = useState<boolean>(false);

  // Live Encounter Preview state
  const [previewContext, setPreviewContext] = useState<Record<string, string | number>>(
    DEFAULT_PREVIEW_CONTEXT,
  );
  const [previewSource, setPreviewSource] = useState<"default" | "server">("default");
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [simFlags, setSimFlags] = useState<Record<string, boolean>>({});
  const [simDelta, setSimDelta] = useState({ gold: 0, hope: 0, hp: 0, shield: 0 });

  const bodyTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dirtyRef = useRef<boolean>(false);
  const originalIdRef = useRef<string>("");
  const storyIdRef = useRef<string>("");
  const draftRevRef = useRef<number>(0);
  const pendingRenameRef = useRef<{ idx: number; oldSid: string } | null>(null);

  dirtyRef.current = dirty;
  originalIdRef.current = originalId;
  storyIdRef.current = story.id;

  useEffect(() => {
    setViewDirty("studio-story", dirty);
  }, [dirty, setViewDirty]);

  useEffect(() => {
    return () => setViewDirty("studio-story", false);
  }, [setViewDirty]);

  const currentScene: StorySceneDraft | null = useMemo(() => {
    if (!story.scenes.length) return null;
    const safeIdx = Math.max(0, Math.min(story.scenes.length - 1, selectedSceneIdx));
    return story.scenes[safeIdx];
  }, [story.scenes, selectedSceneIdx]);

  const deleteGuard = useMemo(() => {
    const curId = story.id.trim();
    const canDelete = Boolean(originalId && !story.builtin && curId === originalId);
    let title = `删除当前自制剧情 (${originalId})`;
    if (story.builtin) {
      title = "内置剧情不可删除，可修改 ID 后另存为自制剧情";
    } else if (!originalId) {
      title = "未保存的剧情草稿不可删除";
    } else if (curId !== originalId) {
      title = `ID 已修改（原持久化对象为 ${originalId}），恢复原 ID 后方可删除`;
    }
    return { canDelete, title };
  }, [story.builtin, story.id, originalId]);

  const resetSimulation = useCallback(() => {
    setSimFlags({});
    setSimDelta({ gold: 0, hope: 0, hp: 0, shield: 0 });
  }, []);

  const syncServerPreview = useCallback(
    async (targetStoryId: string, silent = false) => {
      if (!targetStoryId) {
        if (!silent) toast("请先保存剧情后再拉取服务端实时变量", "warn");
        return;
      }
      setPreviewLoading(true);
      try {
        const data = await api<any>(
          `/api/admin/studio/stories/${encodeURIComponent(targetStoryId)}/preview`,
          {
            method: "POST",
            body: { player_id: playerId },
          },
        );
        const ctx = data.context || data.variables;
        if (ctx && typeof ctx === "object") {
          setPreviewContext({ ...DEFAULT_PREVIEW_CONTEXT, ...ctx });
          setPreviewSource("server");
        }
        if (!silent) toast("已同步当前玩家实机肉鸽变量", "ok");
      } catch (e: any) {
        setPreviewSource("default");
        if (!silent) toast(`实时预览同步失败: ${e.message}`, "err");
      } finally {
        setPreviewLoading(false);
      }
    },
    [playerId, toast],
  );

  const hydrateStory = useCallback(
    (raw: unknown, persistedId: string, isDirty = false) => {
      draftRevRef.current += 1;
      pendingRenameRef.current = null;
      const cloned = cloneStory(raw);
      setStory(cloned);
      setOriginalId(persistedId);
      setDirty(isDirty);
      setSelectedSceneIdx(0);
      resetSimulation();
      if (persistedId) {
        void syncServerPreview(persistedId, true);
      } else {
        setPreviewSource("default");
      }
    },
    [resetSimulation, syncServerPreview],
  );

  const loadStories = useCallback(
    async (silent = false, selectId = "", forceReload = false, expectedRev?: number) => {
      setLoadingList(true);
      try {
        const data = await api<any>("/api/admin/studio/stories");
        const list: StorySummaryItem[] = Array.isArray(data)
          ? data
          : data.stories || data.items || [];
        setStories(list);
        if (data.active_story_id !== undefined) {
          setActiveStoryId(String(data.active_story_id || ""));
        }

        if (expectedRev !== undefined && draftRevRef.current !== expectedRev) {
          return;
        }

        if (!selectId && dirtyRef.current) {
          if (!forceReload) return;
          if (!window.confirm("当前剧情草稿有未保存修改，刷新将丢弃未保存内容，是否继续？")) {
            return;
          }
        }

        const wantedId = selectId || originalIdRef.current || storyIdRef.current || "";
        let chosen: any = list.find((s) => String(s.id) === String(wantedId)) || list[0] || null;
        if (chosen) {
          if (!Array.isArray(chosen.scenes)) {
            try {
              const full = await api<any>(
                `/api/admin/studio/stories/${encodeURIComponent(chosen.id)}`,
              );
              chosen = full.story || full;
            } catch {
              // Fallback
            }
          }
          if (expectedRev !== undefined && draftRevRef.current !== expectedRev) {
            return;
          }
          hydrateStory(chosen, String(chosen.id || ""), false);
        }
      } catch (e: any) {
        if (!silent) toast(`加载剧情包失败: ${e.message}`, "err");
      } finally {
        setLoadingList(false);
      }
    },
    [hydrateStory, toast],
  );

  useEffect(() => {
    void loadStories(true);
  }, [refreshTick, loadStories]);

  useEffect(() => {
    if (originalId) {
      void syncServerPreview(originalId, true);
    }
  }, [playerId, originalId, syncServerPreview]);

  const handleSelectStory = async (targetId: string) => {
    if (!targetId) return;
    if (dirty && String(targetId) !== String(originalId)) {
      if (!window.confirm("当前剧情草稿有未保存修改，切换将丢弃未保存内容，是否继续？")) {
        return;
      }
    }
    let found: any = stories.find((s) => String(s.id) === String(targetId));
    if (!found || !Array.isArray(found.scenes)) {
      try {
        const full = await api<any>(`/api/admin/studio/stories/${encodeURIComponent(targetId)}`);
        found = full.story || full;
      } catch (e: any) {
        toast(`读取剧情包失败: ${e.message}`, "err");
        return;
      }
    }
    hydrateStory(found, String(found.id || ""), false);
  };

  const handleNewStory = () => {
    if (dirty && !window.confirm("当前剧情有未保存修改，新建将覆盖当前草稿，是否继续？")) {
      return;
    }
    hydrateStory(createStarterStory(), "", true);
    toast("已新建自制剧情草稿", "ok");
  };

  const handleSaveStory = async () => {
    const payload = buildStoryPayload(story);
    if (!payload.id) {
      toast("请填写剧情 ID (id)", "err");
      return;
    }
    if (!payload.scenes.length) {
      toast("剧情至少需要 1 个场景", "err");
      return;
    }
    const savedRev = draftRevRef.current;
    setSaving(true);
    try {
      const res = await api<any>("/api/admin/studio/stories", { method: "POST", body: payload });
      const savedId = String((res.story && res.story.id) || res.id || payload.id);
      setOriginalId(savedId);
      toast(`已保存剧情包: ${savedId}`, "ok");
      if (draftRevRef.current === savedRev) {
        setDirty(false);
        await loadStories(true, savedId, true, savedRev);
      } else {
        await loadStories(true, "", false, savedRev);
      }
    } catch (e: any) {
      toast(`保存剧情失败: ${e.message}`, "err");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteStory = async () => {
    if (!originalId) {
      toast("当前剧情草稿尚未保存，无法删除", "err");
      return;
    }
    if (story.builtin) {
      toast("内置剧情不可删除，可修改 ID 后另存为自制剧情", "err");
      return;
    }
    if (story.id.trim() !== originalId) {
      toast(`ID 已被修改（原对象: ${originalId}），请先恢复原 ID 后再删除`, "err");
      return;
    }
    if (!window.confirm(`确定永久删除自制剧情「${story.name} (${originalId})」吗？`)) return;
    try {
      await api(`/api/admin/studio/stories/${encodeURIComponent(originalId)}`, {
        method: "DELETE",
      });
      toast(`已删除剧情包: ${originalId}`, "ok");
      draftRevRef.current += 1;
      pendingRenameRef.current = null;
      setOriginalId("");
      setDirty(false);
      await loadStories(true, "", true);
    } catch (e: any) {
      toast(`删除剧情失败: ${e.message}`, "err");
    }
  };

  const handleActivateStory = async (target: string) => {
    const idToActivate = target === "__none__" ? "__none__" : originalId || story.id.trim();
    if (!idToActivate) {
      toast("请先选择或保存一个剧情包", "err");
      return;
    }
    if (target !== "__none__" && (!originalId || dirty)) {
      if (
        !window.confirm(
          "当前剧情有未保存修改或尚未保存，激活将使用服务端已持久化版本。是否继续？",
        )
      ) {
        return;
      }
    }
    setActivating(true);
    try {
      const res = await api<any>(
        `/api/admin/studio/stories/${encodeURIComponent(idToActivate)}/activate`,
        { method: "POST", body: {} },
      );
      const nextActive =
        idToActivate === "__none__" ? "" : String(res.active_story_id || idToActivate);
      setActiveStoryId(nextActive);
      toast(
        idToActivate === "__none__"
          ? "已取消激活自定义剧情"
          : `已激活剧情到肉鸽: ${nextActive}`,
        "ok",
      );
    } catch (e: any) {
      toast(`切换激活剧情失败: ${e.message}`, "err");
    } finally {
      setActivating(false);
    }
  };

  const handleExportStory = () => {
    const payload = buildStoryPayload(story);
    const filename = `${payload.id || "custom_story"}.akstory.json`;
    downloadJson(filename, payload);
    toast(`已导出 ${filename}`, "ok");
  };

  const handleImportFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await readFileAsText(file);
      const parsed = JSON.parse(text || "{}");
      const cloned = cloneStory(parsed);
      cloned.builtin = false;
      if (!cloned.id) cloned.id = `story_imp_${Date.now().toString(36).slice(-4)}`;
      hydrateStory(cloned, "", true);
      toast(`已导入剧情 ${cloned.name}，记得点击「保存」`, "ok");
    } catch (e: any) {
      toast(`导入剧情失败（无效 JSON）: ${e.message}`, "err");
    }
  };

  // Scene & Choice mutators
  const updateStoryMeta = (patch: Partial<StoryPackDraft>) => {
    draftRevRef.current += 1;
    setStory((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  const updateCurrentScene = (updater: (sc: StorySceneDraft) => StorySceneDraft) => {
    draftRevRef.current += 1;
    setStory((prev) => {
      const safeIdx = Math.max(0, Math.min(prev.scenes.length - 1, selectedSceneIdx));
      const oldSid = prev.scenes[safeIdx]?.scene_id || "";
      const updatedScene = updater(prev.scenes[safeIdx]);
      const nextScenes = prev.scenes.map((sc, idx) => (idx === safeIdx ? updatedScene : sc));
      if (oldSid !== updatedScene.scene_id) {
        return renameStoryScene({ ...prev, scenes: nextScenes }, safeIdx, updatedScene.scene_id, oldSid);
      }
      return { ...prev, scenes: nextScenes };
    });
    setDirty(true);
  };

  const handleRenameCurrentScene = (nextRawId: string) => {
    draftRevRef.current += 1;
    setStory((prev) => {
      const safeIdx = Math.max(0, Math.min(prev.scenes.length - 1, selectedSceneIdx));
      const curSid = prev.scenes[safeIdx]?.scene_id || "";
      if (nextRawId.trim() === "") {
        if (curSid.trim() && (!pendingRenameRef.current || pendingRenameRef.current.idx !== safeIdx)) {
          pendingRenameRef.current = { idx: safeIdx, oldSid: curSid.trim() };
        }
        return renameStoryScene(prev, safeIdx, nextRawId);
      }
      const prevRef =
        pendingRenameRef.current && pendingRenameRef.current.idx === safeIdx
          ? pendingRenameRef.current.oldSid
          : curSid;
      pendingRenameRef.current = null;
      return renameStoryScene(prev, safeIdx, nextRawId, prevRef);
    });
    setDirty(true);
  };

  useEffect(() => {
    pendingRenameRef.current = null;
  }, [selectedSceneIdx]);

  const handleAddScene = () => {
    const sid = nextSceneId(story.scenes);
    const newScene: StorySceneDraft = {
      scene_id: sid,
      carrier_scene_id: "",
      title: `新场景 ${story.scenes.length + 1}`,
      body: "{{captain}} 正在检视新的终端情报。",
      choices: [
        {
          choice_id: `c_${sid}_1`,
          label: "继续推进",
          desc: "",
          hint: "",
          next_scene_id: "",
          cond: { min_gold: 0, min_hope: 0, min_hp: 0, require_flag: "" },
          effects: [{ type: "add_hope", value: "1" }],
        },
      ],
    };
    const nextIdx = story.scenes.length;
    draftRevRef.current += 1;
    setStory((prev) => ({
      ...prev,
      entry_scene_id: prev.entry_scene_id || sid,
      scenes: [...prev.scenes, newScene],
    }));
    setSelectedSceneIdx(nextIdx);
    setDirty(true);
    toast(`已新增场景 ${sid}`, "ok");
  };

  const handleDeleteScene = () => {
    if (story.scenes.length <= 1) {
      toast("剧情包至少需要保留 1 个场景", "err");
      return;
    }
    const { story: nextStory, removedSid, clearedRefs } = deleteStoryScene(story, selectedSceneIdx);
    const nextIdx = Math.max(0, Math.min(nextStory.scenes.length - 1, selectedSceneIdx));
    draftRevRef.current += 1;
    pendingRenameRef.current = null;
    setStory(nextStory);
    setSelectedSceneIdx(nextIdx);
    setDirty(true);
    toast(
      clearedRefs > 0
        ? `已删除场景 ${removedSid || ""}（并清空 ${clearedRefs} 处引用跳转）`
        : `已删除场景 ${removedSid || ""}`,
      "ok",
    );
  };

  const handleInsertVar = (token: string) => {
    if (!currentScene) return;
    const ta = bodyTextareaRef.current;
    const curVal = currentScene.body || "";
    const start = ta ? (ta.selectionStart ?? curVal.length) : curVal.length;
    const end = ta ? (ta.selectionEnd ?? curVal.length) : curVal.length;
    const nextText = curVal.slice(0, start) + token + curVal.slice(end);
    updateCurrentScene((sc) => ({ ...sc, body: nextText }));
    window.requestAnimationFrame(() => {
      if (ta) {
        ta.focus();
        const pos = start + token.length;
        ta.setSelectionRange(pos, pos);
      }
    });
  };

  const handleAddChoice = () => {
    if (!currentScene) return;
    const { choice_id, num } = nextChoiceId(currentScene);
    const newChoice: StoryChoiceDraft = {
      choice_id,
      label: `新选项 ${num}`,
      desc: "",
      hint: "",
      next_scene_id: "",
      cond: { min_gold: 0, min_hope: 0, min_hp: 0, require_flag: "" },
      effects: [],
    };
    updateCurrentScene((sc) => ({ ...sc, choices: [...sc.choices, newChoice] }));
  };

  const updateChoice = (cIdx: number, updater: (ch: StoryChoiceDraft) => StoryChoiceDraft) => {
    updateCurrentScene((sc) => ({
      ...sc,
      choices: sc.choices.map((ch, idx) => (idx === cIdx ? updater(ch) : ch)),
    }));
  };

  const updateEffect = (
    cIdx: number,
    eIdx: number,
    updater: (ef: StoryEffectDraft) => StoryEffectDraft,
  ) => {
    updateChoice(cIdx, (ch) => ({
      ...ch,
      effects: ch.effects.map((ef, idx) => (idx === eIdx ? updater(ef) : ef)),
    }));
  };

  const handleSimulateChoice = (choice: StoryChoiceDraft) => {
    const nextFlags = { ...simFlags };
    const nextDelta = { ...simDelta };
    choice.effects.forEach((ef) => {
      const n = Number(ef.value);
      if (ef.type === "add_gold" && Number.isFinite(n)) nextDelta.gold += n;
      if (ef.type === "add_hope" && Number.isFinite(n)) nextDelta.hope += n;
      if (ef.type === "add_hp" && Number.isFinite(n)) nextDelta.hp += n;
      if (ef.type === "add_shield" && Number.isFinite(n)) nextDelta.shield += n;
      if (ef.type === "set_flag") {
        const key = (ef.flag || ef.value || "").trim();
        if (key) nextFlags[key] = ef.flag_value !== false;
      }
    });
    setSimFlags(nextFlags);
    setSimDelta(nextDelta);

    if (choice.next_scene_id) {
      const nextIdx = story.scenes.findIndex((s) => s.scene_id === choice.next_scene_id);
      if (nextIdx >= 0) {
        setSelectedSceneIdx(nextIdx);
      }
    }
  };

  const handleJumpScene = (sceneId: string) => {
    const idx = story.scenes.findIndex((s) => s.scene_id === sceneId);
    if (idx >= 0) setSelectedSceneIdx(idx);
  };

  return (
    <div className="flex flex-col gap-3 h-full min-h-0">
      {/* Top Compact Story Toolbar */}
      <div className="ak-panel px-3 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0">
        <div className="flex items-center gap-2 flex-wrap min-w-0">
          <div className="flex items-center gap-1.5 pr-2 border-r border-[var(--border-default)]">
            <span className="w-2 h-2 bg-[var(--accent-yellow)] shrink-0" />
            <span className="ak-mono text-[10.5px] font-bold tracking-[0.14em] uppercase text-[var(--text-muted)]">
              S3 // STORY STUDIO
            </span>
          </div>

          <Select
            id="studio-story-select"
            data-testid="studio-story-select"
            aria-label="选择剧情事件包"
            compact
            value={originalId || (loadingList ? "" : story.id)}
            onChange={(e) => void handleSelectStory(e.target.value)}
            className="!w-[240px] sm:!w-[280px]"
          >
            {!stories.length && <option value="">{loadingList ? "(加载剧情包...)" : "(暂无剧情包)"}</option>}
            {stories.map((s) => {
              const isBuiltin = Boolean(s.builtin ?? s.is_builtin);
              const id = String(s.id || "");
              const actMark = id && id === activeStoryId ? " ★" : "";
              return (
                <option key={id} value={id}>
                  {`${isBuiltin ? "[内置]" : "[自制]"} ${s.name || id} (${s.theme || "--"})${actMark}`}
                </option>
              );
            })}
            {!loadingList && !originalId && story.id && !stories.some((s) => String(s.id) === story.id) && (
              <option value={story.id}>{`[草稿] ${story.name} (${story.id})`}</option>
            )}
          </Select>

          <Badge tone={story.builtin ? "amber" : "emerald"}>
            {story.builtin ? "内置模板" : "自制剧情"}
          </Badge>
          <Badge tone={activeStoryId ? "emerald" : "neutral"}>
            {activeStoryId ? `激活: ${activeStoryId}` : "激活: 无"}
          </Badge>
          {dirty && <Badge tone="yellow">未保存</Badge>}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <Button
            variant="primary"
            size="sm"
            chamfer
            loading={activating}
            onClick={() => void handleActivateStory("current")}
          >
            <Radio size={12} />
            激活到肉鸽
          </Button>
          {activeStoryId && (
            <Button
              variant="ghost"
              size="sm"
              loading={activating}
              onClick={() => void handleActivateStory("__none__")}
            >
              取消激活
            </Button>
          )}
          <div className="w-[1px] h-4 bg-[var(--border-default)] mx-0.5 hidden sm:block" />
          <Button variant="secondary" size="sm" onClick={handleNewStory}>
            <FilePlus2 size={12} />
            新建
          </Button>
          <Button variant="cyan" size="sm" loading={saving} onClick={() => void handleSaveStory()}>
            <Save size={12} />
            保存
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={!deleteGuard.canDelete}
            title={deleteGuard.title}
            onClick={() => void handleDeleteStory()}
          >
            <Trash2 size={12} />
          </Button>
          <Button variant="ghost" size="sm" onClick={handleExportStory} title="导出 .akstory.json">
            <Download size={12} />
            导出
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => importInputRef.current?.click()}
            title="导入 .akstory.json"
          >
            <Upload size={12} />
            导入
          </Button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              void handleImportFile(e.target.files?.[0] || null);
              e.target.value = "";
            }}
          />
          <Button
            variant="ghost"
            size="sm"
            loading={loadingList}
            onClick={() => void loadStories(false, "", true)}
            title="刷新剧情列表"
          >
            <RefreshCw size={12} />
          </Button>
        </div>
      </div>

      {/* 3-Column ADV Narrative Studio */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[232px_minmax(0,1fr)_348px] gap-3">
        {/* Column 1: Scene Navigator + Pack Metadata */}
        <div className="flex flex-col gap-3 min-h-0 overflow-y-auto ak-scroll">
          <Panel
            title={<span className="shrink-0">场景</span>}
            code={String(story.scenes.length)}
            actions={
              <div className="flex items-center gap-1">
                <Button variant="secondary" size="xs" onClick={handleAddScene} title="新增场景">
                  <Plus size={11} />
                </Button>
                <Button
                  variant="danger"
                  size="xs"
                  disabled={story.scenes.length <= 1}
                  onClick={handleDeleteScene}
                  title="删除当前场景"
                >
                  <Trash2 size={11} />
                </Button>
              </div>
            }
            bodyClassName="flex flex-col gap-1.5 !p-2.5"
          >
            {story.scenes.map((sc, idx) => {
              const active = idx === selectedSceneIdx;
              const isEntry = sc.scene_id === story.entry_scene_id;
              return (
                <button
                  key={`${sc.scene_id}-${idx}`}
                  type="button"
                  onClick={() => setSelectedSceneIdx(idx)}
                  className={`relative w-full text-left p-2.5 pl-3 rounded-[2px] border transition-colors cursor-pointer ${
                    active
                      ? "bg-[var(--active-bg)] text-[var(--active-text)] border-[var(--border-strong)]"
                      : "bg-[var(--bg-inset)]/60 text-[var(--text-primary)] border-[var(--border-default)] hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  {active && (
                    <span className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--active-bar)]" />
                  )}
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="text-[12.5px] font-semibold truncate">
                      {sc.title || sc.scene_id}
                    </span>
                    {isEntry && <Badge tone="yellow">入口</Badge>}
                  </div>
                  <div className="flex items-center justify-between gap-2 mt-1">
                    <span
                      className={`ak-mono text-[10.5px] truncate ${
                        active ? "text-[var(--active-sub)]" : "text-[var(--text-dim)]"
                      }`}
                    >
                      {String(idx + 1).padStart(2, "0")} · {sc.scene_id}
                    </span>
                    <span
                      className={`ak-mono text-[10px] shrink-0 ${
                        active ? "text-[var(--active-text)]/75" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {sc.choices.length} 选项
                    </span>
                  </div>
                </button>
              );
            })}
          </Panel>

          <Panel title="剧情包设定" code="META" bodyClassName="flex flex-col gap-2.5 !p-3">
            <Field label="剧情 ID" htmlFor="studio-story-id">
              <Input
                id="studio-story-id"
                mono
                compact
                value={story.id}
                onChange={(e) => updateStoryMeta({ id: e.target.value })}
                placeholder="story_custom_01"
              />
            </Field>
            <Field label="剧情名称" htmlFor="studio-story-name">
              <Input
                id="studio-story-name"
                compact
                value={story.name}
                onChange={(e) => updateStoryMeta({ name: e.target.value })}
                placeholder="罗德岛午夜档案室"
              />
            </Field>
            <Field label="适用主题" htmlFor="studio-story-theme">
              <Select
                id="studio-story-theme"
                mono
                compact
                value={story.theme}
                onChange={(e) => updateStoryMeta({ theme: e.target.value })}
              >
                {ROGUE_THEMES.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="入口场景 (entry_scene_id)" htmlFor="studio-story-entry">
              <Select
                id="studio-story-entry"
                mono
                compact
                value={story.entry_scene_id}
                onChange={(e) => updateStoryMeta({ entry_scene_id: e.target.value })}
              >
                {story.scenes.map((sc) => (
                  <option key={sc.scene_id} value={sc.scene_id}>
                    {sc.title ? `${sc.scene_id} · ${sc.title}` : sc.scene_id}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="剧情说明" htmlFor="studio-story-desc">
              <Input
                id="studio-story-desc"
                compact
                value={story.desc}
                onChange={(e) => updateStoryMeta({ desc: e.target.value })}
                placeholder="分支特色与事件说明"
              />
            </Field>
            <Field label="顶层载体场景 ID" hint="可选" htmlFor="studio-story-carrier">
              <Input
                id="studio-story-carrier"
                mono
                compact
                value={story.carrier_scene_id}
                onChange={(e) => updateStoryMeta({ carrier_scene_id: e.target.value })}
                placeholder="留空自动分配载体"
              />
            </Field>
          </Panel>
        </div>

        {/* Column 2: Scene Script & Branch Choice Editor */}
        <Panel
          title="场景脚本与分支编辑器"
          code={currentScene ? currentScene.scene_id : "EMPTY"}
          accent="cyan"
          className="min-h-0"
          bodyClassName="overflow-y-auto ak-scroll flex flex-col gap-3.5"
        >
          {!currentScene ? (
            <div className="text-center py-10 text-[12px] text-[var(--text-muted)]">
              请从左侧选择或新增一个场景
            </div>
          ) : (
            <>
              {/* Scene Identity + Title */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <Field label="场景 ID (scene_id)" htmlFor="studio-scene-id">
                  <Input
                    id="studio-scene-id"
                    mono
                    compact
                    value={currentScene.scene_id}
                    onChange={(e) => handleRenameCurrentScene(e.target.value)}
                  />
                </Field>
                <Field label="载体场景 ID (carrier_scene_id)" hint="可选" htmlFor="studio-scene-carrier">
                  <Input
                    id="studio-scene-carrier"
                    mono
                    compact
                    value={currentScene.carrier_scene_id}
                    onChange={(e) =>
                      updateCurrentScene((sc) => ({ ...sc, carrier_scene_id: e.target.value }))
                    }
                    placeholder="留空自动分配或填原生场景 ID"
                  />
                </Field>
              </div>

              <Field label="场景标题 (title)" htmlFor="studio-scene-title">
                <Input
                  id="studio-scene-title"
                  value={currentScene.title}
                  onChange={(e) => updateCurrentScene((sc) => ({ ...sc, title: e.target.value }))}
                  placeholder="例如：罗德岛午夜档案室"
                />
              </Field>

              {/* Narrative Body + Variable Insertion Chips */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <label
                    htmlFor="studio-scene-body"
                    className="text-[11.5px] font-medium text-[var(--text-secondary)]"
                  >
                    场景正文 (body)
                  </label>
                  <span className="text-[10.5px] text-[var(--text-dim)]">
                    点击标签在光标处插入实时变量
                  </span>
                </div>

                <div className="flex items-center gap-1 flex-wrap">
                  {STORY_TEMPLATE_VARS.map((v) => (
                    <button
                      key={v.key}
                      type="button"
                      onClick={() => handleInsertVar(v.token)}
                      title={`插入 ${v.label}`}
                      className="ak-mono text-[10.5px] px-2 py-0.5 rounded-[2px] bg-[var(--accent-cyan-soft)] text-[var(--accent-cyan)] border border-[var(--accent-cyan-border)] hover:bg-[var(--accent-cyan)] hover:text-[#090a0d] transition-colors cursor-pointer"
                    >
                      {v.token}
                    </button>
                  ))}
                </div>

                <textarea
                  ref={bodyTextareaRef}
                  id="studio-scene-body"
                  rows={4}
                  value={currentScene.body}
                  onChange={(e) => updateCurrentScene((sc) => ({ ...sc, body: e.target.value }))}
                  placeholder="在这里编写事件正文，支持 {{captain}} 等实时变量..."
                  className="ak-textarea"
                />
              </div>

              {/* Branch Choices Section */}
              <div className="flex flex-col gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                      分支选项 (choices)
                    </span>
                    <Badge tone="neutral">{currentScene.choices.length}</Badge>
                  </div>
                  <Button variant="secondary" size="xs" onClick={handleAddChoice}>
                    <Plus size={11} />
                    添加选项
                  </Button>
                </div>

                {currentScene.choices.length === 0 ? (
                  <div className="py-6 text-center text-[11.5px] text-[var(--text-dim)] border border-dashed border-[var(--border-default)] rounded-[2px]">
                    暂无分支选项，点击「+ 添加选项」
                  </div>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {currentScene.choices.map((ch, cIdx) => (
                      <div
                        key={`ch-${cIdx}`}
                        className="relative p-3 pl-3.5 bg-[var(--bg-inset)]/65 border border-[var(--border-default)] rounded-[2px] flex flex-col gap-2.5"
                      >
                        <div className="absolute left-0 top-0 bottom-0 w-[3px] bg-[var(--accent-yellow)] endfield:bg-[#0e1116]" />

                        {/* Choice Card Header */}
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="ak-mono text-[11px] font-bold text-[var(--accent-yellow)] endfield:text-[var(--text-primary)]">
                              选项 #{String(cIdx + 1).padStart(2, "0")}
                            </span>
                            <span className="ak-mono text-[11px] text-[var(--text-muted)] truncate">
                              {ch.choice_id}
                            </span>
                          </div>
                          <Button
                            variant="danger"
                            size="xs"
                            onClick={() =>
                              updateCurrentScene((sc) => ({
                                ...sc,
                                choices: sc.choices.filter((_, idx) => idx !== cIdx),
                              }))
                            }
                          >
                            <Trash2 size={11} />
                            删除选项
                          </Button>
                        </div>

                        {/* Core Choice Inputs: wide untruncated label + next_scene_id on Row 1, id/desc/hint on Row 2 */}
                        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-2">
                          <Field label="按钮标题 (label)">
                            <Input
                              compact
                              value={ch.label}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({ ...c, label: e.target.value }))
                              }
                              placeholder="如：拆阅档案"
                            />
                          </Field>
                          <Field label="跳转场景 (next_scene_id)">
                            <Select
                              mono
                              compact
                              value={ch.next_scene_id}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({ ...c, next_scene_id: e.target.value }))
                              }
                            >
                              <option value="">(结束事件)</option>
                              {story.scenes.map((s) => (
                                <option key={s.scene_id} value={s.scene_id}>
                                  {s.title ? `${s.scene_id} · ${s.title}` : s.scene_id}
                                </option>
                              ))}
                            </Select>
                          </Field>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.25fr)_minmax(0,0.9fr)] gap-2">
                          <Field label="choice_id">
                            <Input
                              mono
                              compact
                              value={ch.choice_id}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({ ...c, choice_id: e.target.value }))
                              }
                            />
                          </Field>
                          <Field label="描述 (desc)">
                            <Input
                              compact
                              value={ch.desc}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({ ...c, desc: e.target.value }))
                              }
                              placeholder="选项详细描述"
                            />
                          </Field>
                          <Field label="条件提示 (hint)">
                            <Input
                              compact
                              value={ch.hint}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({ ...c, hint: e.target.value }))
                              }
                              placeholder="如：需源石锭 ≥ 10"
                            />
                          </Field>
                        </div>

                        {/* Conditions Row */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1.5 border-t border-[var(--border-subtle)]">
                          <Field label="min_gold">
                            <Input
                              type="number"
                              mono
                              compact
                              min={0}
                              value={ch.cond.min_gold}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({
                                  ...c,
                                  cond: {
                                    ...c.cond,
                                    min_gold: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                                  },
                                }))
                              }
                            />
                          </Field>
                          <Field label="min_hope">
                            <Input
                              type="number"
                              mono
                              compact
                              min={0}
                              value={ch.cond.min_hope}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({
                                  ...c,
                                  cond: {
                                    ...c.cond,
                                    min_hope: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                                  },
                                }))
                              }
                            />
                          </Field>
                          <Field label="min_hp">
                            <Input
                              type="number"
                              mono
                              compact
                              min={0}
                              value={ch.cond.min_hp}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({
                                  ...c,
                                  cond: {
                                    ...c.cond,
                                    min_hp: Math.max(0, Math.round(safeNum(e.target.value, 0))),
                                  },
                                }))
                              }
                            />
                          </Field>
                          <Field label="require_flag">
                            <Input
                              mono
                              compact
                              value={ch.cond.require_flag}
                              onChange={(e) =>
                                updateChoice(cIdx, (c) => ({
                                  ...c,
                                  cond: { ...c.cond, require_flag: e.target.value.trim() },
                                }))
                              }
                              placeholder="可选旗标"
                            />
                          </Field>
                        </div>

                        {/* Effects List (Untruncated Selects + Boolean set_flag toggle) */}
                        <div className="flex flex-col gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                              选项效果 (effects)
                            </span>
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                updateChoice(cIdx, (c) => ({
                                  ...c,
                                  effects: [...c.effects, { type: "add_gold", value: "5" }],
                                }))
                              }
                            >
                              <Plus size={11} />
                              添加效果
                            </Button>
                          </div>

                          {ch.effects.length === 0 ? (
                            <div className="text-[11px] text-[var(--text-dim)]">暂无效果</div>
                          ) : (
                            <div className="flex flex-col gap-1.5">
                              {ch.effects.map((ef, eIdx) => {
                                const def =
                                  STORY_EFFECT_TYPES.find((t) => t.value === ef.type) ||
                                  STORY_EFFECT_TYPES[0];
                                const isSetFlag = ef.type === "set_flag";
                                const flagBool = ef.flag_value !== false;

                                return (
                                  <div
                                    key={`ef-${eIdx}`}
                                    className="flex items-center gap-1.5 flex-wrap sm:flex-nowrap"
                                  >
                                    <Select
                                      mono
                                      compact
                                      value={ef.type}
                                      onChange={(e) => {
                                        const nextType = e.target.value;
                                        updateEffect(cIdx, eIdx, (prev) =>
                                          nextType === "set_flag"
                                            ? {
                                                type: "set_flag",
                                                flag: String(prev.flag ?? prev.value ?? ""),
                                                value: String(prev.flag ?? prev.value ?? ""),
                                                flag_value: prev.flag_value !== false,
                                              }
                                            : { type: nextType, value: prev.value },
                                        );
                                      }}
                                      className="!w-[236px] shrink-0"
                                    >
                                      {STORY_EFFECT_TYPES.map((t) => (
                                        <option key={t.value} value={t.value}>
                                          {t.label}
                                        </option>
                                      ))}
                                    </Select>

                                    {isSetFlag ? (
                                      <>
                                        <Input
                                          mono
                                          compact
                                          value={ef.flag ?? ef.value ?? ""}
                                          onChange={(e) =>
                                            updateEffect(cIdx, eIdx, (prev) => ({
                                              ...prev,
                                              flag: e.target.value,
                                              value: e.target.value,
                                            }))
                                          }
                                          placeholder={def.placeholder}
                                          className="flex-1 min-w-[110px]"
                                        />
                                        <button
                                          type="button"
                                          onClick={() =>
                                            updateEffect(cIdx, eIdx, (prev) => ({
                                              ...prev,
                                              flag_value: !(prev.flag_value !== false),
                                            }))
                                          }
                                          title="切换 set_flag 布尔值 (true / false)"
                                          className={`ak-mono h-[28px] px-2.5 text-[11px] font-semibold rounded-[2px] border shrink-0 transition-colors cursor-pointer ${
                                            flagBool
                                              ? "bg-[var(--accent-emerald-soft)] text-[var(--accent-emerald)] border-[var(--accent-emerald-border)]"
                                              : "bg-[var(--accent-crimson-soft)] text-[var(--accent-crimson)] border-[var(--accent-crimson-border)]"
                                          }`}
                                        >
                                          {flagBool ? "true" : "false"}
                                        </button>
                                      </>
                                    ) : (
                                      <Input
                                        mono
                                        compact
                                        value={ef.value}
                                        onChange={(e) =>
                                          updateEffect(cIdx, eIdx, (prev) => ({
                                            ...prev,
                                            value: e.target.value,
                                          }))
                                        }
                                        placeholder={def.placeholder}
                                        className="flex-1 min-w-[100px]"
                                      />
                                    )}

                                    <Button
                                      variant="danger"
                                      size="xs"
                                      onClick={() =>
                                        updateChoice(cIdx, (c) => ({
                                          ...c,
                                          effects: c.effects.filter((_, idx) => idx !== eIdx),
                                        }))
                                      }
                                      title="删除此效果"
                                    >
                                      <X size={11} />
                                    </Button>
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </Panel>

        {/* Column 3: Live Arknights Encounter Terminal Preview */}
        <div className="min-h-0 h-full">
          <StoryEncounterPreview
            story={story}
            scene={currentScene}
            context={previewContext}
            contextSource={previewSource}
            previewLoading={previewLoading}
            simFlags={simFlags}
            simContextDelta={simDelta}
            onSyncServerPreview={() => void syncServerPreview(originalId || story.id.trim(), false)}
            onResetSim={resetSimulation}
            onSimulateChoice={handleSimulateChoice}
            onJumpScene={handleJumpScene}
          />
        </div>
      </div>
    </div>
  );
}
