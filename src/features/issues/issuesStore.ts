/**
 * 任务前端状态：全部任务、收件箱计数、当前打开的详情、档位策略。
 *
 * 真相在宿主 `issues.db`；这里只缓存读到的结果。宿主写完会广播 `ISSUE_CHANGED`，
 * 由 `useIssueHostEvents` 重读列表与已打开的详情。账号作用域代号变了，迟到的结果直接丢弃；
 * 登出时由 `resetUserStores` 重置。
 */
import { create } from "zustand";
import type {
  IssueCreateInput,
  IssueDetail,
  IssuePolicyInfo,
  IssueRecord,
  Outcome,
} from "../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import type { IssueReassignArgsInput } from "../../platform/issueCommands";
import { logger } from "../../platform/log";
import { syncColleagueTaskOnOpen } from "./colleague/colleagueSync";

interface IssuesState {
  issues: IssueRecord[];
  inboxCount: number;
  policy: IssuePolicyInfo | null;
  /** 详情页打开的任务 id 与读到的详情。 */
  openId: string | null;
  detail: IssueDetail | null;
  loaded: boolean;
  loadError: unknown;

  refresh: () => Promise<void>;
  loadPolicy: () => Promise<void>;
  open: (id: string | null) => Promise<void>;
  create: (input: IssueCreateInput) => Promise<IssueRecord>;
  reply: (id: string, text: string) => Promise<void>;
  review: (id: string, accept: boolean, reason: string) => Promise<void>;
  decideEscalation: (id: string, approve: boolean) => Promise<void>;
  stop: (id: string, reason: string) => Promise<void>;
  close: (id: string, outcome: Outcome, reason: string) => Promise<void>;
  resume: (id: string, note: string) => Promise<void>;
  retryDelivery: (id: string) => Promise<void>;
  /** Q322：本人负责、没有执行会话的任务「开始做 / 停下」（幂等）。 */
  selfStart: (id: string) => Promise<void>;
  selfStop: (id: string) => Promise<void>;
  /** 改负责人（自己 / Agent / 同事，Q175-D6）。 */
  reassign: (id: string, input: IssueReassignArgsInput) => Promise<void>;
  /** 待办上云 Q261：本机删除 / 恢复。 */
  remove: (id: string) => Promise<void>;
  restore: (id: string) => Promise<void>;
  /** 待办上云 Q242：标 / 取消私密。 */
  setPrivate: (id: string, value: boolean) => Promise<void>;
}

const INITIAL = {
  issues: [] as IssueRecord[],
  inboxCount: 0,
  policy: null as IssuePolicyInfo | null,
  openId: null as string | null,
  detail: null as IssueDetail | null,
  loaded: false,
  loadError: null as unknown,
};

export const useIssuesStore = create<IssuesState>()((set, get) => {
  /** 写命令返回新记录后，先就地替换列表里那一条，再重读（事件也会触发，重读是幂等的）。 */
  const applyRecord = async (record: IssueRecord) => {
    set((state) => ({
      issues: state.issues.some((issue) => issue.id === record.id)
        ? state.issues.map((issue) => (issue.id === record.id ? record : issue))
        : [record, ...state.issues],
    }));
    await get().refresh();
  };

  return {
    ...INITIAL,

    refresh: async () => {
      const generation = currentAccountScopeGeneration();
      try {
        const [issues, inbox] = await Promise.all([
          invokeCmd(CMD.ISSUE_LIST, { openOnly: false }),
          invokeCmd(CMD.ISSUE_INBOX),
        ]);
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set({ issues, inboxCount: inbox.count, loaded: true, loadError: null });
        const openId = get().openId;
        if (openId) {
          const detail = await invokeCmd(CMD.ISSUE_GET, { id: openId });
          if (isCurrentAccountScopeGeneration(generation) && get().openId === openId) {
            set({ detail });
          }
        }
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        logger.warn("[issues] refresh failed", error);
        set({ loaded: true, loadError: error });
      }
    },

    loadPolicy: async () => {
      if (get().policy) return;
      const policy = await invokeCmd(CMD.ISSUE_POLICY_GET);
      set({ policy });
    },

    open: async (id) => {
      set({ openId: id, detail: null });
      if (!id) return;
      const generation = currentAccountScopeGeneration();
      const detail = await invokeCmd(CMD.ISSUE_GET, { id });
      if (!isCurrentAccountScopeGeneration(generation) || get().openId !== id) return;
      set({ detail });
      // 同事负责的任务：节流拉一次远端状态；拉到变化后宿主广播 ISSUE_CHANGED，详情随之重读。
      void syncColleagueTaskOnOpen(detail.issue);
    },

    create: async (input) => {
      const record = await invokeCmd(CMD.ISSUE_CREATE, {
        input,
        scopeToken: requireAccountScopeToken(),
      });
      await applyRecord(record);
      return record;
    },

    reply: async (id, text) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_REPLY, { id, text, scopeToken }));
    },

    review: async (id, accept, reason) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_REVIEW, { id, accept, reason, scopeToken }));
    },

    decideEscalation: async (id, approve) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_ESCALATION_DECIDE, { id, approve, scopeToken }));
    },

    stop: async (id, reason) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_STOP, { id, reason, scopeToken }));
    },

    close: async (id, outcome, reason) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_CLOSE, { id, outcome, reason, scopeToken }));
    },

    resume: async (id, note) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_RESUME, { id, note, scopeToken }));
    },

    retryDelivery: async (id) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_DELIVERY_RETRY, { id, scopeToken }));
    },

    selfStart: async (id) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_SELF_START, { id, scopeToken }));
    },

    selfStop: async (id) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_SELF_STOP, { id, scopeToken }));
    },

    reassign: async (id, input) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_REASSIGN, { id, input, scopeToken }));
    },

    remove: async (id) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_DELETE, { id, scopeToken }));
    },

    restore: async (id) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(await invokeCmd(CMD.ISSUE_RESTORE, { id, scopeToken }));
    },

    setPrivate: async (id, value) => {
      const scopeToken = requireAccountScopeToken();
      await applyRecord(
        await invokeCmd(CMD.ISSUE_SET_PRIVATE, { id, isPrivate: value, scopeToken }),
      );
    },
  };
});
