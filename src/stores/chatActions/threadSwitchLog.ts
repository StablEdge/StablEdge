/**
 * 切换对话的诊断日志 `[thread-switch]`：排查「对话自己跳走」。
 *
 * 只包一层，不改切换行为：原动作照常调用、参数与返回值原样透传，日志在 `finally` 里写，
 * 动作抛错也照样抛出；写日志本身出错一律吞掉。字段只有 thread id、入口、来源、是否分屏
 * 等布尔量，**不记标题、正文、项目路径**。走 `logger.hostTrace(info)`，落进宿主 host.log。
 *
 * 是否连着手机不记：在线设备集合是 `mobile-companion/mobileBridge.ts` 模块内私有状态
 * （`bridge.online`），没有导出读取口，且 mobileBridge 反向依赖 chatStore，这里读不到。
 */
import { FRONTEND_LOG_LEVEL } from "../../platform/frontendLogConstants";
import { logger } from "../../platform/log";
import { isMainWindow } from "../../platform/windowIdentity";
import type { ChatState } from "../chatState";

import {
  ACTIVE_FALLBACK,
  BOOT_PICK_SOURCE,
  THREAD_SWITCH_ENTRY,
  THREAD_SWITCH_LOG_PREFIX,
  THREAD_SWITCH_REASON,
  type GroupFocusDetail,
  type ThreadSwitchEntry,
} from "./threadSwitchConstants";

export {
  ACTIVE_FALLBACK,
  BOOT_PICK_SOURCE,
  THREAD_SWITCH_ENTRY,
  THREAD_SWITCH_LOG_PREFIX,
  THREAD_SWITCH_REASON,
} from "./threadSwitchConstants";
export type { GroupFocusDetail, ThreadSwitchReason } from "./threadSwitchConstants";

/** 从换栏事件取补充字段；只读事件，不碰焦点。 */
export function groupFocusDetail(event: {
  currentTarget: EventTarget | null;
  target: EventTarget | null;
  relatedTarget?: EventTarget | null;
}): GroupFocusDetail {
  const pane = event.currentTarget as Node | null;
  const target = event.target as Node | null;
  const targetInGroup = Boolean(
    pane && target && typeof pane.contains === "function" && pane.contains(target),
  );
  return "relatedTarget" in event
    ? { targetInGroup, relatedTargetNull: event.relatedTarget == null }
    : { targetInGroup };
}

/** 关闭 / 删除后 active 的去向。 */
function fallbackOf(
  before: { from: string | null; openTabIds: readonly string[] },
  state: ChatState,
): string {
  const to = state.activeThreadId;
  if (to === before.from) return ACTIVE_FALLBACK.KEPT;
  if (to === null) return ACTIVE_FALLBACK.NONE;
  if (before.openTabIds.includes(to)) return ACTIVE_FALLBACK.ADJACENT_TAB;
  if (state.threads?.[0]?.id === to) return ACTIVE_FALLBACK.FIRST_THREAD;
  return ACTIVE_FALLBACK.OTHER;
}

/** 已包入口正在执行的层数；大于 0 时兜底订阅不重复记。 */
let attributedDepth = 0;

function attributed<R>(run: () => R): R {
  attributedDepth += 1;
  try {
    return run();
  } finally {
    attributedDepth -= 1;
  }
}

/** 兜底订阅里跳过的栈帧（Error、compactStack、订阅函数自身），其后留若干帧，只留函数名与文件名。 */
const UNATTRIBUTED_STACK_SKIP = 3;
const UNATTRIBUTED_STACK_FRAMES = 8;

function compactStack(): string | undefined {
  const frames = new Error().stack
    ?.split("\n")
    .slice(UNATTRIBUTED_STACK_SKIP, UNATTRIBUTED_STACK_SKIP + UNATTRIBUTED_STACK_FRAMES)
    .map((line) => FRAME_LOCATION.exec(line.trim()))
    .flatMap((match) => (match ? [[match[1], match[2]].filter(Boolean).join("@")] : []));
  return frames?.length ? frames.join(" < ") : undefined;
}

/**
 * chatStore 订阅里调用：activeThreadId 变了（from ≠ to）且不在已包入口内时记一条，
 * 附压缩后的调用栈（订阅在 set 内同步触发，栈里就是写 active 的那条路径）。
 */
export function traceUnattributedActiveChange(state: ChatState, previous: ChatState): void {
  if (state.activeThreadId === previous.activeThreadId || attributedDepth > 0) return;
  emit({
    entry: THREAD_SWITCH_ENTRY.UNATTRIBUTED,
    reason: THREAD_SWITCH_ENTRY.UNATTRIBUTED,
    from: previous.activeThreadId,
    to: state.activeThreadId,
    split: (state.chatGroups?.length ?? 0) > 1,
    stack: compactStack(),
  });
}

type ChatGet = () => ChatState;
type ThreadEntries = Pick<ChatState, "switchThread" | "createThread" | "closeTab" | "deleteThread">;
type LogFields = Record<string, string | boolean | null | undefined>;

/**
 * 调用方所在的栈帧下标（V8 / WebView2 格式）：`Error` → callerHint → write → 包装层 → 调用方。
 * 发布版打包成单个 chunk，按文件名过滤不了内部帧，所以按固定深度取。
 */
const CALLER_FRAME_INDEX = 4;
/** 栈帧里只留函数名与文件名:行:列（去掉 URL / 目录），不带任何路径。 */
const FRAME_LOCATION = /^at\s+(?:(\S+)\s+\()?(?:.*[/\\])?([^/\\)]+)\)?$/;

function callerHint(): string | undefined {
  const frame = new Error().stack?.split("\n")[CALLER_FRAME_INDEX]?.trim();
  const match = frame ? FRAME_LOCATION.exec(frame) : null;
  return match ? [match[1], match[2]].filter(Boolean).join("@") : undefined;
}

/** 诊断日志不能影响业务：任何异常（含测试里 mock 掉的 logger / windowIdentity）都吞掉。 */
function emit(fields: LogFields): void {
  try {
    logger.hostTrace(FRONTEND_LOG_LEVEL.INFO, THREAD_SWITCH_LOG_PREFIX, fields);
  } catch {
    // 忽略
  }
}

function write(
  get: ChatGet,
  entry: ThreadSwitchEntry,
  fields: { from: string | null; to: string | null; target?: string; reason?: string },
  extra: LogFields = {},
): void {
  let split: boolean | undefined;
  try {
    split = (get().chatGroups?.length ?? 0) > 1;
  } catch {
    split = undefined;
  }
  emit({
    entry,
    reason: fields.reason ?? THREAD_SWITCH_REASON.UNKNOWN,
    from: fields.from,
    to: fields.to,
    ...(fields.target ? { target: fields.target } : {}),
    split,
    ...(fields.reason ? {} : { caller: callerHint() }),
    ...extra,
  });
}

/** 给 threadActions 的四个入口包上日志；其余动作原样返回。 */
export function withThreadSwitchLog<T extends ThreadEntries>(slice: T, get: ChatGet): T {
  return {
    ...slice,
    switchThread: (id, reason) => {
      const from = get().activeThreadId;
      try {
        return attributed(() => slice.switchThread(id, reason));
      } finally {
        write(get, THREAD_SWITCH_ENTRY.SWITCH, { from, to: id, reason });
      }
    },
    createThread: (workspaceUuid, reason, options) => {
      const from = get().activeThreadId;
      try {
        return attributed(() => slice.createThread(workspaceUuid, reason, options));
      } finally {
        write(get, THREAD_SWITCH_ENTRY.CREATE, { from, to: get().activeThreadId, reason });
      }
    },
    closeTab: (id) => {
      const before = { from: get().activeThreadId, openTabIds: get().openTabIds ?? [] };
      try {
        return attributed(() => slice.closeTab(id));
      } finally {
        write(
          get,
          THREAD_SWITCH_ENTRY.CLOSE_TAB,
          {
            from: before.from,
            to: get().activeThreadId,
            target: id,
            reason: THREAD_SWITCH_ENTRY.CLOSE_TAB,
          },
          { fallback: fallbackOf(before, get()) },
        );
      }
    },
    // 异步：只有同步部分算「已归因」，await 之后写 active 时兜底订阅会另记一条 unattributed。
    deleteThread: async (id, options) => {
      const before = { from: get().activeThreadId, openTabIds: get().openTabIds ?? [] };
      try {
        return await attributed(() => slice.deleteThread(id, options));
      } finally {
        write(
          get,
          THREAD_SWITCH_ENTRY.DELETE,
          {
            from: before.from,
            to: get().activeThreadId,
            target: id,
            reason: THREAD_SWITCH_ENTRY.DELETE,
          },
          { fallback: fallbackOf(before, get()) },
        );
      }
    },
  };
}

/** 给 chatGroupActions 的聚焦入口包上日志；点的就是当前栏时什么都不变，不记。 */
export function withGroupFocusLog<T extends Pick<ChatState, "focusChatGroup">>(
  slice: T,
  get: ChatGet,
): T {
  return {
    ...slice,
    focusChatGroup: (groupId, reason, detail) => {
      const state = get();
      const from = state.activeThreadId;
      const changes = state.focusedChatGroupId !== groupId;
      try {
        return attributed(() => slice.focusChatGroup(groupId, reason, detail));
      } finally {
        if (changes) {
          write(
            get,
            THREAD_SWITCH_ENTRY.GROUP_FOCUS,
            { from, to: get().activeThreadId, reason },
            { ...detail },
          );
        }
      }
    },
  };
}

function mainWindowFlag(): boolean | undefined {
  try {
    return isMainWindow();
  } catch {
    return undefined;
  }
}

/**
 * 启动时选中的对话（`loadConversations`）：与原表达式
 * `restoredTabs ? restoredTabs.activeThreadId : bootThreadId` 同值，只顺带记一条日志。
 */
export function pickBootActiveId(
  restoredTabs: { activeThreadId: string | null } | null,
  bootThreadId: string | null,
): string | null {
  const activeId = restoredTabs ? restoredTabs.activeThreadId : bootThreadId;
  emit({
    entry: THREAD_SWITCH_ENTRY.BOOT,
    reason: THREAD_SWITCH_ENTRY.BOOT,
    source: restoredTabs ? BOOT_PICK_SOURCE.RESTORED_TABS : BOOT_PICK_SOURCE.PICK_BOOT_THREAD,
    to: activeId,
    mainWindow: mainWindowFlag(),
  });
  return activeId;
}
