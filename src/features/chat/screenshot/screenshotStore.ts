/**
 * 截图入口在本窗口的状态：设置（快捷键、隐藏窗口、自动发送）、快捷键注册状态、会话是否进行中、
 * 设置弹层开在哪个按钮上。宿主事件每个窗口只监听一份（{@link ensureScreenshotRuntime}）。
 */
import { create } from "zustand";
import { logger } from "../../../platform/log";
import {
  listenScreenshotEvent,
  screenshotResultTake,
  screenshotSettingsGet,
  type ScreenshotEvent,
  type ScreenshotHotkeyState,
  type ScreenshotSettings,
} from "../../../platform/screenshot";
import { currentWindowLabel } from "../../../platform/windowIdentity";
import { enqueueScreenshot } from "./screenshotInbox";
import { notifyHotkeyProblem, notifyScreenshotFailed } from "./screenshotNotices";

const LOG_TAG = "[screenshot]";
const PROBLEM_STATES: ReadonlySet<ScreenshotHotkeyState> = new Set(["conflict", "failed"]);

interface ScreenshotChipState {
  settings: ScreenshotSettings | null;
  busy: boolean;
  /** 设置弹层开在哪个截图按钮上（分屏时每栏一个按钮，只开一个）；null = 没开。 */
  popoverOwner: string | null;
  setSettings: (settings: ScreenshotSettings) => void;
  setBusy: (busy: boolean) => void;
  setPopoverOwner: (owner: string | null) => void;
}

export const useScreenshotStore = create<ScreenshotChipState>((set) => ({
  settings: null,
  busy: false,
  popoverOwner: null,
  setSettings: (settings) => set({ settings }),
  setBusy: (busy) => set({ busy }),
  setPopoverOwner: (popoverOwner) => set({ popoverOwner }),
}));

/** 各截图按钮登记「自己现在看得见吗」，提醒里的「改快捷键」打开最后登记的那个可见按钮的弹层。 */
const settingsAnchors = new Map<string, () => boolean>();

export function registerSettingsAnchor(id: string, isVisible: () => boolean): () => void {
  settingsAnchors.set(id, isVisible);
  return () => {
    settingsAnchors.delete(id);
  };
}

export function openScreenshotSettings(): void {
  let owner: string | null = null;
  for (const [id, isVisible] of settingsAnchors) if (isVisible()) owner = id;
  if (owner) useScreenshotStore.getState().setPopoverOwner(owner);
}

export function isHotkeyProblem(state: ScreenshotHotkeyState | undefined): boolean {
  return state !== undefined && PROBLEM_STATES.has(state);
}

/** 本平台有没有全局快捷键（Linux 宿主报 `unsupported`）；没有时不显示快捷键设置、提示里不写快捷键。 */
export function isHotkeyAvailable(state: ScreenshotHotkeyState | undefined): boolean {
  return state !== "unsupported";
}

/** 同一个快捷键的同一种问题每次启动 / 切账号只提示一次；恢复正常后清掉，下次再出问题再提示。 */
let notifiedProblem: string | null = null;

function onHotkeyState(hotkey: string, state: ScreenshotHotkeyState): void {
  const store = useScreenshotStore.getState();
  if (store.settings) store.setSettings({ ...store.settings, hotkey, hotkey_state: state });
  if (!isHotkeyProblem(state)) {
    notifiedProblem = null;
    return;
  }
  const key = `${hotkey}:${state}`;
  if (notifiedProblem === key) return;
  notifiedProblem = key;
  notifyHotkeyProblem(hotkey, openScreenshotSettings);
}

async function onCaptured(sessionId: string, autoSend: boolean): Promise<void> {
  try {
    const bytes = await screenshotResultTake(sessionId);
    enqueueScreenshot({ bytes, autoSend, receivedAt: Date.now() });
  } catch (error: unknown) {
    // 别的窗口的结果或已过期：宿主不给，这里不提示（结束原因由 ended 事件报告）。
    logger.warn(`${LOG_TAG} result take failed`, { error: String(error) });
  }
}

export function handleScreenshotEvent(event: ScreenshotEvent, label: string): void {
  switch (event.kind) {
    case "hotkey_state":
      // 切账号后各项设置都可能变了，整份重读一次。
      void refreshScreenshotSettings();
      onHotkeyState(event.hotkey, event.state);
      return;
    case "captured":
      if (event.target_label !== label) return;
      void onCaptured(event.session_id, event.auto_send);
      return;
    case "ended":
      useScreenshotStore.getState().setBusy(false);
      if (event.outcome === "failed") notifyScreenshotFailed(event.code);
      return;
    case "overlay_active":
      return;
  }
}

export async function refreshScreenshotSettings(): Promise<void> {
  try {
    const settings = await screenshotSettingsGet();
    useScreenshotStore.getState().setSettings(settings);
    // 启动时宿主可能在本窗口开始监听前就注册失败了，事件收不到，按读到的状态补一次提示。
    onHotkeyState(settings.hotkey, settings.hotkey_state);
  } catch (error: unknown) {
    logger.warn(`${LOG_TAG} settings get failed`, { error: String(error) });
  }
}

let runtimeStarted = false;

/** 幂等：本窗口第一个截图入口挂载时开始监听，之后常驻（窗口关了自然释放）。 */
export function ensureScreenshotRuntime(): void {
  if (runtimeStarted) return;
  runtimeStarted = true;
  const label = currentWindowLabel();
  void listenScreenshotEvent((event) => handleScreenshotEvent(event, label)).catch(
    (error: unknown) => {
      runtimeStarted = false;
      logger.warn(`${LOG_TAG} listen failed`, { error: String(error) });
    },
  );
  void refreshScreenshotSettings();
}

export function resetScreenshotRuntimeForTest(): void {
  runtimeStarted = false;
  notifiedProblem = null;
  settingsAnchors.clear();
  useScreenshotStore.setState({ settings: null, busy: false, popoverOwner: null });
}
