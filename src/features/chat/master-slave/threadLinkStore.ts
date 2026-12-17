import { create } from "zustand";
import { CommandError } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import type { UnlistenFn } from "../../../platform/listen";
import {
  listThreadLinks,
  listenThreadLinkChanged,
  promoteThreadLink,
  removeAllThreadLinks,
  removeThreadLink,
  reorderThreadLinks,
  setThreadLink,
  type ThreadLinkGroup,
} from "./threadLinkApi";
import { THREAD_LINK_ERROR_I18N, THREAD_LINK_ERROR_I18N_GENERIC } from "./constants";
import {
  applyGroup,
  canLink,
  indexGroups,
  masterOf,
  withoutMaster,
  withoutSlave,
} from "./threadLinkModel";

/** 写命令失败后给用户看的提示（chat 命名空间 key），只在内存里。 */
export interface ThreadLinkNotice {
  messageKey: string;
  seq: number;
}

interface ThreadLinkState {
  /** 以主对话 id 为键的组；只收有从对话的组。 */
  groups: Record<string, ThreadLinkGroup>;
  loaded: boolean;
  notice: ThreadLinkNotice | null;
  load: () => Promise<void>;
  link: (slaveId: string, masterId: string) => Promise<boolean>;
  unlink: (slaveId: string) => Promise<boolean>;
  unlinkAll: (masterId: string) => Promise<boolean>;
  promote: (slaveId: string) => Promise<boolean>;
  reorder: (masterId: string, slaveIds: readonly string[]) => Promise<boolean>;
  dismissNotice: () => void;
}

export function noticeKeyOf(err: unknown): string {
  if (CommandError.is(err))
    return THREAD_LINK_ERROR_I18N[err.code] ?? THREAD_LINK_ERROR_I18N_GENERIC;
  return THREAD_LINK_ERROR_I18N_GENERIC;
}

let noticeSeq = 0;

export const useThreadLinkStore = create<ThreadLinkState>()((set, get) => {
  /** 统一处理写命令：成功套用本地变更，失败记提示并按宿主真相重读。 */
  const run = async (op: () => Promise<void>): Promise<boolean> => {
    try {
      await op();
      return true;
    } catch (err) {
      noticeSeq += 1;
      set({ notice: { messageKey: noticeKeyOf(err), seq: noticeSeq } });
      logger.warn(`主从对话操作失败: ${err instanceof Error ? err.message : String(err)}`);
      void get().load();
      return false;
    }
  };

  return {
    groups: {},
    loaded: false,
    notice: null,
    load: async () => {
      try {
        const list = await listThreadLinks();
        set({ groups: indexGroups(list), loaded: true });
      } catch (err) {
        logger.warn(`读取主从对话失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    link: (slaveId, masterId) => {
      const verdict = canLink(get().groups, slaveId, masterId);
      if (!verdict.ok) {
        noticeSeq += 1;
        set({
          notice: {
            messageKey: verdict.reasonKey ?? THREAD_LINK_ERROR_I18N_GENERIC,
            seq: noticeSeq,
          },
        });
        return Promise.resolve(false);
      }
      return run(async () => {
        const group = await setThreadLink(slaveId, masterId);
        set((state) => ({ groups: applyGroup(state.groups, group) }));
      });
    },
    unlink: (slaveId) =>
      run(async () => {
        await removeThreadLink(slaveId);
        set((state) => ({ groups: withoutSlave(state.groups, slaveId) }));
      }),
    unlinkAll: (masterId) =>
      run(async () => {
        await removeAllThreadLinks(masterId);
        set((state) => ({ groups: withoutMaster(state.groups, masterId) }));
      }),
    promote: (slaveId) => {
      const oldMaster = masterOf(get().groups, slaveId);
      return run(async () => {
        const group = await promoteThreadLink(slaveId);
        set((state) => ({ groups: applyGroup(state.groups, group, oldMaster ? [oldMaster] : []) }));
      });
    },
    reorder: (masterId, slaveIds) =>
      run(async () => {
        const group = await reorderThreadLinks(masterId, slaveIds);
        set((state) => ({ groups: applyGroup(state.groups, group) }));
      }),
    dismissNotice: () => set({ notice: null }),
  };
});

let syncRefs = 0;
let syncUnlisten: Promise<UnlistenFn> | null = null;

/**
 * 开始同步：首读一次，之后收到宿主变更事件就整体重读（组数量很小，重读比增量补丁更稳）。
 * 引用计数，多处挂载只订阅一次；返回取消函数。
 */
export function startThreadLinkSync(): () => void {
  syncRefs += 1;
  if (syncRefs === 1) {
    void useThreadLinkStore.getState().load();
    syncUnlisten = listenThreadLinkChanged(() => {
      void useThreadLinkStore.getState().load();
    }).catch((err: unknown) => {
      logger.warn(`订阅主从对话变更失败: ${String(err)}`);
      return () => undefined;
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    syncRefs -= 1;
    if (syncRefs === 0 && syncUnlisten) {
      const pending = syncUnlisten;
      syncUnlisten = null;
      void pending.then((fn) => fn());
    }
  };
}
