import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { captureAccountScopeToken } from "../platform/accountScope";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { PERSIST_KEY } from "../platform/storage";
import { DAB_ERROR_CODE, DabHttpError } from "../entities/errors";
import { onScopedStorageChange, scopedPersistStorage } from "../platform/scopedStorage";
import type { ChatModel, ModelPricing, ThinkingEffort } from "./modelCatalog";
import { isAutoModelKey } from "./modelCatalog";
import { parseModelCatalog } from "./modelCatalogParse";
import { fetchModelCatalog } from "./modelCatalogSource";
import {
  AGENT_SLOTS,
  assignmentsLoadErrorCode,
  assignmentsToWire,
  extractAssignmentsPayload,
  hasConcreteAssignment,
  pruneStaleSlotEfforts,
} from "./modelAssignments";
import type { AgentSlot, SlotEfforts } from "./modelAssignments";
import {
  adoptLoadedAssignments,
  commitAssignment,
  sanitizeForRepush,
} from "./modelAssignmentCommit";
import type { AssignmentCommitResult } from "./modelAssignmentCommit";
import { refreshModelMemory } from "./modelStorePrune";
import { ensureModelSettingsSync, migrateFallbackModels } from "./modelSettingsSync";
import { normalizeEffortByThread, withoutThreadEffort } from "./threadEffort";
import {
  normalizeFallbackModels,
  replaceFallbackModels,
} from "../features/chat/model-failover/fallbackChain";

export { AGENT_SLOTS, assignmentsToWire, extractAssignmentsPayload } from "./modelAssignments";
export type { AgentSlot, AssignmentWire, SlotEfforts } from "./modelAssignments";

export {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  getRingContextWindow,
  isAuthorizedModelKey,
  resolveModelEffort,
} from "./modelCatalog";
export type { ChatModel, ModelPricing, ThinkingEffort };

interface ModelState {
  models: ChatModel[];
  /** 目录声明的后继（已下架 key → 接替 key，只 1 跳）；不持久化，每次目录刷新重读。 */
  modelSuccessors: Record<string, string>;
  /**
   * 「最近使用」的模型：新标签 / 草稿对话的默认值，也是没有按 thread 记录时的回退。
   * 任一标签里选模型都会刷新它，但**不会**改变其它已钉住（`modelByThread` 有记录）
   * 的标签——每个标签自己的选择以 `modelByThread` 为准。
   */
  selectedModelKey: string;
  catalogStatus: "idle" | "ready" | "empty" | "unavailable";
  lastErrorCode: string | null;
  /**
   * 深度思考开关的「最近使用」默认值（持久化）。开（默认）时若该模型已选档位，则发
   * `thinking=enabled` + `reasoning_effort`；关则下发 `thinking="disabled"`
   * 强制关闭思考。与档位选择正交：开关决定"是否思考"，档位决定"思考强度"。
   * 按 thread 的实际取值见 `thinkingByThread`。
   */
  enableThinking: boolean;
  /**
   * 按对话（thread）记录的模型选择（持久化）。标签之间互不影响：A 里切到 M1，
   * B 仍保持自己的记录。没有记录的 thread 回退 `selectedModelKey`；对话首次进入
   * 视图时会把当时的默认值钉进来（`ensureThreadPinned`），之后别的标签再切模型
   * 也不会波及它。删除对话时清理（`forgetThread`）。
   */
  modelByThread: Record<string, string>;
  /** 按对话记录的深度思考开关（持久化），语义同 `modelByThread`。 */
  thinkingByThread: Record<string, boolean>;
  /**
   * 按模型记忆用户选定的思考强度档位 id（`model_key` → effort id）。切换
   * 模型时不清空，回到该模型时自动恢复上次选择；从未选过的模型不在表内
   * （展示与发送时通过模型元数据动态解析默认档，不把默认值固化到本地记忆）。
   * 档位是模型属性而非对话属性，继续跨 thread 共享。
   */
  effortByModel: Record<string, string>;
  /** 按对话记的思考强度（持久化），只有 Agent 新建的对话会记；口径见 `threadEffort.ts`。 */
  effortByThread: Record<string, string>;
  assignments: Record<AgentSlot, string>;
  /** 设置页各角色槽位的思考强度（不持久化：真源在宿主落盘的指派，每次加载从 sidecar 读）。 */
  slotEfforts: SlotEfforts;
  /** 上次读取指派失败的错误码（不持久化）；有值时 `assignments` 是本地旧值，未必在 sidecar 生效。 */
  assignmentsLoadError: string | null;
  /** 主模型失败时依次尝试的兜底模型链（以宿主为准；持久化那份只作升级时一次性迁移的来源）。 */
  fallbackModels: string[];
  /** 替换兜底链（写宿主，宿主推给 sidecar）；失败时回滚本地并抛出。 */
  setFallbackModels: (models: string[]) => Promise<void>;
  loading: boolean;
  loadModels: () => Promise<void>;
  loadAssignments: () => Promise<void>;
  /** 只改「最近使用」默认值；不动任何 thread 记录。草稿对话（无 threadId）用它。 */
  setSelectedModel: (key: string) => void;
  /** 选定模型 + 档位（原子）：切到该模型并记忆其档位选择（草稿 / 默认值口径）。 */
  selectModelEffort: (key: string, effortId: string) => void;
  setEnableThinking: (enabled: boolean) => void;
  /**
   * 按 thread 选模型：写入该 thread 记录并刷新「最近使用」默认值。`threadId` 为
   * null（草稿）时等价于 `setSelectedModel`。
   */
  setThreadModel: (threadId: string | null, key: string) => void;
  /** 按 thread 选模型 + 档位（原子）。 */
  selectThreadModelEffort: (threadId: string | null, key: string, effortId: string) => void;
  /** 按 thread 切深度思考开关；同时刷新默认值。`threadId` 为 null 时只改默认值。 */
  setThreadThinking: (threadId: string | null, enabled: boolean) => void;
  /**
   * 对话进入视图 / 首次发送时把当前默认值钉进该 thread（已有记录则不动）。
   * 这样"在 A 里切模型"不会通过默认值间接改掉尚未记录的 B。
   */
  ensureThreadPinned: (
    threadId: string,
    snapshot?: { modelKey?: string; enableThinking?: boolean },
  ) => void;
  /** 删除对话时清理其模型 / 思考记录。 */
  forgetThread: (threadId: string) => void;
  /** 设槽位模型（可同时设档位，原子提交），旁边已下架的槽清成跟随默认；见 `modelAssignmentCommit`。 */
  updateAssignment: (
    slot: AgentSlot,
    key: string,
    effortId?: string,
  ) => Promise<AssignmentCommitResult>;
}

/** 解析某个 thread 实际生效的模型 key：按 thread 记录优先，否则回退「最近使用」。 */
export function resolveThreadModelKey(
  state: Pick<ModelState, "modelByThread" | "selectedModelKey">,
  threadId: string | null | undefined,
): string {
  if (threadId) {
    const pinned = state.modelByThread[threadId];
    if (typeof pinned === "string" && pinned) return pinned;
  }
  return state.selectedModelKey;
}

/** 解析某个 thread 实际生效的深度思考开关：按 thread 记录优先，否则回退默认值。 */
export function resolveThreadThinking(
  state: Pick<ModelState, "thinkingByThread" | "enableThinking">,
  threadId: string | null | undefined,
): boolean {
  if (threadId) {
    const pinned = state.thinkingByThread[threadId];
    if (typeof pinned === "boolean") return pinned;
  }
  return state.enableThinking;
}

function normalizeModelKey(key: string): string {
  const trimmed = key.trim();
  return isAutoModelKey(trimmed) ? "" : trimmed;
}

// v3：新增按 thread 的 `modelByThread` / `thinkingByThread`；旧快照缺这两张表时补空表。
// v4：新增兜底模型链 `fallbackModels`；旧快照补空链。
export const MODEL_STORE_PERSIST_VERSION = 4;

export function migrateModelStorePersistedState(
  persisted: unknown,
  _persistedVersion?: number,
): unknown {
  if (!persisted || typeof persisted !== "object") return persisted;
  const state = persisted as Partial<ModelState>;
  const normalizePersistedKey = (value: unknown): string => {
    if (typeof value !== "string") return "";
    const normalized = value.trim();
    return isAutoModelKey(normalized) ? "" : normalized;
  };
  const assignments = state.assignments
    ? Object.fromEntries(
        AGENT_SLOTS.map((slot) => [slot, normalizePersistedKey(state.assignments?.[slot])]),
      )
    : undefined;
  const modelByThread: Record<string, string> = {};
  if (state.modelByThread && typeof state.modelByThread === "object") {
    for (const [threadId, key] of Object.entries(state.modelByThread)) {
      const normalized = normalizePersistedKey(key);
      if (threadId && normalized) modelByThread[threadId] = normalized;
    }
  }
  const thinkingByThread: Record<string, boolean> = {};
  if (state.thinkingByThread && typeof state.thinkingByThread === "object") {
    for (const [threadId, enabled] of Object.entries(state.thinkingByThread)) {
      if (threadId && typeof enabled === "boolean") thinkingByThread[threadId] = enabled;
    }
  }
  return {
    ...state,
    selectedModelKey: normalizePersistedKey(state.selectedModelKey),
    modelByThread,
    thinkingByThread,
    effortByThread: normalizeEffortByThread(state.effortByThread),
    fallbackModels: normalizeFallbackModels(state.fallbackModels),
    ...(assignments ? { assignments } : {}),
  };
}

export const MODEL_STORE_PERSIST_MIGRATION = {
  version: MODEL_STORE_PERSIST_VERSION,
  migrate: migrateModelStorePersistedState,
} as const;

export const useModelStore = create<ModelState>()(
  persist(
    (set) => ({
      models: [],
      modelSuccessors: {},
      selectedModelKey: "",
      catalogStatus: "idle",
      lastErrorCode: null,
      enableThinking: true,
      modelByThread: {},
      thinkingByThread: {},
      effortByModel: {},
      effortByThread: {},
      assignments: Object.fromEntries(
        AGENT_SLOTS.map((slot) => [slot, ""]),
      ) as ModelState["assignments"],
      slotEfforts: {},
      assignmentsLoadError: null,
      fallbackModels: [],
      loading: false,

      loadModels: async () => {
        set({ loading: true });
        try {
          const data = await fetchModelCatalog();
          const { models: mapped, successors } = parseModelCatalog(data);
          if (mapped.length > 0) {
            // 当前模型下架时的落点与提示见 refreshModelMemory（顺序见 modelFallbackOrder）。
            set({
              ...refreshModelMemory(useModelStore.getState(), mapped, successors),
              models: mapped,
              modelSuccessors: successors,
              catalogStatus: "ready",
              lastErrorCode: null,
            });
            void pruneStaleSlotEfforts(useModelStore);
          } else {
            set({
              models: [],
              modelSuccessors: {},
              selectedModelKey: "",
              catalogStatus: "empty",
              lastErrorCode: DAB_ERROR_CODE.MODEL_NOT_ASSIGNED,
            });
          }
        } catch (error) {
          set({
            catalogStatus: "unavailable",
            lastErrorCode: error instanceof DabHttpError ? error.code : null,
          });
        } finally {
          set({ loading: false });
        }
      },

      setSelectedModel: (key: string) => set({ selectedModelKey: normalizeModelKey(key) }),

      selectModelEffort: (key: string, effortId: string) =>
        set((state) => {
          const normalized = normalizeModelKey(key);
          return normalized
            ? {
                selectedModelKey: normalized,
                effortByModel: { ...state.effortByModel, [normalized]: effortId },
              }
            : { selectedModelKey: "" };
        }),

      setEnableThinking: (enabled: boolean) => set({ enableThinking: enabled }),

      setThreadModel: (threadId, key) =>
        set((state) => {
          const normalized = normalizeModelKey(key);
          if (!threadId) return { selectedModelKey: normalized };
          // 用户在这条对话里自己选了：对话记住的强度让位给用户的新选择。
          const effortByThread = withoutThreadEffort(state.effortByThread, threadId);
          if (!normalized) {
            const { [threadId]: _removed, ...rest } = state.modelByThread;
            return { selectedModelKey: "", modelByThread: rest, effortByThread };
          }
          return {
            selectedModelKey: normalized,
            modelByThread: { ...state.modelByThread, [threadId]: normalized },
            effortByThread,
          };
        }),

      selectThreadModelEffort: (threadId, key, effortId) =>
        set((state) => {
          const normalized = normalizeModelKey(key);
          const effortByThread = withoutThreadEffort(state.effortByThread, threadId);
          if (!normalized) {
            if (!threadId) return { selectedModelKey: "" };
            const { [threadId]: _removed, ...rest } = state.modelByThread;
            return { selectedModelKey: "", modelByThread: rest, effortByThread };
          }
          return {
            selectedModelKey: normalized,
            effortByModel: { ...state.effortByModel, [normalized]: effortId },
            effortByThread,
            ...(threadId
              ? { modelByThread: { ...state.modelByThread, [threadId]: normalized } }
              : {}),
          };
        }),

      setThreadThinking: (threadId, enabled) =>
        set((state) =>
          threadId
            ? {
                enableThinking: enabled,
                thinkingByThread: { ...state.thinkingByThread, [threadId]: enabled },
              }
            : { enableThinking: enabled },
        ),

      ensureThreadPinned: (threadId, snapshot) => {
        if (!threadId) return;
        set((state) => {
          const patch: Partial<ModelState> = {};
          if (!(threadId in state.modelByThread)) {
            const key = normalizeModelKey(snapshot?.modelKey ?? state.selectedModelKey);
            if (key) patch.modelByThread = { ...state.modelByThread, [threadId]: key };
          }
          if (!(threadId in state.thinkingByThread)) {
            patch.thinkingByThread = {
              ...state.thinkingByThread,
              [threadId]: snapshot?.enableThinking ?? state.enableThinking,
            };
          }
          return patch;
        });
      },

      forgetThread: (threadId) =>
        set((state) => {
          const effortByThread = withoutThreadEffort(state.effortByThread, threadId);
          if (
            !(threadId in state.modelByThread) &&
            !(threadId in state.thinkingByThread) &&
            effortByThread === state.effortByThread
          ) {
            return {};
          }
          const { [threadId]: _model, ...modelByThread } = state.modelByThread;
          const { [threadId]: _thinking, ...thinkingByThread } = state.thinkingByThread;
          return { modelByThread, thinkingByThread, effortByThread };
        }),

      loadAssignments: async () => {
        ensureModelSettingsSync(useModelStore);
        const scopeToken = captureAccountScopeToken();
        // 宿主落盘的指派会在 sidecar 就绪前推回去；这里的本地副本兜底（含宿主落盘之前
        // 的老数据迁移），没读进来之前不能拿空表去对账。
        if (!scopedPersistStorage.isHydrated(PERSIST_KEY.MODELS_STORAGE)) {
          await useModelStore.persist.rehydrate();
        }
        try {
          const resp = await invokeCmd(CMD.AGENT_MODEL_ASSIGNMENTS_GET);
          const data = extractAssignmentsPayload(resp);
          const state = useModelStore.getState();
          const current = state.assignments;
          const sidecarHasConcreteAssignment = Object.values(data).some(Boolean);
          if (scopeToken && !sidecarHasConcreteAssignment && hasConcreteAssignment(current)) {
            // 对账推送同样不能被已下架的槽整笔拖垮：先清成跟随默认。
            const updateResp = await invokeCmd(CMD.AGENT_MODEL_ASSIGNMENTS_UPDATE, {
              assignments: assignmentsToWire(sanitizeForRepush(current, state)),
              scopeToken,
            });
            adoptLoadedAssignments(useModelStore, current, updateResp);
          } else {
            adoptLoadedAssignments(useModelStore, current, resp);
          }
        } catch (error) {
          set({ assignmentsLoadError: assignmentsLoadErrorCode(error) });
        }
        void pruneStaleSlotEfforts(useModelStore);
        migrateFallbackModels(useModelStore, scopeToken);
      },

      // 返回类型要写明：这里引用了 useModelStore 自身，不写会形成循环推断，整个 store 的类型退化。
      setFallbackModels: (models): Promise<void> => replaceFallbackModels(useModelStore, models),

      updateAssignment: (slot, key, effortId): Promise<AssignmentCommitResult> =>
        commitAssignment(useModelStore, slot, key, effortId),
    }),
    {
      name: PERSIST_KEY.MODELS_STORAGE,
      storage: createJSONStorage(() => scopedPersistStorage),
      ...MODEL_STORE_PERSIST_MIGRATION,
      partialize: (state) => ({
        selectedModelKey: state.selectedModelKey,
        enableThinking: state.enableThinking,
        modelByThread: state.modelByThread,
        thinkingByThread: state.thinkingByThread,
        effortByModel: state.effortByModel,
        effortByThread: state.effortByThread,
        assignments: state.assignments,
        fallbackModels: state.fallbackModels,
      }),
    },
  ),
);

onScopedStorageChange(PERSIST_KEY.MODELS_STORAGE, () => void useModelStore.persist.rehydrate());
