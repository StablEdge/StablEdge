/**
 * 任务双向同步的前端状态：各平台的连接 / 绑定 / 出站状态，以及收件箱里的冲突提示。
 *
 * 真相在宿主（`issues.db` + OS Keyring）；这里只缓存读到的结果，凭据从不进 store。
 * 宿主广播 `ISSUE_SYNC_CHANGED` 时重读。账号作用域代号变了，迟到的结果直接丢弃。
 */
import { create } from "zustand";
import type {
  IssueSyncBinding,
  IssueSyncConflict,
  IssueSyncPlatformInfo,
  IssueSyncTargetOption,
  IssueSyncVerifyResult,
} from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { ISSUE_SYNC_NEW_BINDING_REVISION } from "./constants";
import type { IssueSyncRoute, IssueSyncRouteState } from "./syncRouteLogic";

export interface IssueSyncBindingDraft {
  platform: string;
  target: string;
  options: Record<string, string>;
  enabled: boolean;
}

interface IssueSyncState {
  platforms: IssueSyncPlatformInfo[];
  conflicts: IssueSyncConflict[];
  loaded: boolean;
  loadError: unknown;

  refresh: () => Promise<void>;
  refreshConflicts: () => Promise<void>;
  /** 只把填了的字段交给宿主；空串字段宿主保持原值。 */
  saveCredentials: (platform: string, fields: Record<string, string>) => Promise<void>;
  verify: (
    platform: string,
    target: string,
    options: Record<string, string>,
  ) => Promise<IssueSyncVerifyResult>;
  /** `options` 只带凭证类型（飞书项目「开发调试凭证」），其余键宿主忽略。 */
  targets: (platform: string, options?: Record<string, string>) => Promise<IssueSyncTargetOption[]>;
  /** 飞书项目：所选空间下未禁用的工作项类型（`target` 是类型 key）。 */
  workItemTypes: (
    platform: string,
    target: string,
    options?: Record<string, string>,
  ) => Promise<IssueSyncTargetOption[]>;
  /** 带上读到的绑定版本号保存；对不上宿主返回 `ISSUE_SYNC_CONFLICT`。 */
  saveBinding: (draft: IssueSyncBindingDraft) => Promise<IssueSyncBinding>;
  retry: (platform: string) => Promise<number>;
  disconnect: (platform: string) => Promise<void>;
  dismissConflict: (id: string) => Promise<void>;
  /** Q307：任务的「同步到」与已有远端对象；不进 store，详情各自持有。 */
  routeGet: (issueId: string) => Promise<IssueSyncRouteState>;
  /** Q307：`routes` 0 条为内置、1 条为已启用平台；去掉的平台远端保留、不再更新。 */
  routeSet: (issueId: string, routes: IssueSyncRoute[]) => Promise<IssueSyncRouteState>;
}

const INITIAL = {
  platforms: [] as IssueSyncPlatformInfo[],
  conflicts: [] as IssueSyncConflict[],
  loaded: false,
  loadError: null as unknown,
};

/** 去掉空串字段：没填的不提交（宿主也会忽略，但少传一份更干净）。 */
export function filledFields(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(fields)
      .map(([key, value]) => [key, value.trim()] as const)
      .filter(([, value]) => value.length > 0),
  );
}

export const useIssueSyncStore = create<IssueSyncState>()((set, get) => ({
  ...INITIAL,

  refresh: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const platforms = await invokeCmd(CMD.ISSUE_SYNC_PLATFORMS);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({ platforms, loaded: true, loadError: null });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn("[issue-sync] refresh failed", error);
      set({ loaded: true, loadError: error });
    }
  },

  refreshConflicts: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const conflicts = await invokeCmd(CMD.ISSUE_SYNC_CONFLICTS);
      if (isCurrentAccountScopeGeneration(generation)) set({ conflicts });
    } catch (error) {
      logger.warn("[issue-sync] conflicts refresh failed", error);
    }
  },

  saveCredentials: async (platform, fields) => {
    await invokeCmd(CMD.ISSUE_SYNC_CREDENTIALS_SAVE, {
      platform,
      fields: filledFields(fields),
      scopeToken: requireAccountScopeToken(),
    });
    await get().refresh();
  },

  verify: (platform, target, options) =>
    invokeCmd(CMD.ISSUE_SYNC_VERIFY, {
      platform,
      target,
      options,
      scopeToken: requireAccountScopeToken(),
    }),

  targets: (platform, options = {}) =>
    invokeCmd(CMD.ISSUE_SYNC_TARGETS, {
      platform,
      options,
      scopeToken: requireAccountScopeToken(),
    }),

  workItemTypes: (platform, target, options = {}) =>
    invokeCmd(CMD.ISSUE_SYNC_WORK_ITEM_TYPES, {
      platform,
      target: target.trim(),
      options,
      scopeToken: requireAccountScopeToken(),
    }),

  saveBinding: async (draft) => {
    const current = get().platforms.find((p) => p.platform === draft.platform)?.binding;
    try {
      return await invokeCmd(CMD.ISSUE_SYNC_BINDING_SAVE, {
        input: {
          platform: draft.platform,
          target: draft.target.trim(),
          options: filledFields(draft.options),
          enabled: draft.enabled,
          baseRevision: current?.revision ?? ISSUE_SYNC_NEW_BINDING_REVISION,
        },
        scopeToken: requireAccountScopeToken(),
      });
    } finally {
      // 成功或版本号对不上都要重读，下一次保存才带最新的版本号。
      await get().refresh();
    }
  },

  retry: async (platform) => {
    const count = await invokeCmd(CMD.ISSUE_SYNC_RETRY, {
      platform,
      scopeToken: requireAccountScopeToken(),
    });
    await get().refresh();
    return count;
  },

  disconnect: async (platform) => {
    await invokeCmd(CMD.ISSUE_SYNC_DISCONNECT, {
      platform,
      scopeToken: requireAccountScopeToken(),
    });
    await get().refresh();
  },

  dismissConflict: async (id) => {
    await invokeCmd(CMD.ISSUE_SYNC_CONFLICT_DISMISS, {
      id,
      scopeToken: requireAccountScopeToken(),
    });
    set((state) => ({ conflicts: state.conflicts.filter((c) => c.id !== id) }));
  },

  routeGet: (issueId) => invokeCmd(CMD.ISSUE_SYNC_ROUTE_GET, { issueId }),

  routeSet: (issueId, routes) =>
    invokeCmd(CMD.ISSUE_SYNC_ROUTE_SET, {
      issueId,
      routes,
      scopeToken: requireAccountScopeToken(),
    }),
}));
