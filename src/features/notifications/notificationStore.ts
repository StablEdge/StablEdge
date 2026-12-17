/**
 * 企业通知的前端状态：宿主统一同步持有权威快照（`notifications_list`），这里只做镜像。
 *
 * - 宿主 `sync_domain_updated(domain=notifications)` 到达时重新读快照；
 * - 标记已读 / 忽略走 `notifications_mark`（宿主经 UB `op=push` 写回），成功后用返回的快照替换；
 * - 任一调用失败都保留现有数据，只记录错误，不清空列表；`loaded` 标记是否拿到过一次快照，
 *   消息中心据此区分「加载中」与「空」。
 * - `panelOpen` 是标题栏「消息」浮层的开合（消息中心 0.4.5 沿用这里，作用域切换时随 reset 关闭）。
 * - 停用同步或切换账号 / 企业作用域时由 `useEnterpriseSkillSync` 调 `reset()` 主动清空（宿主不另发事件）；
 *   清空前已发出的调用结果按代次丢弃，不会把旧作用域的数据写回来。
 */
import { create } from "zustand";
import type { NotificationsSnapshot } from "../../generated/commands";
import { requireAccountScopeToken } from "../../platform/accountScope";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { CMD } from "../../platform/commands";
import { EVENT } from "../../platform/events";
import { invokeCmd } from "../../platform/invoke";
import { listenHostEvent, type UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";
import { SYNC_DOMAIN_NOTIFICATIONS } from "../../platform/syncDomains";
import { NOTIFICATION_OP_DISMISS, NOTIFICATION_OP_READ, type NotificationOp } from "./constants";
import { stripInlineHtml } from "./stripInlineHtml";

export type NotificationEntry = NotificationsSnapshot["items"][number];

/** silent：不切 busy、失败不写 lastErrorCode（打开即已读的后台请求，失败不出红条，F14）。 */
export interface MarkOptions {
  silent?: boolean;
}

interface NotificationState {
  available: boolean;
  revision: number;
  unreadCount: number;
  pendingActionCount: number;
  items: NotificationEntry[];
  /** 本作用域内是否拿到过一次快照（成功的 list / mark）。 */
  loaded: boolean;
  panelOpen: boolean;
  busy: boolean;
  lastErrorCode: string | null;
  refresh: () => Promise<void>;
  markRead: (ids: string[], options?: MarkOptions) => Promise<boolean>;
  dismiss: (ids: string[]) => Promise<boolean>;
  /**
   * 调用一条返回整份快照的命令（如 Q-314 的 `notifications_act`），作用域没变才落地；
   * 返回 null（形状不对）时改为重读一次快照。错误原样抛给调用方，不写 `lastErrorCode`。
   */
  adoptFrom: (call: () => Promise<NotificationsSnapshot | null>) => Promise<void>;
  openPanel: () => void;
  closePanel: () => void;
  /** 清空列表、计数与可用性并关闭面板（停用同步 / 作用域切换）；恢复接收宿主更新。 */
  reset: () => void;
  /**
   * 停用同步进行中：作废在途调用，`reset()` 之前到达的 `sync_domain_updated` 不再读快照
   * （宿主还没清掉旧作用域的快照）。
   */
  suspendUpdates: () => void;
  /** 是否接收宿主通知域更新（`suspendUpdates()` 之后、`reset()` 之前为 false）。 */
  acceptsHostUpdates: () => boolean;
}

const EMPTY_NOTIFICATIONS = {
  available: false,
  revision: 0,
  unreadCount: 0,
  pendingActionCount: 0,
  items: [],
  loaded: false,
  panelOpen: false,
  busy: false,
  lastErrorCode: null,
} satisfies Partial<NotificationState>;

const UNKNOWN_ERROR_CODE = "UNKNOWN";

/** 只按形状取 `code`：这里在应用壳里常驻挂载，不依赖 `CommandError` 类身份。 */
function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return UNKNOWN_ERROR_CODE;
}

/**
 * 展示字段（标题、正文、动作按钮文字）转纯文本：UB 下发的文本可能夹带少量 HTML 标签，宿主原样入库。
 * id、source（链接 / deeplink）、payload、resolution 等不动；宿主与数据库里的原文不受影响。
 */
function toDisplayEntry(entry: NotificationEntry): NotificationEntry {
  const title = stripInlineHtml(entry.title);
  const body = stripInlineHtml(entry.body);
  let actionsChanged = false;
  // 宿主契约 actions 必带；旧快照 / 测试夹具可能缺省，缺省时原样保留。
  const rawActions: NotificationEntry["actions"] = Array.isArray(entry.actions)
    ? entry.actions
    : [];
  const actions = rawActions.map((action) => {
    if (action.label === null) return action;
    const label = stripInlineHtml(action.label);
    if (label === action.label) return action;
    actionsChanged = true;
    return { ...action, label };
  });
  if (title === entry.title && body === entry.body && !actionsChanged) return entry;
  return { ...entry, title, body, actions: actionsChanged ? actions : entry.actions };
}

function applySnapshot(snapshot: NotificationsSnapshot): Partial<NotificationState> {
  return {
    available: snapshot.available,
    revision: snapshot.revision,
    unreadCount: snapshot.unread_count,
    pendingActionCount: snapshot.pending_action_count,
    items: snapshot.items.map(toDisplayEntry),
    loaded: true,
    lastErrorCode: null,
  };
}

/** 宿主消息中心在统一同步里，只有团队版有；Me 不注册这组命令，列表恒空、不调。 */
const HOST_NOTIFICATIONS = BUILD_CAPS.UB_SERVICES;

export const useNotificationStore = create<NotificationState>((set, get) => {
  /** 每次 `reset()` / `suspendUpdates()` 递增；调用返回时代次已变就丢弃结果。 */
  let generation = 0;
  let suspended = false;

  async function mark(ids: string[], op: NotificationOp, options?: MarkOptions): Promise<boolean> {
    const targets = ids.filter((id) => id.length > 0);
    if (targets.length === 0 || !HOST_NOTIFICATIONS) return true;
    const started = generation;
    const silent = options?.silent === true;
    if (!silent) set({ busy: true });
    try {
      const snapshot = await invokeCmd(CMD.NOTIFICATIONS_MARK, {
        ids: targets,
        op,
        scopeToken: requireAccountScopeToken(),
      });
      if (started === generation) set(applySnapshot(snapshot));
      return true;
    } catch (error: unknown) {
      logger.warn(`notifications ${op} failed: ${errorCode(error)}`);
      if (started === generation && !silent) set({ lastErrorCode: errorCode(error) });
      return false;
    } finally {
      if (started === generation && !silent) set({ busy: false });
    }
  }

  return {
    ...EMPTY_NOTIFICATIONS,
    refresh: async () => {
      if (!HOST_NOTIFICATIONS) return;
      const started = generation;
      try {
        const snapshot = await invokeCmd(CMD.NOTIFICATIONS_LIST);
        if (started === generation) set(applySnapshot(snapshot));
      } catch (error: unknown) {
        logger.warn(`notifications refresh failed: ${errorCode(error)}`);
        if (started === generation) set({ lastErrorCode: errorCode(error) });
      }
    },
    markRead: (ids, options) => mark(ids, NOTIFICATION_OP_READ, options),
    dismiss: (ids) => mark(ids, NOTIFICATION_OP_DISMISS),
    adoptFrom: async (call) => {
      const started = generation;
      const snapshot = await call();
      if (started !== generation) return;
      if (snapshot) set(applySnapshot(snapshot));
      else void get().refresh();
    },
    openPanel: () => {
      set({ panelOpen: true });
      void get().refresh();
    },
    closePanel: () => set({ panelOpen: false }),
    reset: () => {
      generation += 1;
      suspended = false;
      set({ ...EMPTY_NOTIFICATIONS });
    },
    suspendUpdates: () => {
      generation += 1;
      suspended = true;
    },
    acceptsHostUpdates: () => !suspended,
  };
});

/** 订阅宿主通知域更新；返回取消订阅函数。挂载点见 `useNotificationSync`。 */
export function subscribeNotificationUpdates(): Promise<UnlistenFn> {
  return listenHostEvent(EVENT.HOST.SYNC_DOMAIN_UPDATED, (event) => {
    // 不按版本号大小过滤：换账号或 full_resync 后版本号可能变小，读快照只是一次进程内 IPC。
    // 载荷可能缺失（前端空值审查 D1）。
    if (event.payload?.domain !== SYNC_DOMAIN_NOTIFICATIONS) return;
    const store = useNotificationStore.getState();
    // 停用同步还没完成：宿主快照可能仍是旧作用域的，不读。
    if (!store.acceptsHostUpdates()) return;
    void store.refresh();
  });
}
