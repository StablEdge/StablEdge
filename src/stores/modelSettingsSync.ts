import type { AccountScopeToken } from "../platform/accountScope";
import { CMD } from "../platform/commands";
import { invokeCmd } from "../platform/invoke";
import { logger } from "../platform/log";
import {
  SETTINGS_SECTION,
  subscribeSettingsChanged,
} from "../features/settings/useSettingsChanged";
import { syncFallbackModels } from "../features/chat/model-failover/fallbackChain";
import type { FallbackStore } from "../features/chat/model-failover/fallbackChain";
import { adoptLoadedAssignments } from "./modelAssignmentCommit";

type AssignmentStore = Parameters<typeof adoptLoadedAssignments>[0];

/** 第一次 `loadAssignments` 时才订阅，进程内只订一次（store 与窗口同生命周期，不退订）。 */
let subscribed = false;

/**
 * 别处（终端 `/settings models`）改了模型设置后重读：模型分配和兜底链都只读宿主、照常采纳，**不**做
 * `loadAssignments` 里的对账推送和兜底链迁移——那两步拿的是本地副本，此刻正是旧值，推上去会把终端
 * 刚写的改回去。
 */
export function ensureModelSettingsSync(store: AssignmentStore & FallbackStore): void {
  if (subscribed) return;
  subscribed = true;
  subscribeSettingsChanged([SETTINGS_SECTION.MODELS], () => {
    void invokeCmd(CMD.AGENT_MODEL_ASSIGNMENTS_GET)
      .then((resp) => adoptLoadedAssignments(store, store.getState().assignments, resp))
      .catch((error: unknown) => logger.warn("[models] 重读模型分配失败", error));
    void syncFallbackModels(store, null).catch((error: unknown) =>
      logger.warn("[models] 重读兜底模型链失败", error),
    );
  });
}

/**
 * `loadAssignments` 末尾同步兜底链（不等它）。兜底链以宿主为准：只在宿主还没存过时把本地那份迁过去
 * 一次，不再拿本地副本覆盖。
 */
export function migrateFallbackModels(
  store: FallbackStore,
  scopeToken: AccountScopeToken | null,
): void {
  void syncFallbackModels(store, scopeToken).catch((error: unknown) =>
    logger.warn("[models] 同步兜底模型链失败", error),
  );
}
