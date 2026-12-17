import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

import { useFocusStore } from "../focusStore";
import { FocusPickerModal } from "./FocusPickerModal";

const TARGETS = {
  displays: [{ index: 0, x: 0, y: 0, width: 1920, height: 1080, scale_factor: 1, primary: true }],
  windows: [
    {
      hwnd: 11,
      title: "Editor",
      process_name: "Code.exe",
      pid: 7,
      width: 800,
      height: 600,
      minimized: false,
    },
    {
      hwnd: 12,
      title: "OwnTerminal",
      process_name: "WindowsTerminal.exe",
      pid: 42,
      width: 800,
      height: 600,
      minimized: false,
    },
    {
      hwnd: 13,
      title: "SiblingTerminal",
      process_name: "WindowsTerminal.exe",
      pid: 42,
      width: 800,
      height: 600,
      minimized: false,
    },
  ],
};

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
