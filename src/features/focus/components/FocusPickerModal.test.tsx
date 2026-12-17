import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";
import { LINUX_CMD } from "../../../platform/linuxCommands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd,
}));
// 定住平台：jsdom 的 userAgent 跟着跑测试的机器变。
const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import { useFocusStore } from "../focusStore";
import { FocusPickerModal } from "./FocusPickerModal";
import { TARGETS } from "./focusPickerTestFixtures";

function mockHost() {
  invokeCmd.mockImplementation((cmd: string) => {
    if (cmd === CMD.FOCUS_LIST_TARGETS) return Promise.resolve(TARGETS);
    if (cmd === CMD.FOCUS_PREVIEW) return Promise.resolve("data:image/jpeg;base64,AA");
    if (cmd === CMD.TERMINAL_LIST) return Promise.resolve([]);
    return Promise.resolve(undefined);
  });
}

function calls(cmd: string) {
  return invokeCmd.mock.calls.filter(([name]) => name === cmd);
}

const noop = () => {};

beforeEach(() => {
  host.linux = false;
  invokeCmd.mockReset();
  mockHost();
  useFocusStore.setState({
    candidates: [],
    candidatesLoaded: false,
    loadingCandidates: false,
    previews: {},
  });
});

describe("FocusPickerModal", () => {
  it("by default lists terminals and log files too (graphical app unchanged)", async () => {
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByRole("button", { name: /Editor/ });
    expect(calls(CMD.TERMINAL_LIST).length).toBeGreaterThan(0);
    expect(screen.getByText("focus.picker.files")).toBeTruthy();
    expect(screen.getByRole("button", { name: /OwnTerminal/ })).toBeTruthy();
    // 列得出画面就不问能不能盯（Windows、macOS 照旧，不多截一帧）。
    expect(calls(LINUX_CMD.FOCUS_CAPABILITIES)).toHaveLength(0);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("says why when nothing is listed and the host cannot capture screens or windows", async () => {
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.FOCUS_LIST_TARGETS) return Promise.resolve({ displays: [], windows: [] });
      if (cmd === CMD.TERMINAL_LIST) return Promise.resolve([]);
      if (cmd === LINUX_CMD.FOCUS_CAPABILITIES) {
        return Promise.resolve({
          screens: { available: false, reason: "no_portal" },
          windows: { available: false, reason: "no_portal" },
          selection: null,
          windows_include_overlap: false,
          session_type: "wayland",
        });
      }
      return Promise.resolve(undefined);
    });
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByText("focus.picker.unavailable.titleBoth");
    expect(screen.getByText("focus.picker.unavailable.reasonNoPortalWayland")).toBeTruthy();
    expect(screen.getByText("focus.picker.unavailable.alternatives")).toBeTruthy();
    expect(screen.queryByText(/focus\.picker\.empty/)).toBeNull();
    expect(screen.queryByText("focus.picker.displays")).toBeNull();
    expect(screen.queryByText("focus.picker.windows")).toBeNull();
    expect(screen.getByText("focus.picker.files")).toBeTruthy();
    expect(calls(LINUX_CMD.FOCUS_CAPABILITIES)).toHaveLength(1);
  });

  it("where only the system dialog can pick, offers buttons and keeps what was picked", async () => {
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.FOCUS_LIST_TARGETS) return Promise.resolve({ displays: [], windows: [] });
      if (cmd === CMD.TERMINAL_LIST) return Promise.resolve([]);
      if (cmd === CMD.FOCUS_PREVIEW) return Promise.resolve("data:image/jpeg;base64,AA");
      if (cmd === LINUX_CMD.FOCUS_CAPABILITIES) {
        return Promise.resolve({
          screens: { available: true, reason: null },
          windows: { available: true, reason: null },
          selection: "system_dialog",
          windows_include_overlap: false,
          session_type: "wayland",
        });
      }
      if (cmd === LINUX_CMD.FOCUS_PORTAL_SELECT) {
        return Promise.resolve({
          target: { kind: "portal", id: "p-1" },
          kind: "monitor",
          width: 2560,
          height: 1440,
        });
      }
      return Promise.resolve(undefined);
    });
    const onConfirm = vi.fn();
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        onConfirm={onConfirm}
        onCancel={noop}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /focus\.picker\.pickDisplay/ }));
    expect(calls(LINUX_CMD.FOCUS_PORTAL_SELECT)[0][1]).toEqual({ monitor: true, window: false });
    await screen.findByRole("button", { name: /focus\.picker\.portalDisplay/ });
    expect(screen.getByRole("button", { name: /focus\.picker\.pickWindow/ })).toBeTruthy();
    expect(screen.getByText("focus.picker.displaysSelfUnmasked")).toBeTruthy();
    expect(screen.queryByText(/focus\.picker\.empty/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    const [targets] = onConfirm.mock.calls[0];
    expect(targets.map((c: { key: string }) => c.key)).toEqual(["portal:p-1"]);
    expect(calls(LINUX_CMD.FOCUS_PORTAL_RELEASE)).toHaveLength(0);
  });

  it("on Linux asks how picking works even when windows are listed, and notes overlap", async () => {
    host.linux = true;
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.FOCUS_LIST_TARGETS) return Promise.resolve(TARGETS);
      if (cmd === CMD.FOCUS_PREVIEW) return Promise.resolve("data:image/jpeg;base64,AA");
      if (cmd === CMD.TERMINAL_LIST) return Promise.resolve([]);
      if (cmd === LINUX_CMD.FOCUS_CAPABILITIES) {
        return Promise.resolve({
          screens: { available: true, reason: null },
          windows: { available: true, reason: null },
          selection: "list",
          windows_include_overlap: true,
          session_type: "x11",
        });
      }
      return Promise.resolve(undefined);
    });
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByText("focus.picker.windowsOverlap");
    expect(screen.getByRole("button", { name: /Editor/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /focus\.picker\.pickDisplay/ })).toBeNull();
  });

  it("falls back to the old empty note when the host cannot be asked", async () => {
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.FOCUS_LIST_TARGETS) return Promise.resolve({ displays: [], windows: [] });
      if (cmd === CMD.TERMINAL_LIST) return Promise.resolve([]);
      if (cmd === LINUX_CMD.FOCUS_CAPABILITIES) return Promise.reject(new Error("denied"));
      return Promise.resolve(undefined);
    });
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByText(/focus\.picker\.empty/);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("with kinds = display + window, skips terminals and files entirely", async () => {
    const onConfirm = vi.fn();
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        kinds={["display", "window"]}
        onConfirm={onConfirm}
        onCancel={noop}
      />,
    );
    await screen.findByRole("button", { name: /Editor/ });
    expect(screen.queryByText("focus.picker.files")).toBeNull();
    await waitFor(() => expect(useFocusStore.getState().loadingCandidates).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.refresh" }));
    await waitFor(() => expect(calls(CMD.FOCUS_LIST_TARGETS)).toHaveLength(2));
    expect(calls(CMD.TERMINAL_LIST)).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: /Editor/ }));
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    const [targets, terminals, files] = onConfirm.mock.calls[0];
    expect(targets.map((c: { key: string }) => c.key)).toEqual(["window:11"]);
    expect(terminals).toEqual([]);
    expect(files).toEqual([]);
  });

  it("hides windows of excluded processes", async () => {
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        kinds={["display", "window"]}
        excludePids={[42]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByRole("button", { name: /Editor/ });
    expect(screen.queryByRole("button", { name: /OwnTerminal/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /SiblingTerminal/ })).toBeNull();
    expect(screen.getByRole("button", { name: /focus\.picker\.displayName/ })).toBeTruthy();
  });

  it("hides an excluded window handle but keeps other windows of the same process", async () => {
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        kinds={["display", "window"]}
        excludeHwnds={[12]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByRole("button", { name: /Editor/ });
    expect(screen.queryByRole("button", { name: /OwnTerminal/ })).toBeNull();
    expect(screen.getByRole("button", { name: /SiblingTerminal/ })).toBeTruthy();
  });

  it("with kinds = window only, hides displays", async () => {
    render(
      <FocusPickerModal
        initial={[]}
        initialTerminals={[]}
        initialFiles={[]}
        kinds={["window"]}
        onConfirm={noop}
        onCancel={noop}
      />,
    );
    await screen.findByRole("button", { name: /Editor/ });
    expect(screen.queryByRole("button", { name: /focus\.picker\.displayName/ })).toBeNull();
  });
});
