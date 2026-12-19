import { describe, expect, it } from "vitest";
import {
  CAPTURE_REASON,
  dialogKindsOf,
  needsCapabilityCheck,
  visualKindsOf,
  visualUnavailableNote,
  WAYLAND_SESSION,
  type FocusCapabilities,
} from "./focusCapabilities";
import { ALL_FOCUS_PICKER_KINDS } from "./focusPickerKinds";

const ok = { available: true, reason: null };
const off = (reason: string | null) => ({ available: false, reason });

function caps(
  screens: FocusCapabilities["screens"],
  windows: FocusCapabilities["windows"],
  sessionType: string | null = null,
): FocusCapabilities {
  return {
    screens,
    windows,
    selection: screens.available || windows.available ? "list" : null,
    windows_include_overlap: false,
    session_type: sessionType,
  };
}

describe("needsCapabilityCheck", () => {
  it("only asks the host when screens or windows can be picked but none is listed", () => {
    expect(needsCapabilityCheck(ALL_FOCUS_PICKER_KINDS, 0)).toBe(true);
    expect(needsCapabilityCheck(ALL_FOCUS_PICKER_KINDS, 2)).toBe(false);
    expect(needsCapabilityCheck(["display", "window"], 0)).toBe(true);
    expect(needsCapabilityCheck(["terminal", "file"], 0)).toBe(false);
  });

  it("keeps the order display, window", () => {
    expect(visualKindsOf(["window", "terminal", "display"])).toEqual(["display", "window"]);
  });
});

describe("visualUnavailableNote", () => {
  it("explains a Wayland desktop without the screen-sharing service once", () => {
    const note = visualUnavailableNote(
      ALL_FOCUS_PICKER_KINDS,
      caps(off(CAPTURE_REASON.noPortal), off(CAPTURE_REASON.noPortal), WAYLAND_SESSION),
    );
    expect(note).toEqual({
      titleKey: "focus.picker.unavailable.titleBoth",
      reasonKeys: ["focus.picker.unavailable.reasonNoPortalWayland"],
    });
    // 不是「没有屏幕共享服务」时，Wayland 下也照宿主给的原因讲。
    expect(
      visualUnavailableNote(
        ALL_FOCUS_PICKER_KINDS,
        caps(off(CAPTURE_REASON.noSourceTypes), off(CAPTURE_REASON.notX11), WAYLAND_SESSION),
      )?.reasonKeys,
    ).toEqual([
      "focus.picker.unavailable.reasonNoSourceTypes",
      "focus.picker.unavailable.reasonNoPortalWayland",
    ]);
    expect(
      visualUnavailableNote(
        ["display"],
        caps(off(CAPTURE_REASON.backendFailed), off(CAPTURE_REASON.noPortal), "x11"),
      )?.reasonKeys,
    ).toEqual(["focus.picker.unavailable.reasonCaptureFailed"]);
  });

  it("names each host reason elsewhere, unknown or missing reasons count as a failed capture", () => {
    expect(
      visualUnavailableNote(
        ALL_FOCUS_PICKER_KINDS,
        caps(off(CAPTURE_REASON.noDisplay), off(CAPTURE_REASON.noWindow), "x11"),
      )?.reasonKeys,
    ).toEqual([
      "focus.picker.unavailable.reasonNoDisplay",
      "focus.picker.unavailable.reasonNoWindow",
    ]);
    expect(
      visualUnavailableNote(ALL_FOCUS_PICKER_KINDS, caps(off("weird"), off(null)))?.reasonKeys,
    ).toEqual(["focus.picker.unavailable.reasonCaptureFailed"]);
  });

  it("says nothing when any pickable kind works (it is just empty right now)", () => {
    expect(
      visualUnavailableNote(ALL_FOCUS_PICKER_KINDS, caps(ok, off(CAPTURE_REASON.noWindow))),
    ).toBeNull();
    expect(
      visualUnavailableNote(ALL_FOCUS_PICKER_KINDS, caps(off(CAPTURE_REASON.noDisplay), ok)),
    ).toBeNull();
    expect(visualUnavailableNote(["terminal", "file"], caps(off(null), off(null)))).toBeNull();
  });

  it("only looks at the kinds this picker offers", () => {
    const windowsOnly = visualUnavailableNote(["window"], caps(ok, off(CAPTURE_REASON.noWindow)));
    expect(windowsOnly).toEqual({
      titleKey: "focus.picker.unavailable.titleWindows",
      reasonKeys: ["focus.picker.unavailable.reasonNoWindow"],
    });
    expect(
      visualUnavailableNote(["display"], caps(off(CAPTURE_REASON.captureFailed), ok))?.titleKey,
    ).toBe("focus.picker.unavailable.titleDisplays");
  });
});

describe("dialogKindsOf", () => {
  it("offers a system-dialog button per kind the dialog can pick, only in that mode", () => {
    const dialog: FocusCapabilities = {
      screens: ok,
      windows: off(CAPTURE_REASON.noSourceTypes),
      selection: "system_dialog",
      windows_include_overlap: false,
      session_type: WAYLAND_SESSION,
    };
    expect(dialogKindsOf(ALL_FOCUS_PICKER_KINDS, dialog)).toEqual(["display"]);
    expect(dialogKindsOf(["window", "terminal"], dialog)).toEqual([]);
    expect(dialogKindsOf(ALL_FOCUS_PICKER_KINDS, caps(ok, ok))).toEqual([]);
    expect(dialogKindsOf(ALL_FOCUS_PICKER_KINDS, null)).toEqual([]);
  });
});
