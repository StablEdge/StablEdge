import { create } from "zustand";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";
import { requireAccountScopeToken, type AccountScopeToken } from "../platform/accountScope";
import {
  isStorageOverviewFresh,
  storageOverviewFromWire,
  type LoadStorageOverviewOptions,
  type StorageOverview,
} from "./storageOverview";
import {
  applyConfigPatch,
  saveRequestFromConfig,
  userConfigFromWire,
  type AccessScope,
  type UserConfig,
  type UserConfigPatch,
} from "./configWire";
import { enqueueConfigRead, enqueueConfigWrite, hasPendingConfigWrites } from "./configWriteQueue";
import {
  SETTINGS_SECTION,
  subscribeSettingsChanged,
} from "../features/settings/useSettingsChanged";
import type { CleanupResult, MigrateResult } from "../generated/commands";

export type { StorageOverview } from "./storageOverview";
export type {
  AccessScope,
  PromptOverride,
  PromptPipeline,
  UserConfig,
  UserConfigPatch,
} from "./configWire";

const CONFIG_LOAD_MAX_RETRIES = 10;
const CONFIG_LOAD_RETRY_DELAY_MS = 1500;

/** 用户配置里的这几组被改了（多半是终端 `/settings`）就重读。 */
const CONFIG_SECTIONS = [
  SETTINGS_SECTION.SAFETY,
  SETTINGS_SECTION.PROMPT_SUPPLEMENT,
  SETTINGS_SECTION.STORAGE,
] as const;

interface ConfigState {
  config: UserConfig | null;
  storageOverview: StorageOverview | null;
  /** 存储概览统计中（已有旧结果时照常显示旧结果）。 */
  storageOverviewLoading: boolean;
  /**
   * **仅**表示"配置还没到手"（`loadConfig` 在途）。写入类操作一律用
   * [`saving`]，不要复用这个标志：`AppShell` 把「没有配置」当成启动期门禁，
   * 会整棵卸载 `AppLayout` 显示全屏 spinner。保存一个开关就让主界面重挂
   * （编辑器标签、分屏、聊天树全部重建），用户看到的是"整个前端刷新了一遍"。
   */
  loading: boolean;
  /** 配置写入中（含排队）。局部 busy 用，**不**参与任何卸载子树的渲染分支。 */
  saving: boolean;
  error: string | null;

  loadConfig: () => Promise<void>;
  /** 结果在缓存期内且未 `force` 时不重新统计。 */
  loadStorageOverview: (options?: LoadStorageOverviewOptions) => Promise<void>;
  /**
   * 增量保存：只传要改的字段，或传一个基于宿主最新值计算字段的函数。
   *
   * 写入串行执行；轮到时先读宿主最新值做底稿再合并 patch，以宿主回包整份回填
   * store。**不要**把手里的整份 config 展开后传进来：那是旧快照，会把别处
   * （另一窗口、并发保存）刚写入的字段覆盖回去。失败时记日志、写 `error` 并抛出，
   * store 保持保存前的值，界面随之回到保存前。
   */
  saveConfig: (patch: UserConfigPatch) => Promise<void>;
  /**
   * 更新知识库路径。
   *
   * - `migrate=false`（仅改路径不搬数据）：不调宿主迁移，返回 null，调用方自行提示「路径已更新」。
   * - `migrate=true`：返回宿主 `storage_migrate` 的 `MigrateResult`。结果不带文案，调用方按字段拼提示：
   *   `backup_path`（旧目录改名成的备份）、`old_dir_left`（旧目录没能收尾、留在原处）。
   *
   * 迁移本身失败（目标不合法、有对话在跑、复制或核对失败等）抛 `SerializableError`，细分码见
   * `ERROR_CODES.STORAGE_MIGRATE_*`。
   */
  updateKbPath: (newPath: string, migrate: boolean) => Promise<MigrateResult | null>;
  /** 迁移插件数据目录；结果另有 `plugins_not_restarted`（没能重启的插件 id）。没有配置时返回 null。 */
  updatePluginDataPath: (newPath: string) => Promise<MigrateResult | null>;
  updateScope: (scope: AccessScope) => Promise<void>;
  /** 清过期产出；删不掉的日期目录跳过并计入 `failed_dirs`，其余照删。 */
  cleanupOldOutputs: () => Promise<CleanupResult>;
}

async function readHostConfig(): Promise<UserConfig> {
  return userConfigFromWire(await invokeCmd(CMD.STORAGE_USER_CONFIG_GET));
}

export const useConfigStore = create<ConfigState>((set, get) => {
  /**
   * 所有写入的统一外壳：令牌在发起时捕获（换号后排队中的旧写入会被宿主拒绝），
   * 任务进串行队列；失败只记日志与 `error`，不动 `config`。
   */
  const runWrite = <T>(task: (scopeToken: AccountScopeToken) => Promise<T>): Promise<T> => {
    set({ saving: true, error: null });
    let pending: Promise<T>;
    try {
      const scopeToken = requireAccountScopeToken();
      pending = enqueueConfigWrite(() => task(scopeToken));
    } catch (e) {
      pending = Promise.reject(e);
    }
    return pending.then(
      (value) => {
        set({ saving: hasPendingConfigWrites() });
        return value;
      },
      (e: unknown) => {
        logger.error("Failed to write user config:", e);
        set({ error: String(e), saving: hasPendingConfigWrites() });
        throw e;
      },
    );
  };

  const savePatch = async (scopeToken: AccountScopeToken, patch: UserConfigPatch) => {
    const merged = applyConfigPatch(await readHostConfig(), patch);
    const resp = await invokeCmd(CMD.STORAGE_USER_CONFIG_SAVE, {
      scopeToken,
      request: saveRequestFromConfig(merged),
    });
    // 以宿主回包为准而非乐观回填：白名单路径会被宿主 canonicalize、去重，
    // 访问范围等字段也只认宿主实际落盘的值。
    set({ config: userConfigFromWire(resp) });
  };

  // 迁移由宿主自己改写配置，前端只重读；重读失败时只把这一个字段补到 store
  // 当前值上（不回写宿主），迁移本身已经成功，不能报成失败。
  const reloadAfterMigrate = async (fallback: Partial<UserConfig>) => {
    try {
      set({ config: await readHostConfig() });
    } catch (e) {
      logger.warn("Failed to reload user config after migration:", e);
      const latest = get().config;
      if (latest) set({ config: { ...latest, ...fallback } });
    }
  };

  // 别处改了配置后的重读：不碰 `loading`（见上面的说明，它会让主界面整个重挂），
  // 进读队列保证不覆盖排队中的写入；失败只记 warn，留着旧值。
  const refreshAfterExternalChange = () => {
    void enqueueConfigRead(async () => {
      set({ config: await readHostConfig() });
    }).catch((e: unknown) => logger.warn("Failed to reload user config after change:", e));
  };
  // 第一次 loadConfig 时才订阅，进程内只订一次（store 与窗口同生命周期）。
  let subscribed = false;
  const ensureSubscribed = () => {
    if (subscribed) return;
    subscribed = true;
    subscribeSettingsChanged(CONFIG_SECTIONS, refreshAfterExternalChange);
  };

  return {
    config: null,
    storageOverview: null,
    storageOverviewLoading: false,
    loading: false,
    saving: false,
    error: null,

    loadConfig: async () => {
      ensureSubscribed();
      set({ loading: true, error: null });
      for (let attempt = 0; attempt < CONFIG_LOAD_MAX_RETRIES; attempt++) {
        try {
          // 读取也进队列并在队列内回填：不会与写入交错，旧读结果盖不掉新写入。
          await enqueueConfigRead(async () => {
            set({ config: await readHostConfig(), loading: false });
          });
          return;
        } catch (e) {
          if (attempt < CONFIG_LOAD_MAX_RETRIES - 1) {
            await new Promise((r) => setTimeout(r, CONFIG_LOAD_RETRY_DELAY_MS));
          } else {
            set({ error: String(e), loading: false });
          }
        }
      }
    },

    loadStorageOverview: async (options) => {
      const { storageOverview, storageOverviewLoading } = get();
      if (!options?.force) {
        if (storageOverviewLoading || isStorageOverviewFresh(storageOverview, Date.now())) return;
      }
      set({ storageOverviewLoading: true });
      try {
        const resp = await invokeCmd(CMD.STORAGE_OVERVIEW);
        set({ storageOverview: storageOverviewFromWire(resp, Date.now()) });
      } catch (e) {
        logger.warn("Failed to load storage overview:", e);
      } finally {
        set({ storageOverviewLoading: false });
      }
    },

    saveConfig: (patch) => runWrite((scopeToken) => savePatch(scopeToken, patch)),

    updateKbPath: async (newPath, migrate) => {
      if (!get().config) return null;
      return runWrite(async (scopeToken) => {
        if (!migrate) {
          await savePatch(scopeToken, { knowledgeBasePath: newPath });
          return null;
        }
        // 旧目录没能收尾时宿主仍返回成功（`old_dir_left` 有值），不会走 catch：结果原样交给调用方提示。
        const result = await invokeCmd(CMD.STORAGE_MIGRATE, {
          storageType: "knowledge_base",
          newPath,
          scopeToken,
        });
        await reloadAfterMigrate({ knowledgeBasePath: newPath });
        return result;
      });
    },

    updatePluginDataPath: async (newPath) => {
      if (!get().config) return null;
      return runWrite(async (scopeToken) => {
        const result = await invokeCmd(CMD.STORAGE_MIGRATE, {
          storageType: "plugin_data",
          newPath,
          scopeToken,
        });
        await reloadAfterMigrate({ pluginDataPath: newPath });
        return result;
      });
    },

    updateScope: (scope) => get().saveConfig({ accessScope: scope }),

    cleanupOldOutputs: async () => {
      const resp = await invokeCmd(CMD.AGENT_OUTPUT_CLEANUP, {
        scopeToken: requireAccountScopeToken(),
      });
      await get().loadStorageOverview({ force: true });
      return resp;
    },
  };
});
