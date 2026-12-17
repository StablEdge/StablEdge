/**
 * 专注对话的状态。
 *
 * - 设定：每条对话锁定哪些画面、开始专注时用的工作要求、输入框里还没开始的工作要求草稿。
 *   存在宿主 `focus.db`（读写见 `focusPersistence`），登录作用域就绪后才读进来（`hydrated`）。
 *   新对话草稿记在 `DRAFT_FOCUS_KEY` 下，首次发送时并入真实对话（同插件激活的做法）；
 * - 版本：每次真正开始专注时宿主记一版工作要求，跨对话可选用；
 * - 专注（运行时）：开始后每个画面各开一个宿主盯梢，画面变化与盯梢停止由
 *   `useFocusHostEvents` 转进来，按 `watch_id` 认领。盯的终端随开始 / 结束一起走，
 *   运行时状态在 `focusTerminalStore`。
 */
import { create } from "zustand";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import type {
  FocusChangePayload,
  FocusStopReason,
  FocusTurnRequest,
  FocusWatchStoppedPayload,
  PixelRect,
} from "../../generated/commands";
import {
  displayCandidate,
  reconcileTargets,
  targetKey,
  windowCandidate,
  type FocusCandidate,
  type FocusTarget,
} from "./focusTargets";
import { normalizeRegions, type FocusRegions } from "./focusRegions";
import { moveFocusThread, recordFocusVersion, type FocusPromptVersion } from "./focusRecords";
import {
  DEFAULT_TERMINAL_RULES,
  type FocusTerminalRules,
  type FocusTerminalTarget,
} from "./focusTerminals";
import { useFocusTerminalStore } from "./focusTerminalStore";
import type { FocusFileTarget } from "./focusFiles";
import { useFocusFileStore } from "./focusFileStore";
import type { FocusRemoteConfig } from "./focusRemote";
import { useFocusRemoteStore } from "./focusRemoteStore";
import type { FocusConfig } from "./focusConfig";

export type { FocusConfig } from "./focusConfig";

/** 新对话草稿的键；首次发送时并入真实对话。 */
export const DRAFT_FOCUS_KEY = "__draft__";
/** 变化记录最多留这么多条，旧的丢掉。 */
export const MAX_CHANGE_LOG = 200;
/** 同一画面的缩略图最快这么久刷一次：滚动的日志每秒都在变，没必要每次都取图。 */
export const PREVIEW_REFRESH_MS = 2000;
/** 与 sidecar `FOCUS_SYSTEM_PROMPT_MAX_CHARS` 一致。 */
export const FOCUS_SYSTEM_PROMPT_MAX_CHARS = 8000;
const PREVIEW_WIDTH = 360;

export interface FocusChangeEntry {
  id: number;
  at: number;
  watchId: string;
  region: PixelRect;
  changedCells: number;
  totalCells: number;
  forced: boolean;
}

export interface FocusWatch {
  watchId: string;
  candidate: FocusCandidate;
  /** 开始时的屏蔽设置；截图也按它处理，与盯梢看到的一致。 */
  regions: FocusRegions | null;
  stopped: { reason: FocusStopReason; message: string | null } | null;
  lastChangeAt: number | null;
}

export interface FocusSession {
  startedAt: number;
  watches: FocusWatch[];
  changes: FocusChangeEntry[];
}

interface FocusState {
  /** 宿主里的设定读进来了没有；没读进来之前不往宿主写，也不动输入框。 */
  hydrated: boolean;
  configByThread: Record<string, FocusConfig>;
  /** 所有对话的工作要求版本，新的在前。 */
  versions: FocusPromptVersion[];
  sessionByThread: Record<string, FocusSession>;
  candidates: FocusCandidate[];
  candidatesLoaded: boolean;
  loadingCandidates: boolean;
  /** key → 缩略图 data URL；`null` = 取不到（最小化、已关闭）。 */
  previews: Record<string, string | null>;
  startingThreads: string[];
  errorByThread: Record<string, string>;

  loadCandidates: () => Promise<void>;
  setTargets: (threadKey: string, targets: FocusCandidate[]) => void;
  /** 设某个目标的裁切与蒙版；`null` 或空设置 = 看整幅。 */
  setRegions: (threadKey: string, targetKey: string, regions: FocusRegions | null) => void;
  setSystemPrompt: (threadKey: string, systemPrompt: string) => void;
  setDraftPrompt: (threadKey: string, draftPrompt: string) => void;
  setTerminals: (threadKey: string, terminals: FocusTerminalTarget[]) => void;
  setTerminalRules: (threadKey: string, rules: FocusTerminalRules) => void;
  setFiles: (threadKey: string, files: FocusFileTarget[]) => void;
  setRemote: (threadKey: string, remote: FocusRemoteConfig) => void;
  start: (threadKey: string, solidWallpaper: boolean) => Promise<void>;
  stop: (threadKey: string) => Promise<void>;
  stopAll: () => Promise<void>;
  /** 发送专注轮次时取本对话的设定，并把草稿里的设定与专注并入该对话。 */
  consumeForSend: (threadId: string) => FocusTurnRequest;
  /** 记下一次变化，返回认领它的对话键；不是本窗口开的盯梢返回 `null`。 */
  handleChange: (payload: FocusChangePayload) => string | null;
  handleStopped: (payload: FocusWatchStoppedPayload) => void;
  clearError: (threadKey: string) => void;
}

export const EMPTY_FOCUS_CONFIG: FocusConfig = { targets: [], systemPrompt: "" };

export function focusConfig(
  state: Pick<FocusState, "configByThread">,
  threadKey: string,
): FocusConfig {
  return state.configByThread[threadKey] ?? EMPTY_FOCUS_CONFIG;
}

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  const { [key]: _dropped, ...rest } = record;
  return rest;
}

function withConfig(
  configs: Record<string, FocusConfig>,
  threadKey: string,
  config: FocusConfig,
): Record<string, FocusConfig> {
  return { ...configs, [threadKey]: config };
}

/** 把没在专注的对话里保存的画面对到新列出的候选上（重开应用后窗口句柄会变）。 */
export function reboundConfigs(
  configs: Record<string, FocusConfig>,
  sessions: Record<string, FocusSession>,
  candidates: FocusCandidate[],
): Record<string, FocusConfig> {
  let next = configs;
  for (const [key, config] of Object.entries(configs)) {
    if (sessions[key] || config.targets.length === 0) continue;
    const result = reconcileTargets(config.targets, config.regions ?? {}, candidates);
    if (!result.changed) continue;
    next = withConfig(next, key, { ...config, targets: result.targets, regions: result.regions });
  }
  return next;
}

let nextChangeId = 1;
const lastPreviewAt = new Map<string, number>();

async function fetchPreview(target: FocusTarget): Promise<string | null> {
  try {
    return await invokeCmd(CMD.FOCUS_PREVIEW, { target, maxWidth: PREVIEW_WIDTH });
  } catch (error) {
    logger.debug("focus preview unavailable:", error);
    return null;
  }
}

function stopWatches(watches: FocusWatch[]): Promise<unknown> {
  return Promise.all(
    watches
      .filter((w) => w.stopped === null)
      .map((w) =>
        invokeCmd(CMD.FOCUS_WATCH_STOP, { watchId: w.watchId }).catch((error) => {
          logger.warn("focus watch stop failed:", error);
          return false;
        }),
      ),
  );
}

export const useFocusStore = create<FocusState>()((set, get) => {
  const refreshPreview = async (candidate: FocusCandidate) => {
    lastPreviewAt.set(candidate.key, Date.now());
    const url = await fetchPreview(candidate.target);
    set((s) => ({ previews: { ...s.previews, [candidate.key]: url } }));
  };

  const findSession = (watchId: string): [string, FocusSession] | null => {
    for (const [key, session] of Object.entries(get().sessionByThread)) {
      if (session.watches.some((w) => w.watchId === watchId)) return [key, session];
    }
    return null;
  };

  const putSession = (threadKey: string, session: FocusSession) =>
    set((s) => ({ sessionByThread: { ...s.sessionByThread, [threadKey]: session } }));

  return {
    hydrated: false,
    configByThread: {},
    versions: [],
    sessionByThread: {},
    candidates: [],
    candidatesLoaded: false,
    loadingCandidates: false,
    previews: {},
    startingThreads: [],
    errorByThread: {},

    loadCandidates: async () => {
      if (get().loadingCandidates) return;
      set({ loadingCandidates: true });
      try {
        const list = await invokeCmd(CMD.FOCUS_LIST_TARGETS);
        const candidates = [
          ...list.displays.map(displayCandidate),
          ...list.windows.map(windowCandidate),
        ];
        set((s) => ({
          candidates,
          candidatesLoaded: true,
          configByThread: reboundConfigs(s.configByThread, s.sessionByThread, candidates),
        }));
        // 一张一张取：同时取几十张会让宿主一下子开满阻塞线程。
        for (const candidate of candidates) {
          if (candidate.kind === "window" && candidate.info.minimized) {
            set((s) => ({ previews: { ...s.previews, [candidate.key]: null } }));
            continue;
          }
          await refreshPreview(candidate);
        }
      } catch (e) {
        logger.warn("focus target list failed:", e);
        set({ candidatesLoaded: true });
      } finally {
        set({ loadingCandidates: false });
      }
    },

    setTargets: (threadKey, targets) =>
      set((s) => {
        const current = focusConfig(s, threadKey);
        const keys = new Set(targets.map((target) => target.key));
        const regions = Object.fromEntries(
          Object.entries(current.regions ?? {}).filter(([key]) => keys.has(key)),
        );
        return {
          configByThread: withConfig(s.configByThread, threadKey, {
            ...current,
            targets,
            regions,
          }),
        };
      }),

    setRegions: (threadKey, targetKey, regions) =>
      set((s) => {
        const current = focusConfig(s, threadKey);
        const next = without(current.regions ?? {}, targetKey);
        const normalized = normalizeRegions(regions);
        if (normalized) next[targetKey] = normalized;
        return {
          configByThread: withConfig(s.configByThread, threadKey, {
            ...current,
            regions: next,
          }),
        };
      }),

    setSystemPrompt: (threadKey, systemPrompt) =>
      set((s) => ({
        configByThread: withConfig(s.configByThread, threadKey, {
          ...focusConfig(s, threadKey),
          systemPrompt: systemPrompt.slice(0, FOCUS_SYSTEM_PROMPT_MAX_CHARS),
        }),
      })),

    setDraftPrompt: (threadKey, draftPrompt) => {
      const current = focusConfig(get(), threadKey);
      if ((current.draftPrompt ?? "") === draftPrompt) return;
      set((s) => ({
        configByThread: withConfig(s.configByThread, threadKey, { ...current, draftPrompt }),
      }));
    },

    setTerminals: (threadKey, terminals) =>
      set((s) => ({
        configByThread: withConfig(s.configByThread, threadKey, {
          ...focusConfig(s, threadKey),
          terminals,
        }),
      })),

    setTerminalRules: (threadKey, terminalRules) =>
      set((s) => ({
        configByThread: withConfig(s.configByThread, threadKey, {
          ...focusConfig(s, threadKey),
          terminalRules,
        }),
      })),

    setFiles: (threadKey, files) =>
      set((s) => ({
        configByThread: withConfig(s.configByThread, threadKey, {
          ...focusConfig(s, threadKey),
          files,
        }),
      })),

    setRemote: (threadKey, remote) =>
      set((s) => ({
        configByThread: withConfig(s.configByThread, threadKey, {
          ...focusConfig(s, threadKey),
          remote,
        }),
      })),

    start: async (threadKey, solidWallpaper) => {
      const state = get();
      if (state.sessionByThread[threadKey] || state.startingThreads.includes(threadKey)) return;
      const {
        targets,
        regions: regionsByKey,
        terminals = [],
        terminalRules = DEFAULT_TERMINAL_RULES,
        files = [],
        remote,
      } = focusConfig(state, threadKey);
      if (targets.length === 0 && terminals.length === 0 && files.length === 0) return;
      set((s) => ({
        startingThreads: [...s.startingThreads, threadKey],
        errorByThread: without(s.errorByThread, threadKey),
      }));
      const watches: FocusWatch[] = [];
      try {
        for (const candidate of targets) {
          const regions = normalizeRegions(regionsByKey?.[candidate.key]);
          const watchId = await invokeCmd(CMD.FOCUS_WATCH_START, {
            target: candidate.target,
            solidWallpaper,
            regions,
          });
          watches.push({ watchId, candidate, regions, stopped: null, lastChangeAt: null });
        }
        await useFocusTerminalStore.getState().startFor(threadKey, terminals, terminalRules);
        try {
          await useFocusFileStore.getState().startFor(threadKey, files, terminalRules);
          await useFocusRemoteStore.getState().bindFor(threadKey, remote);
        } catch (e) {
          await Promise.all([
            useFocusTerminalStore.getState().stopFor(threadKey),
            useFocusFileStore.getState().stopFor(threadKey),
          ]);
          throw e;
        }
        putSession(threadKey, { startedAt: Date.now(), watches, changes: [] });
        void recordFocusVersion(threadKey, focusConfig(get(), threadKey)).then((version) => {
          if (version) set((s) => ({ versions: [version, ...s.versions] }));
        });
      } catch (e) {
        // 已经开起来的要关掉，不然它们会在后台一直盯着、壁纸也换不回来。
        await stopWatches(watches);
        set((s) => ({ errorByThread: { ...s.errorByThread, [threadKey]: errMsg(e) } }));
      } finally {
        set((s) => ({ startingThreads: s.startingThreads.filter((k) => k !== threadKey) }));
      }
    },

    stop: async (threadKey) => {
      const session = get().sessionByThread[threadKey];
      if (!session) return;
      set((s) => ({ sessionByThread: without(s.sessionByThread, threadKey) }));
      await Promise.all([
        stopWatches(session.watches),
        useFocusTerminalStore.getState().stopFor(threadKey),
        useFocusFileStore.getState().stopFor(threadKey),
        useFocusRemoteStore.getState().unbindFor(threadKey),
      ]);
    },

    stopAll: async () => {
      const sessions = Object.values(get().sessionByThread);
      set({ sessionByThread: {} });
      await Promise.all([
        ...sessions.map((session) => stopWatches(session.watches)),
        useFocusTerminalStore.getState().stopAll(),
        useFocusFileStore.getState().stopAll(),
        useFocusRemoteStore.getState().unbindAll(),
      ]);
    },

    consumeForSend: (threadId) => {
      const state = get();
      const draftConfig = state.configByThread[DRAFT_FOCUS_KEY];
      const draftSession = state.sessionByThread[DRAFT_FOCUS_KEY];
      if (threadId !== DRAFT_FOCUS_KEY && (draftConfig || draftSession)) {
        set((s) => {
          let configs = without(s.configByThread, DRAFT_FOCUS_KEY);
          if (draftConfig && !configs[threadId]) {
            configs = withConfig(configs, threadId, draftConfig);
          }
          let sessions = s.sessionByThread;
          if (draftSession && !sessions[threadId]) {
            sessions = { ...without(sessions, DRAFT_FOCUS_KEY), [threadId]: draftSession };
          }
          const versions = s.versions.map((v) =>
            v.threadKey === DRAFT_FOCUS_KEY ? { ...v, threadKey: threadId } : v,
          );
          return { configByThread: configs, sessionByThread: sessions, versions };
        });
        moveFocusThread(DRAFT_FOCUS_KEY, threadId);
        if (draftSession) {
          useFocusTerminalStore.getState().moveThread(DRAFT_FOCUS_KEY, threadId);
          useFocusFileStore.getState().moveThread(DRAFT_FOCUS_KEY, threadId);
          useFocusRemoteStore.getState().moveThread(DRAFT_FOCUS_KEY, threadId);
        }
      }
      const system_prompt = focusConfig(get(), threadId).systemPrompt.trim();
      const terminals = useFocusTerminalStore.getState().turnTerminals(threadId);
      const remote = Boolean(useFocusRemoteStore.getState().byThread[threadId]);
      return {
        system_prompt,
        ...(terminals.length > 0 ? { terminals } : {}),
        ...(remote ? { remote } : {}),
      };
    },

    handleChange: (payload) => {
      const found = findSession(payload.watch_id);
      if (!found) return null;
      const [threadKey, session] = found;
      const watch = session.watches.find((w) => w.watchId === payload.watch_id)!;
      const now = Date.now();
      const entry: FocusChangeEntry = {
        id: nextChangeId++,
        at: now,
        watchId: payload.watch_id,
        region: payload.region,
        changedCells: payload.changed_cells,
        totalCells: payload.total_cells,
        forced: payload.forced,
      };
      putSession(threadKey, {
        ...session,
        watches: session.watches.map((w) =>
          w.watchId === payload.watch_id ? { ...w, lastChangeAt: now } : w,
        ),
        changes: [entry, ...session.changes].slice(0, MAX_CHANGE_LOG),
      });
      const key = targetKey(payload.target);
      if (now - (lastPreviewAt.get(key) ?? 0) >= PREVIEW_REFRESH_MS) {
        void refreshPreview(watch.candidate);
      }
      return threadKey;
    },

    handleStopped: (payload) => {
      const found = findSession(payload.watch_id);
      if (!found) return;
      const [threadKey, session] = found;
      putSession(threadKey, {
        ...session,
        watches: session.watches.map((w) =>
          w.watchId === payload.watch_id
            ? { ...w, stopped: { reason: payload.reason, message: payload.message || null } }
            : w,
        ),
      });
    },

    clearError: (threadKey) => set((s) => ({ errorByThread: without(s.errorByThread, threadKey) })),
  };
});
