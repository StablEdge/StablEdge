/**
 * 输入框截图（0.4.6）的前端平台层：应用界面（`main` / `workspace-*`）与框选窗口
 * （`screenshot-overlay-*`）都只经本文件调宿主，业务组件不直接 import `@tauri-apps/*`。
 * 导出的名字与签名是三方契约，改动前先对齐。
 *
 * - 应用界面收事件走 `listenHostEventInWindow`：`captured` 只 `emit_to` 目标窗口，
 *   多窗口时别的窗口收不到；`ended` / `hotkey_state` 是广播。
 * - 框选窗口没有 capability，收不了宿主事件：`overlay_active` 经 bootstrap 时交给宿主的
 *   `Channel` 推回，`listenScreenshotEvent` 在框选窗口里订阅的就是这条通道。
 * - 框选窗口的命令不带会话 id，宿主按调用方 label 认会话与屏号。
 */
import { CMD } from "./commands";
import { EVENT } from "./events";
import { requireAccountScopeToken } from "./accountScope";
import { isLinuxHost, isWindowsHost } from "./hostPlatform";
import { Channel, invokeCmd } from "./invoke";
import { listenHostEventInWindow, type UnlistenFn } from "./listen";
import type {
  ScreenshotByteBody,
  ScreenshotEvent,
  ScreenshotOverlayBootstrap,
  ScreenshotSettings,
  ScreenshotSettingsPatch,
} from "./screenshotCommands";
import { currentWindowLabel } from "./windowIdentity";

export type {
  ScreenshotEndOutcome,
  ScreenshotEvent,
  ScreenshotHotkeyState,
  ScreenshotOverlayBootstrap,
  ScreenshotSettings,
  ScreenshotSettingsPatch,
} from "./screenshotCommands";

/**
 * 框选窗口 label 前缀。故意不进宿主 codegen（`windows::ALL`），两边各写一份同值常量：
 * 改这里时同步改 `src-tauri/src/ipc/constants/windows.rs` 的 `SCREENSHOT_OVERLAY_WINDOW_PREFIX`。
 */
export const SCREENSHOT_OVERLAY_WINDOW_PREFIX = "screenshot-overlay-";

type ScreenshotEventHandler = (event: ScreenshotEvent) => void;

/** 框选窗口里经 bootstrap 通道收到事件时要通知的订阅者。 */
const overlayHandlers = new Set<ScreenshotEventHandler>();
/** 保住通道引用：窗口重载前宿主一直往这条通道推。 */
let overlayChannel: Channel<ScreenshotEvent> | null = null;

function toBytes(body: ScreenshotByteBody): Uint8Array {
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  return Uint8Array.from(body);
}

/**
 * 本平台是否支持截图（Windows 与 Linux 为 true）；false 时输入框不显示按钮。
 * Linux 的框选由系统截图界面做、没有全局快捷键（宿主报 `hotkey_state: "unsupported"`）。
 */
export function isScreenshotSupported(): boolean {
  return isWindowsHost() || isLinuxHost();
}

/** 框选是不是本应用自己的覆盖层（只有 Windows）；Linux 交给系统截图界面。 */
export function isScreenshotOwnOverlay(): boolean {
  return isWindowsHost();
}

/** 当前窗口是不是截图框选窗口（label 前缀 `screenshot-overlay-`）。 */
export function isScreenshotOverlayWindow(): boolean {
  const label = currentWindowLabel();
  return (
    label.startsWith(SCREENSHOT_OVERLAY_WINDOW_PREFIX) &&
    label.length > SCREENSHOT_OVERLAY_WINDOW_PREFIX.length
  );
}

// ---- 应用界面（main / workspace-*）用 ----

export function screenshotSettingsGet(): Promise<ScreenshotSettings> {
  return invokeCmd(CMD.SCREENSHOT_SETTINGS_GET);
}

/** 改设置（没给的项不变），返回改后的设置。改快捷键时注册失败会抛 `SCREENSHOT_HOTKEY_*`。 */
export function screenshotSettingsSet(patch: ScreenshotSettingsPatch): Promise<ScreenshotSettings> {
  return invokeCmd(CMD.SCREENSHOT_SETTINGS_SET, {
    patch,
    scopeToken: requireAccountScopeToken(),
  });
}

/** 录制改键期间暂停快捷键；忘了恢复时宿主 30 秒后自己恢复。 */
export async function screenshotHotkeySuspend(suspended: boolean): Promise<void> {
  await invokeCmd(CMD.SCREENSHOT_HOTKEY_SUSPEND, { suspended });
}

/** 开始截图，结果送回本窗口；已有会话时返回它的 id。 */
export function screenshotStart(): Promise<{ session_id: string }> {
  return invokeCmd(CMD.SCREENSHOT_START);
}

/** 取结果 PNG 原始字节（只有目标窗口能取，取一次即删）。 */
export async function screenshotResultTake(sessionId: string): Promise<Uint8Array> {
  return toBytes(await invokeCmd(CMD.SCREENSHOT_RESULT_TAKE, { sessionId }));
}

/**
 * 订阅截图事件。应用界面收 `captured`（只本窗口）、`ended`、`hotkey_state`；
 * 框选窗口收 `overlay_active`（先调过 `screenshotOverlayBootstrap` 才有）。
 */
export function listenScreenshotEvent(handler: ScreenshotEventHandler): Promise<UnlistenFn> {
  if (isScreenshotOverlayWindow()) {
    overlayHandlers.add(handler);
    return Promise.resolve(() => {
      overlayHandlers.delete(handler);
    });
  }
  return listenHostEventInWindow(EVENT.HOST.SCREENSHOT_EVENT, (event) => handler(event.payload));
}

// ---- 框选窗口用 ----

/** 框选窗口挂载时调：取本屏几何与会话信息，并交给宿主推 `overlay_active` 的通道。 */
export function screenshotOverlayBootstrap(): Promise<ScreenshotOverlayBootstrap> {
  const channel = new Channel<ScreenshotEvent>((event) => {
    for (const handler of overlayHandlers) handler(event);
  });
  overlayChannel = channel;
  return invokeCmd(CMD.SCREENSHOT_OVERLAY_BOOTSTRAP, { channel: channel.toJSON() });
}

/** 本屏冻结帧：RGBA，长度 = 物理宽 × 高 × 4。 */
export async function screenshotOverlayFrame(): Promise<Uint8Array> {
  return toBytes(await invokeCmd(CMD.SCREENSHOT_OVERLAY_FRAME));
}

/** 本屏已画好首帧；各屏都报了以后宿主一起显示。 */
export async function screenshotOverlayReady(): Promise<void> {
  await invokeCmd(CMD.SCREENSHOT_OVERLAY_READY);
}

/** 本屏开始拉框：宿主通知各屏（`overlay_active`），别的屏清掉自己的选区。 */
export async function screenshotOverlayClaim(): Promise<void> {
  await invokeCmd(CMD.SCREENSHOT_OVERLAY_CLAIM);
}

/** 提交选区 PNG（原始字节，不经 JSON）。成功后宿主关掉全部框选窗口。 */
export async function screenshotOverlayCommit(png: Uint8Array): Promise<void> {
  await invokeCmd(CMD.SCREENSHOT_OVERLAY_COMMIT, png);
}

/** 取消本次截图。 */
export async function screenshotOverlayCancel(): Promise<void> {
  await invokeCmd(CMD.SCREENSHOT_OVERLAY_CANCEL);
}

/** 仅测试用：清掉框选窗口的订阅与通道。 */
export function resetScreenshotForTest(): void {
  overlayHandlers.clear();
  overlayChannel = null;
}

/** 仅测试用：当前交给宿主的通道（未 bootstrap 为 `null`）。 */
export function currentOverlayChannelForTest(): Channel<ScreenshotEvent> | null {
  return overlayChannel;
}
