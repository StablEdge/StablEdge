import { create } from "zustand";
import { captureAccountScopeToken } from "../platform/accountScope";
import { CommandError, invokeCommand } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { logger } from "../platform/log";

/** 偏好首次读取失败后，隔这么久再试一次（只重试一次）。 */
export const UI_PREF_LOAD_RETRY_DELAY_MS = 800;

interface UiPreferencesState {
  /** 只在偏好确实从磁盘读回来后为 true；读取失败保持 false。 */
  loaded: boolean;
  /**
   * 读取（含一次重试）都失败：界面以默认值继续，但不当作「读到了」——导览不激活，
   * `set()` 只改内存不落盘，免得默认值盖掉用户原来的偏好。重新 `load()` 成功后清除。
   */
  loadFailed: boolean;
  values: Record<string, string>;
  load: () => Promise<void>;
  get: (key: string, fallback: string) => string;
  set: (key: string, value: string) => void;
  /**
   * 宿主侧已经写好的偏好（`ui_pref_changed`，如纯终端改了默认 shell）：只改内存、不再写回；
   * 同一键还没落盘的本地修改作废（磁盘上已是更新的值）。
   */
  applyExternal: (key: string, value: string) => void;
}

const _debounceTimers: Record<string, ReturnType<typeof setTimeout>> = {};
/** 写进内存时没有账号作用域令牌、没排上保存的键：再次 set 同值时仍要落盘。 */
const _unsavedKeys = new Set<string>();
/** AppShell 与 I18nAppShell 挂载时都会调 `load()`：合并成一次读取，重试与告警也只走一遍。 */
let _loadFlight: Promise<void> | null = null;

async function readAllPrefs(): Promise<Record<string, string>> {
  const pairs = await invokeCommand<[string, string][]>(CMD.UI_PREF_LIST);
  const map: Record<string, string> = {};
  for (const [k, v] of pairs) map[k] = v;
  return map;
}

/** 只记错误码 / 类型，不带偏好值。 */
function describeLoadError(e: unknown): string {
  if (CommandError.is(e)) return `[${e.code}] ${e.message}`;
  return e instanceof Error ? e.name : typeof e;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * 测试用：取消所有还没到点的防抖保存。组件测试的全局 afterEach 调它，免得某个用例改了偏好、
 * 500ms 后定时器落在别的用例文件里，撞上那里不带 invokeCommand 的 invoke mock。
 */
export function cancelPendingUiPrefSavesForTest(): void {
  for (const key of Object.keys(_debounceTimers)) {
    clearTimeout(_debounceTimers[key]);
    delete _debounceTimers[key];
  }
  _unsavedKeys.clear();
}

export const useUiPreferences = create<UiPreferencesState>()((set, get) => {
  async function loadWithRetry(): Promise<void> {
    try {
      set({ loaded: true, loadFailed: false, values: await readAllPrefs() });
      return;
    } catch {
      await delay(UI_PREF_LOAD_RETRY_DELAY_MS);
    }
    try {
      set({ loaded: true, loadFailed: false, values: await readAllPrefs() });
    } catch (e) {
      logger.warn(
        `加载 UI 偏好失败（已重试 1 次），本次运行按默认值展示且不写回偏好: ${describeLoadError(e)}`,
      );
      set({ loaded: false, loadFailed: true });
    }
  }

  return {
    loaded: false,
    loadFailed: false,
    values: {},

    load: () => {
      _loadFlight ??= loadWithRetry().finally(() => {
        _loadFlight = null;
      });
      return _loadFlight;
    },

    get: (key, fallback) => {
      return get().values[key] ?? fallback;
    },

    set: (key, value) => {
      // 值没变不重排保存：已排的保存写的就是这个值，读取失败时本就不落盘。
      if (get().values[key] === value && !_unsavedKeys.has(key)) return;
      set((s) => ({ values: { ...s.values, [key]: value } }));
      if (_debounceTimers[key]) clearTimeout(_debounceTimers[key]);
      // 读取失败时内存里多是默认值，落盘会覆盖用户原有偏好：本次运行只改内存。
      if (get().loadFailed) return;
      const scopeToken = captureAccountScopeToken();
      if (!scopeToken) {
        _unsavedKeys.add(key);
        return;
      }
      _unsavedKeys.delete(key);
      _debounceTimers[key] = setTimeout(() => {
        if (get().loadFailed) return;
        invokeCommand<void>(CMD.UI_PREF_SET, { key, value, scopeToken }).catch((e) => {
          if (CommandError.is(e)) {
            logger.error(`保存 UI 偏好失败 [${e.code}] ${e.message}`);
          } else {
            logger.error("保存 UI 偏好失败:", e);
          }
        });
      }, 500);
    },

    applyExternal: (key, value) => {
      if (_debounceTimers[key]) {
        clearTimeout(_debounceTimers[key]);
        delete _debounceTimers[key];
      }
      _unsavedKeys.delete(key);
      if (get().values[key] === value) return;
      set((s) => ({ values: { ...s.values, [key]: value } }));
    },
  };
});
