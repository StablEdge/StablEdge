/**
 * 统一的系统桌面通知封装。
 *
 * 对应 `docs/工程化落地标准.md` §7.4：业务文件禁止直连通知插件，一律经本文件
 * 收敛（与 `dialog.ts` / `invoke.ts` / `listen.ts` 同位）。
 *
 * 实现走宿主命令 `desktop_notify` 而不是 `@tauri-apps/plugin-notification`：
 * 该插件在桌面端没有"点击通知"回调，Windows 上用户点了"任务完成"的系统卡片
 * 什么都不会发生。宿主在 Windows 直接用 WinRT toast 并挂点击回调，把主窗口
 * unminimize + show + set_focus 拉回前台；其它平台宿主内部仍用该插件。
 *
 * 带 `target` 的通知被点击时，宿主聚焦窗口后还会广播
 * `desktop_notification_activated`，由 `AppLayout` 侧的监听器切到对应对话标签页。
 *
 * 分类由调用方传入（`DESKTOP_NOTIFY_KIND`）：等用户处理的在 Windows 上常驻到用户点掉，
 * 卡片在应用内处理后用同一个 tag 调 `retractDesktopNotification` 撤回；纯信息的不常驻。
 *
 * 语义：未发出 / 发送失败均静默降级为 `false` 返回值——通知是 best-effort
 * 辅助通道，绝不让任务执行链因通知失败而中断（任务中心设计 §11）。
 *
 * 主题（`topic`）决定设置里哪个开关管它；不传时宿主按 `kind` 推（等处理→action，信息→conversation）。
 * 要知道宿主到底弹没弹的调用方用 `sendDesktopNotificationOutcome` / `sendUnlessWatching`。
 */
import type { NotificationAuthorization } from "../generated/commands";
import { CMD } from "./commands";
import type { DesktopNotifyKind, DesktopNotifyTarget, NotifyTopic } from "../generated/commands";
import { invokeCmd } from "./invoke";
import { logger } from "./log";

export type { DesktopNotifyKind, DesktopNotifyTarget, NotificationAuthorization };

/** 通知分类；值与宿主 `DesktopNotifyKind`（serde snake_case）一致。 */
export const DESKTOP_NOTIFY_KIND = {
  /** 等用户处理：审批、提问、方案确认。Windows 上常驻，带「查看」「关闭」。 */
  ACTION_REQUIRED: "action_required",
  /** 纯信息：任务完成、产物就绪、CI 结果。显示较长时间后自动收起。 */
  INFO: "info",
} as const satisfies Record<string, DesktopNotifyKind>;

/**
 * 对话目标可带定位锚点 `segment_id`（宿主 `DesktopNotifyTarget::Thread` 的可选字段）。
 * 显式写成交叉类型：生成类型重新 codegen 前后都成立。
 */
export type ThreadNotifyTarget = Extract<DesktopNotifyTarget, { kind: "thread" }> & {
  segment_id?: string | null;
};

/**
 * `desktop_notification_activated` payload；只有带 target 的通知被点击才会发。
 * target 是宿主 `DesktopNotifyTarget` 的全部变体（thread / conversation），各监听方按 `kind` 收窄。
 */
export interface DesktopNotificationActivatedEvent {
  target: DesktopNotifyTarget;
}

/**
 * 点击后切到某个对话标签页的 target 便捷构造；`segmentId` 为切过去后要滚到的锚点
 * （对话段 id，方案卡为 `plan:<plan_id>`），不传则停在对话原来的位置。
 */
export function threadNotifyTarget(threadId: string, segmentId?: string): ThreadNotifyTarget {
  return segmentId
    ? { kind: "thread", thread_id: threadId, segment_id: segmentId }
    : { kind: "thread", thread_id: threadId };
}

export interface DesktopNotifyOptions {
  kind: DesktopNotifyKind;
  /**
   * 同一事件的去重键。多窗口下每个窗口都可能处理同一条流 / 产物并各自上报，
   * 宿主按此键只弹一张卡片。
   */
  dedupeKey?: string;
  /** 只在对话所属窗口不在前台时提醒（是否在前台由宿主按归属窗口判断）。 */
  backgroundOnly?: boolean;
  /** 系统通知中心里的标识（卡片 / 问题 id），撤回时传同一个值；不传时宿主用 `dedupeKey`。 */
  tag?: string;
  /** 待处理通知上「查看」「关闭」按钮的文案（宿主没有 i18n）。 */
  viewLabel?: string;
  dismissLabel?: string;
  /** 设置里的分类开关（系统通知方案 R1）。 */
  topic?: NotifyTopic;
}

/**
 * `desktop_notify` 的结果（宿主 `DesktopNotifyOutcome`，系统通知方案 R8）。`foreground`：只在后台弹的
 * 通知，发起窗口正在前台，没弹；`watching`：前台且正展示目标对话，什么都不做；`duplicate`：
 * 去重挡下；`dropped`：开关或免打扰挡下。`failed` 是前端自己记的调用失败。
 */
export const NOTIFY_OUTCOME = {
  SHOWN: "shown",
  SHOWN_QUIET: "shown_quiet",
  FOREGROUND: "foreground",
  WATCHING: "watching",
  DUPLICATE: "duplicate",
  DROPPED: "dropped",
  FAILED: "failed",
} as const;
export type NotifyOutcome = (typeof NOTIFY_OUTCOME)[keyof typeof NOTIFY_OUTCOME];

const KNOWN_OUTCOMES: ReadonlySet<string> = new Set(Object.values(NOTIFY_OUTCOME));

/** R8 之前的宿主返回 bool：true 当作弹了，false 当作失败。 */
export function toNotifyOutcome(raw: unknown): NotifyOutcome {
  if (typeof raw === "string" && KNOWN_OUTCOMES.has(raw)) return raw as NotifyOutcome;
  return raw === true ? NOTIFY_OUTCOME.SHOWN : NOTIFY_OUTCOME.FAILED;
}

/** 弹出来了（含静默替换进通知中心的）。 */
export function isNotifyShown(outcome: NotifyOutcome): boolean {
  return outcome === NOTIFY_OUTCOME.SHOWN || outcome === NOTIFY_OUTCOME.SHOWN_QUIET;
}

/**
 * 发送一条系统桌面通知。返回是否实际交给了系统（失败为 `false`）。
 * `target` 决定点击卡片后跳到哪里：宿主按对话所在项目找到展示它的窗口拉回前台，
 * 而不是发起调用的窗口；不传则只把发起窗口拉回前台。
 */
export async function sendDesktopNotification(
  title: string,
  body: string,
  target: DesktopNotifyTarget | undefined,
  options: DesktopNotifyOptions,
): Promise<boolean> {
  const outcome = await sendDesktopNotificationOutcome(title, body, target, options);
  return outcome !== NOTIFY_OUTCOME.FAILED;
}

/** 同 `sendDesktopNotification`，返回宿主给的结果；调用失败记为 `failed`，不抛。 */
export async function sendDesktopNotificationOutcome(
  title: string,
  body: string,
  target: DesktopNotifyTarget | undefined,
  options: DesktopNotifyOptions,
): Promise<NotifyOutcome> {
  try {
    const raw: unknown = await invokeCmd(CMD.DESKTOP_NOTIFY, {
      request: {
        title,
        body,
        target: target ?? null,
        dedupeKey: options.dedupeKey ?? null,
        backgroundOnly: options.backgroundOnly ?? false,
        kind: options.kind,
        tag: options.tag ?? null,
        viewLabel: options.viewLabel ?? null,
        dismissLabel: options.dismissLabel ?? null,
        topic: options.topic ?? null,
      },
    });
    return toNotifyOutcome(raw);
  } catch (e) {
    logger.warn("desktop_notify failed:", e);
    return NOTIFY_OUTCOME.FAILED;
  }
}

/**
 * 查询系统通知授权状态。不会弹出系统授权框，可安全用于渲染引导入口。
 *
 * 查询失败按 `unsupported` 处理：宁可不提示，也不要因为查不到状态就误导用户去
 * 开一个其实已经开着的开关。
 */
export async function getNotificationAuthorization(): Promise<NotificationAuthorization> {
  try {
    return await invokeCmd(CMD.DESKTOP_NOTIFICATION_AUTHORIZATION, {});
  } catch (e) {
    logger.warn("desktop_notification_authorization failed:", e);
    return "unsupported";
  }
}

/**
 * 请求系统通知授权，resolve 时用户已在系统框上作出选择。
 *
 * macOS 的系统授权框一辈子只弹一次，所以只在状态为 `not_determined` 时调用才有
 * 意义；已经 `denied` 的会原样返回，此时应改为引导用户去系统设置。
 */
export async function requestNotificationAuthorization(): Promise<NotificationAuthorization> {
  try {
    return await invokeCmd(CMD.DESKTOP_NOTIFICATION_REQUEST_AUTHORIZATION, {});
  } catch (e) {
    logger.warn("desktop_notification_request_authorization failed:", e);
    return "unsupported";
  }
}

/**
 * 打开系统的通知设置面板。
 *
 * 走宿主命令而不是 `shell.ts` 的 `openExternal`：`tauri-plugin-shell` 对 JS 侧调用
 * 有默认的 URL 校验（只放行 http(s)/mailto/tel），`x-apple.systempreferences:` 与
 * `ms-settings:` 都会被它直接拒掉。
 */
export async function openNotificationSettings(): Promise<void> {
  await invokeCmd(CMD.DESKTOP_NOTIFICATION_OPEN_SETTINGS, {});
}

/** 本窗口此刻是否正看着这个对话（窗口有焦点且展示着它）。 */
type LocalWatchingCheck = (threadId: string) => boolean;

let localWatching: LocalWatchingCheck | null = null;

/**
 * 前台补发用的去重键后缀：宿主先占去重键再看前台，回 `foreground` 的那次已经占了原键，
 * 补发换一个键才不会被当成重复吃掉；别的窗口拿原键照样是 `duplicate`，一条仍只弹一次。
 */
const FOREGROUND_RESEND_SUFFIX = ":fg";

/**
 * 登记「本窗口是否正看着这个对话」（由功能模块登记，平台层不依赖功能模块）；返回取消函数。
 * 发通知前后各看一次，堵住「刚切过去、展示列表还没报到宿主」那一刻的误弹。
 */
export function setLocalWatchingCheck(check: LocalWatchingCheck): () => void {
  localWatching = check;
  return () => {
    if (localWatching === check) localWatching = null;
  };
}

function watchingLocally(target: DesktopNotifyTarget | undefined): boolean {
  return target?.kind === "thread" && (localWatching?.(target.thread_id) ?? false);
}

/**
 * 「没在看就提醒」（用户 12-09 定乙）：正看着那条对话（本窗口或宿主判定的归属窗口）时不弹；
 * 其余一律弹系统通知——窗口不在前台照旧弹，在前台但看的是别处（宿主回 `foreground`）也补发一条
 * 不限后台的。开关、免打扰、节流仍由宿主闸门过。
 */
export async function sendUnlessWatching(
  title: string,
  body: string,
  target: DesktopNotifyTarget | undefined,
  options: Omit<DesktopNotifyOptions, "backgroundOnly">,
): Promise<NotifyOutcome> {
  if (watchingLocally(target)) return NOTIFY_OUTCOME.WATCHING;
  const outcome = await sendDesktopNotificationOutcome(title, body, target, {
    ...options,
    backgroundOnly: true,
  });
  if (outcome !== NOTIFY_OUTCOME.FOREGROUND) return outcome;
  if (watchingLocally(target)) return NOTIFY_OUTCOME.WATCHING;
  return sendDesktopNotificationOutcome(title, body, target, {
    ...options,
    backgroundOnly: false,
    dedupeKey: options.dedupeKey ? `${options.dedupeKey}${FOREGROUND_RESEND_SUFFIX}` : undefined,
  });
}

/** 一轮完成、产物、定时等通知的出口：见 {@link sendUnlessWatching}，不关心结果。 */
export function sendBackgroundNotification(
  title: string,
  body: string,
  target: DesktopNotifyTarget | undefined,
  options: Omit<DesktopNotifyOptions, "backgroundOnly"> & { dedupeKey: string },
): void {
  void sendUnlessWatching(title, body, target, options);
}

/**
 * 卡片已在应用内处理后撤回对应的系统通知；`tag` / `target` 须与发送时一致。
 * 通知已不在或非 Windows 平台返回 `false`，失败只记日志。
 */
export async function retractDesktopNotification(
  tag: string,
  target: DesktopNotifyTarget | undefined,
): Promise<boolean> {
  if (!tag) return false;
  try {
    return await invokeCmd(CMD.DESKTOP_NOTIFY_RETRACT, {
      request: { tag, target: target ?? null },
    });
  } catch (e) {
    logger.warn("desktop_notify_retract failed:", e);
    return false;
  }
}

/**
 * 打开系统的通知设置页（宿主写死地址，不收输入）。只有 Windows 打得开；其它平台或打开失败回
 * `false`，调用方改为显示文字路径。
 */
export async function openOsNotificationSettings(): Promise<boolean> {
  try {
    return await invokeCmd(CMD.DESKTOP_NOTIFY_OPEN_OS_SETTINGS, {});
  } catch (e) {
    logger.warn("desktop_notify_open_os_settings failed:", e);
    return false;
  }
}
