/**
 * 这台机器上能不能盯屏幕、窗口（宿主 `focus_capabilities`，按实测：真截到一帧才算能）。
 * 选择弹窗一个画面都列不出来时，据此分清是「这台机器用不了」还是「只是现在没有」，
 * 用不了就说明原因、指出还能盯什么。原因值与宿主 `tui_bridge/focus/probe.rs` 的 `REASON_*`、
 * `focus/capture/linux` 的 `Unavailable::code` 一致。
 *
 * `selection = "system_dialog"`（Linux Wayland）时应用列不出屏幕和窗口，由用户点按钮、在系统弹框里选。
 */
import type { FocusCapabilities, FocusCaptureAvailability } from "../../generated/commands";
import type { FocusPickerKind } from "./focusPickerKinds";

export type { FocusCapabilities };

/** 画面类目标：屏幕与应用窗口。 */
export type VisualKind = Extract<FocusPickerKind, "display" | "window">;

const VISUAL_KINDS: readonly VisualKind[] = ["display", "window"];

/** 宿主探测给的不可用原因。 */
export const CAPTURE_REASON = {
  noDisplay: "no_display",
  noWindow: "no_window",
  captureFailed: "capture_failed",
  /** Linux：不是真 X11 会话，也没有系统的屏幕共享服务。 */
  notX11: "not_x11",
  /** Linux：没有系统的屏幕共享服务（xdg-desktop-portal 的 ScreenCast）。 */
  noPortal: "no_portal",
  /** Linux：屏幕共享服务在，但一类可选的画面都不给。 */
  noSourceTypes: "no_source_types",
  /** Linux：连系统的截屏服务出了错。 */
  backendFailed: "backend_failed",
} as const;

/** `XDG_SESSION_TYPE` 为这个值且没有屏幕共享服务时，原因按 Wayland 的说法讲。 */
export const WAYLAND_SESSION = "wayland";

const REASON_KEYS: Readonly<Record<string, string>> = {
  [CAPTURE_REASON.noDisplay]: "focus.picker.unavailable.reasonNoDisplay",
  [CAPTURE_REASON.noWindow]: "focus.picker.unavailable.reasonNoWindow",
  [CAPTURE_REASON.captureFailed]: "focus.picker.unavailable.reasonCaptureFailed",
  [CAPTURE_REASON.notX11]: "focus.picker.unavailable.reasonNoPortal",
  [CAPTURE_REASON.noPortal]: "focus.picker.unavailable.reasonNoPortal",
  [CAPTURE_REASON.noSourceTypes]: "focus.picker.unavailable.reasonNoSourceTypes",
  [CAPTURE_REASON.backendFailed]: "focus.picker.unavailable.reasonCaptureFailed",
};
const NO_PORTAL_REASONS: readonly string[] = [CAPTURE_REASON.notX11, CAPTURE_REASON.noPortal];
const WAYLAND_NO_PORTAL_KEY = "focus.picker.unavailable.reasonNoPortalWayland";

const TITLE_KEYS = {
  both: "focus.picker.unavailable.titleBoth",
  display: "focus.picker.unavailable.titleDisplays",
  window: "focus.picker.unavailable.titleWindows",
} as const;

/** 这次能选的画面类别（`kinds` 里的屏幕、窗口）。 */
export function visualKindsOf(kinds: readonly FocusPickerKind[]): VisualKind[] {
  return VISUAL_KINDS.filter((kind) => kinds.includes(kind));
}

/** 要不要问宿主能不能盯：能选画面类，可一个画面都没列出来。列得出来时不问（不多截一帧）。 */
export function needsCapabilityCheck(
  kinds: readonly FocusPickerKind[],
  candidateCount: number,
): boolean {
  return visualKindsOf(kinds).length > 0 && candidateCount === 0;
}

/** 弹窗里「用不了」那段说明：标题、原因（已去重）的文案键。 */
export interface VisualUnavailableNote {
  titleKey: string;
  reasonKeys: string[];
}

function reasonKey(availability: FocusCaptureAvailability, sessionType: string | null): string {
  const noPortal = availability.reason !== null && NO_PORTAL_REASONS.includes(availability.reason);
  if (noPortal && sessionType === WAYLAND_SESSION) return WAYLAND_NO_PORTAL_KEY;
  const key = availability.reason ? REASON_KEYS[availability.reason] : undefined;
  return key ?? REASON_KEYS[CAPTURE_REASON.captureFailed];
}

/**
 * 能选的画面类别全都用不了时给出说明；有任何一类能用（只是此刻没列出来）返回 `null`，
 * 弹窗照旧显示「没有可以锁定的窗口」。
 */
export function visualUnavailableNote(
  kinds: readonly FocusPickerKind[],
  caps: FocusCapabilities,
): VisualUnavailableNote | null {
  const wanted = visualKindsOf(kinds);
  const items = wanted.map((kind) => (kind === "display" ? caps.screens : caps.windows));
  if (items.length === 0 || items.some((availability) => availability.available)) return null;
  const titleKey = wanted.length > 1 ? TITLE_KEYS.both : TITLE_KEYS[wanted[0]];
  const reasonKeys = [...new Set(items.map((item) => reasonKey(item, caps.session_type)))];
  return { titleKey, reasonKeys };
}

/** 系统弹框方式下这次能点按钮去选的画面类别；列表方式或问不到时为空。 */
export function dialogKindsOf(
  kinds: readonly FocusPickerKind[],
  caps: FocusCapabilities | null | undefined,
): VisualKind[] {
  if (caps?.selection !== "system_dialog") return [];
  return visualKindsOf(kinds).filter((kind) =>
    kind === "display" ? caps.screens.available : caps.windows.available,
  );
}
