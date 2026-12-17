/**
 * 专注设定与宿主 `focus.db` 之间的同步。
 *
 * 登录作用域就绪后 `hydrateFocusStore` 读一次（`rehydrateUserPersistedStores` 里调）；读进来
 * 之后哪个对话的设定变了就攒一小会儿写回那一行。没读进来之前不写，免得空状态盖掉库里的。
 *
 * 旧版把设定放在浏览器存储（`PERSIST_KEY.FOCUS_CONFIG_V1`），库里没有的对话从那里补一次。
 */
import { captureAccountScopeToken, type AccountScopeToken } from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { scopedLocalStorage } from "../../platform/scopedStorage";
import { PERSIST_KEY } from "../../platform/storage";
import {
  enqueueFocusWrite,
  focusConfigJson,
  parseFocusConfig,
  type FocusPromptVersion,
} from "./focusRecords";
import { reconcileTargets } from "./focusTargets";
import { focusConfig, reboundConfigs, useFocusStore, type FocusConfig } from "./focusStore";

/** 输入框每敲一个字都会改草稿，攒这么久再写。 */
export const FOCUS_PUT_DEBOUNCE_MS = 400;

const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;
let unsubscribe: (() => void) | null = null;

function flush(scopeToken: AccountScopeToken): void {
  timer = null;
  const keys = [...pending];
  pending.clear();
  const { configByThread } = useFocusStore.getState();
  for (const threadKey of keys) {
    const config = configByThread[threadKey];
    if (!config) continue;
    void enqueueFocusWrite(() =>
      invokeCmd(CMD.FOCUS_CONFIG_PUT, {
        threadKey,
        configJson: focusConfigJson(config),
        draftPrompt: config.draftPrompt ?? "",
        scopeToken,
      }),
    ).catch((error) => logger.warn("focus config save failed:", error));
  }
}

function schedule(keys: Iterable<string>): void {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  for (const key of keys) pending.add(key);
  if (pending.size === 0) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => flush(scopeToken), FOCUS_PUT_DEBOUNCE_MS);
}

function ensureSubscribed(): void {
  if (unsubscribe) return;
  unsubscribe = useFocusStore.subscribe((state, prev) => {
    if (!state.hydrated || !prev.hydrated || state.configByThread === prev.configByThread) return;
    schedule(
      Object.keys(state.configByThread).filter(
        (key) => state.configByThread[key] !== prev.configByThread[key],
      ),
    );
  });
}

function readLegacyConfigs(): Record<string, FocusConfig> {
  try {
    const raw = scopedLocalStorage.getItem(PERSIST_KEY.FOCUS_CONFIG_V1);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as { state?: { configByThread?: unknown } };
    const configs = parsed.state?.configByThread;
    if (!configs || typeof configs !== "object") return {};
    const result: Record<string, FocusConfig> = {};
    for (const [key, value] of Object.entries(configs)) {
      const config = parseFocusConfig(JSON.stringify(value));
      if (config) result[key] = config;
    }
    return result;
  } catch (error) {
    logger.warn("legacy focus config unreadable:", error);
    return {};
  }
}

/** 从宿主读设定与版本。读失败时保持未读状态，不往宿主写任何东西。 */
export async function hydrateFocusStore(): Promise<void> {
  if (!captureAccountScopeToken()) return;
  ensureSubscribed();
  try {
    const [records, versions] = await Promise.all([
      invokeCmd(CMD.FOCUS_CONFIG_LIST),
      invokeCmd(CMD.FOCUS_VERSION_LIST),
    ]);
    const fromHost: Record<string, FocusConfig> = {};
    for (const record of records) {
      const config = parseFocusConfig(record.configJson);
      if (config) fromHost[record.threadKey] = { ...config, draftPrompt: record.draftPrompt };
    }
    const legacy = readLegacyConfigs();
    const imported = Object.keys(legacy).filter((key) => !(key in fromHost));
    let local: string[] = [];
    useFocusStore.setState((s) => {
      local = Object.keys(s.configByThread);
      const merged = { ...legacy, ...fromHost, ...s.configByThread };
      return {
        hydrated: true,
        versions,
        configByThread: s.candidatesLoaded
          ? reboundConfigs(merged, s.sessionByThread, s.candidates)
          : merged,
      };
    });
    schedule([...imported, ...local]);
  } catch (error) {
    logger.warn("focus config load failed:", error);
  }
}

/** 登出或换账号：丢掉还没写出去的保存，下次 `hydrateFocusStore` 重新挂上。 */
export function resetFocusPersistence(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  pending.clear();
}

/** 选用一版：工作要求放回输入框，画面与屏蔽设置换成那一版的（对到当前还在的画面上）。 */
export function applyFocusVersion(threadKey: string, version: FocusPromptVersion): void {
  const stored = parseFocusConfig(version.configJson);
  useFocusStore.setState((s) => {
    const current = focusConfig(s, threadKey);
    let targets = stored?.targets ?? current.targets;
    let regions = stored?.regions ?? current.regions ?? {};
    if (s.candidatesLoaded)
      ({ targets, regions } = reconcileTargets(targets, regions, s.candidates));
    return {
      configByThread: {
        ...s.configByThread,
        [threadKey]: { ...current, targets, regions, draftPrompt: version.prompt },
      },
    };
  });
}

export async function deleteFocusVersion(id: string): Promise<void> {
  const scopeToken = captureAccountScopeToken();
  if (!scopeToken) return;
  await enqueueFocusWrite(() => invokeCmd(CMD.FOCUS_VERSION_DELETE, { id, scopeToken }));
  useFocusStore.setState((s) => ({ versions: s.versions.filter((v) => v.id !== id) }));
}
