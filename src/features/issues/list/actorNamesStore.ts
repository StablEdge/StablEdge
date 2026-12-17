/**
 * 任务发起人显示名（待办历史 F5「按对方搜索」）：从待接入转来的任务，发起人名字只在宿主的接入记录里
 *（`issue_actor_names`），任务行上没有。待办页搜索时拼进去，能按同事 / 渠道发消息人的名字搜到。
 *
 * 什么时候重读：进待办页、列表里「从待接入转来的任务」那一组变了（`useIssueListPage` 按任务 id 算键）。
 * 失败时保留上次拿到的，安静降级，搜索只是少几个名字；换号后发起时的作用域已过期的结果直接丢掉。
 */
import { create } from "zustand";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";

/** 任务 id → 发起人显示名。 */
export type ActorNames = ReadonlyMap<string, string>;

interface ActorNamesState {
  names: ActorNames;
  refresh: () => Promise<void>;
}

const NO_NAMES: ActorNames = new Map();

export const useActorNamesStore = create<ActorNamesState>()((set) => ({
  names: NO_NAMES,
  refresh: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const list = await invokeCmd(CMD.ISSUE_ACTOR_NAMES);
      if (!isCurrentAccountScopeGeneration(generation) || !Array.isArray(list)) return;
      set({ names: new Map(list.map((item) => [item.issueId, item.actorDisplay])) });
    } catch (error) {
      logger.warn("[issues] actor names load failed", error);
    }
  },
}));
