/**
 * 无界面插件（有 Worker 与 Skill、没有工作区）的接入方式。
 *
 * - 按需（默认）：在顶栏「插件」菜单里为当前对话点亮后，才随消息签发给 Agent；
 * - 常驻：每轮对话都签发，顶栏右侧显示它的图标与呼吸灯。
 *
 * 常驻名单存在宿主（远程对话也按它签发），这里的 `modes` 只是它的镜像；本对话点亮的插件
 * 仍存在本地。Host 只按点名收窄 Activation 绑定，不会因此扩大权限。
 *
 * 除常驻外，一切插件接入都要有对话锚点：按需插件记在 `activatedByThread`，工作区插件块
 * 记在 `surfaceAnchors`（在哪个对话里打开就只签给哪个对话）。草稿里的锚点只在草稿变成
 * 真实对话时迁入它（`adoptDraft`），绝不并入别的对话。
 *
 * 外置窗口插件（至少一个 workspace 有主窗口）也用「常驻 / 手动」（用户 11-14 定）：常驻是随应用启动
 * 打开主窗口，手动是在输入框上方的「能力」里点开。它们共用 `setMode` 与宿主的同一对命令，
 * 宿主按清单分流到另一份名单、返回两份的并集，所以 `modes` 里也会有它们；但它们不接入 Agent，
 * 不进 `catalog`（`mapActivatablePlugins` 见到工作区就排除）。
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { KnowledgePlugin } from "../../entities/knowledge-plugin/model";
import type { PluginI18n, PluginRecord } from "../../generated/commands";
import { listResidentPlugins, setPluginResident } from "../../platform/pluginWorkers";
import { PERSIST_KEY } from "../../platform/storage";
import { scopedPersistStorage } from "../../platform/scopedStorage";

export type PluginActivationMode = "resident" | "on_demand";

/** 尚未进入某个对话（新对话草稿）时的激活集合。首次发送时并入真实对话。 */
export const DRAFT_ACTIVATION_KEY = "__draft__";

/** 对话的锚点键；没有 id 的新对话草稿落到草稿键。 */
export function activationThreadKey(threadId: string | null | undefined): string {
  return threadId || DRAFT_ACTIVATION_KEY;
}

/** 只保留最近这么多个对话的激活记录，避免持久化无限增长。 */
const MAX_ACTIVATED_THREADS = 200;

export interface ActivatablePlugin {
  pluginId: string;
  pluginName: string;
  pluginDisplayName: string | null;
  i18n: PluginI18n | null;
  hasIcon: boolean;
}

export interface PluginActivationState {
  catalog: ActivatablePlugin[];
  modes: Record<string, PluginActivationMode>;
  activatedByThread: Record<string, string[]>;
  /** 工作区插件块（leafId）→ 锚定的对话键；只随该对话的消息签发给 Agent。 */
  surfaceAnchors: Record<string, string>;
  setCatalog: (catalog: ActivatablePlugin[]) => void;
  /** 从宿主读常驻名单。宿主名单为空而本地留有旧版常驻设置时，先迁移过去。 */
  loadResident: () => Promise<void>;
  setMode: (pluginId: string, mode: PluginActivationMode) => Promise<void>;
  toggleForThread: (threadKey: string, pluginId: string) => void;
  /**
   * 输入框「/」点名的插件：并入本对话点亮集合（只增不减，与选择器共用 `activatedByThread`）。
   * 只收目录里的按需插件；有工作区的插件由宿主随面板签发，不在这里点亮。
   */
  activateForThread: (threadKey: string, pluginIds: readonly string[]) => void;
  /** 发送时取本对话点亮的 id（常驻由宿主并入）。 */
  consumeForSend: (threadId: string) => string[];
  /** 草稿刚变成真实对话：把草稿里点亮的插件与锚定的插件块迁入它。 */
  adoptDraft: (threadId: string) => void;
  anchorSurface: (leafId: string, threadKey: string) => void;
  /** 不传时清空全部锚点（关闭所有插件块）。 */
  releaseSurfaces: (leafIds?: string[]) => void;
}

function residentModes(ids: string[]): Record<string, PluginActivationMode> {
  return Object.fromEntries(ids.map((id) => [id, "resident" as const]));
}

type ManifestShape = PluginRecord["manifest"] & {
  contributions?: {
    workspaces?: unknown[];
    skills?: unknown[];
    resources?: Array<{ id: string }>;
  } | null;
  workspaces?: unknown[];
  workers?: unknown[];
};

/** 与 Host 签发 Activation 的条件对齐：已启用、有 Worker、有 Skill、没有工作区。 */
export function mapActivatablePlugins(records: PluginRecord[]): ActivatablePlugin[] {
  return records.flatMap<ActivatablePlugin>((record) => {
    const manifest = record.manifest as ManifestShape;
    const workspaces = manifest.contributions?.workspaces ?? manifest.workspaces ?? [];
    const hasSkill =
      Boolean(manifest.agent_integration) || (manifest.contributions?.skills ?? []).length > 0;
    if (
      record.status !== "enabled" ||
      (manifest.workers ?? []).length === 0 ||
      !hasSkill ||
      workspaces.length > 0
    ) {
      return [];
    }
    const iconId = manifest.icon?.resource_id;
    return [
      {
        pluginId: record.plugin_id,
        pluginName: manifest.name,
        pluginDisplayName: manifest.display_name ?? null,
        i18n: manifest.i18n ?? null,
        hasIcon: Boolean(
          iconId && (manifest.contributions?.resources ?? []).some((item) => item.id === iconId),
        ),
      },
    ];
  });
}

/** 设置页插件详情用的同一判断：有工作区的插件随面板打开绑定，不需要接入方式。 */
export function isActivatablePlugin(plugin: KnowledgePlugin): boolean {
  return plugin.workers.length > 0 && plugin.hasSkills && !plugin.hasWorkspaces;
}

/** 外置窗口插件：至少一个 workspace 有主窗口（与宿主分流到窗口常驻名单的口径一致）。 */
export function isWindowLaunchPlugin(
  plugin: Pick<KnowledgePlugin, "launchWindowWorkspaceIds">,
): boolean {
  return (plugin.launchWindowWorkspaceIds ?? []).length > 0;
}

/** 设置页是否给这个插件显示「常驻 / 按需（手动）」。 */
export function showsActivationModeField(plugin: KnowledgePlugin): boolean {
  return isActivatablePlugin(plugin) || isWindowLaunchPlugin(plugin);
}

export function activationMode(
  state: Pick<PluginActivationState, "modes">,
  pluginId: string,
): PluginActivationMode {
  return state.modes[pluginId] ?? "on_demand";
}

export function residentPlugins(
  state: Pick<PluginActivationState, "catalog" | "modes">,
): ActivatablePlugin[] {
  return state.catalog.filter((plugin) => activationMode(state, plugin.pluginId) === "resident");
}

export function threadActivatedIds(
  state: Pick<PluginActivationState, "activatedByThread">,
  threadKey: string,
): string[] {
  return state.activatedByThread[threadKey] ?? [];
}

function withThread(
  activatedByThread: Record<string, string[]>,
  threadKey: string,
  ids: string[],
): Record<string, string[]> {
  const next = { ...activatedByThread };
  delete next[threadKey];
  if (ids.length > 0) next[threadKey] = ids;
  const keys = Object.keys(next);
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_ACTIVATED_THREADS))) {
    delete next[key];
  }
  return next;
}

export const usePluginActivationStore = create<PluginActivationState>()(
  persist(
    (set, get) => ({
      catalog: [],
      modes: {},
      activatedByThread: {},
      surfaceAnchors: {},
      setCatalog: (catalog) => set({ catalog }),
      loadResident: async () => {
        let ids = await listResidentPlugins();
        if (ids.length === 0) {
          const legacy = Object.keys(get().modes).filter(
            (pluginId) => get().modes[pluginId] === "resident",
          );
          for (const pluginId of legacy) {
            // 已卸载或停用的插件宿主会拒绝设为常驻，跳过即可。
            ids = await setPluginResident(pluginId, true).catch(() => ids);
          }
        }
        set({ modes: residentModes(ids) });
      },
      setMode: async (pluginId, mode) => {
        const ids = await setPluginResident(pluginId, mode === "resident");
        set({ modes: residentModes(ids) });
      },
      toggleForThread: (threadKey, pluginId) =>
        set((state) => {
          const current = threadActivatedIds(state, threadKey);
          const ids = current.includes(pluginId)
            ? current.filter((id) => id !== pluginId)
            : [...current, pluginId];
          return { activatedByThread: withThread(state.activatedByThread, threadKey, ids) };
        }),
      activateForThread: (threadKey, pluginIds) =>
        set((state) => {
          const known = new Set(state.catalog.map((plugin) => plugin.pluginId));
          const current = threadActivatedIds(state, threadKey);
          const added = pluginIds.filter((id) => known.has(id) && !current.includes(id));
          if (added.length === 0) return {};
          const ids = [...current, ...new Set(added)];
          return { activatedByThread: withThread(state.activatedByThread, threadKey, ids) };
        }),
      consumeForSend: (threadId) => threadActivatedIds(get(), threadId),
      adoptDraft: (threadId) =>
        set((state) => {
          if (threadId === DRAFT_ACTIVATION_KEY) return {};
          const draft = threadActivatedIds(state, DRAFT_ACTIVATION_KEY);
          const ids = [...new Set([...threadActivatedIds(state, threadId), ...draft])];
          const surfaceAnchors = Object.fromEntries(
            Object.entries(state.surfaceAnchors).map(([leafId, key]) => [
              leafId,
              key === DRAFT_ACTIVATION_KEY ? threadId : key,
            ]),
          );
          return {
            activatedByThread: withThread(
              withThread(state.activatedByThread, DRAFT_ACTIVATION_KEY, []),
              threadId,
              ids,
            ),
            surfaceAnchors,
          };
        }),
      anchorSurface: (leafId, threadKey) =>
        set((state) =>
          state.surfaceAnchors[leafId] === threadKey
            ? {}
            : { surfaceAnchors: { ...state.surfaceAnchors, [leafId]: threadKey } },
        ),
      releaseSurfaces: (leafIds) =>
        set((state) => {
          if (!leafIds) return { surfaceAnchors: {} };
          const surfaceAnchors = { ...state.surfaceAnchors };
          for (const leafId of leafIds) delete surfaceAnchors[leafId];
          return { surfaceAnchors };
        }),
    }),
    {
      name: PERSIST_KEY.PLUGIN_ACTIVATION_V1,
      storage: createJSONStorage(() => scopedPersistStorage),
      partialize: (state) => ({
        activatedByThread: state.activatedByThread,
        surfaceAnchors: state.surfaceAnchors,
      }),
    },
  ),
);
