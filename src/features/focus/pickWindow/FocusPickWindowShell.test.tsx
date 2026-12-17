import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
const pickId = vi.hoisted(() => ({ value: "p1" as string | null }));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../../platform/focusPickWindow", () => ({
  currentFocusPickId: () => pickId.value,
  isFocusPickWindow: () => pickId.value !== null,
}));

import { useFocusStore } from "../focusStore";
import { FocusPickWindowShell } from "./FocusPickWindowShell";

const WINDOW = { width: 800, height: 600, minimized: false };
const TARGETS = {
  displays: [{ index: 0, x: 0, y: 0, width: 1920, height: 1080, scale_factor: 1, primary: true }],
  windows: [
    { hwnd: 11, title: "Editor", process_name: "Code.exe", pid: 7, ...WINDOW },
    { hwnd: 12, title: "OwnTerminal", process_name: "WindowsTerminal.exe", pid: 42, ...WINDOW },
    { hwnd: 13, title: "SiblingTerminal", process_name: "WindowsTerminal.exe", pid: 42, ...WINDOW },
  ],
};

let bootstrap: unknown;

function mockHost() {
  invokeCmd.mockImplementation((cmd: string) => {
    switch (cmd) {
      case CMD.FOCUS_PICK_BOOTSTRAP:
        return bootstrap instanceof Error ? Promise.reject(bootstrap) : Promise.resolve(bootstrap);
      case CMD.FOCUS_LIST_TARGETS:
        return Promise.resolve(TARGETS);
      case CMD.FOCUS_PREVIEW:
        return Promise.resolve("data:image/jpeg;base64,AA");
      case CMD.FOCUS_PICK_SUBMIT:
      case CMD.FOCUS_PICK_CANCEL:
        return Promise.resolve(true);
      default:
        return Promise.resolve(undefined);
    }
  });
}

function lastArgs(cmd: string) {
  const found = invokeCmd.mock.calls.filter(([name]) => name === cmd);
  return found[found.length - 1]?.[1];
}

beforeEach(() => {
  invokeCmd.mockReset();
  pickId.value = "p1";
  bootstrap = { initial: null, exclude_pids: [42], exclude_hwnds: [] };
  mockHost();
  useFocusStore.setState({
    candidates: [],
    candidatesLoaded: false,
    loadingCandidates: false,
    previews: {},
  });
});

describe("FocusPickWindowShell", () => {
  it("bootstraps with the localized title and hides excluded processes", async () => {
    render(<FocusPickWindowShell />);
    await screen.findByRole("button", { name: /Editor/ });
    expect(lastArgs(CMD.FOCUS_PICK_BOOTSTRAP)).toEqual({
      pickId: "p1",
      title: "focus.picker.title",
    });
    expect(screen.queryByRole("button", { name: /OwnTerminal/ })).toBeNull();
    expect(screen.queryByText("focus.picker.files")).toBeNull();
    expect(invokeCmd.mock.calls.some(([name]) => name === CMD.TERMINAL_LIST)).toBe(false);
  });

  it("hides only the client's own window when excluded by handle", async () => {
    const own = { key: "window:12", target: { kind: "window", hwnd: 12 }, label: "x" };
    bootstrap = {
      initial: { targets: [{ ...own, minimized: false }], regions: {} },
      exclude_pids: [],
      exclude_hwnds: [12],
    };
    render(<FocusPickWindowShell />);
    await screen.findByRole("button", { name: /SiblingTerminal/ });
    expect(screen.queryByRole("button", { name: /OwnTerminal/ })).toBeNull();
    // 初始选择里的自己那扇也不认：直接确定交的是空选择。
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    await waitFor(() =>
      expect(lastArgs(CMD.FOCUS_PICK_SUBMIT)).toEqual({ pickId: "p1", targets: [], regions: {} }),
    );
  });

  it("submits picked targets with labels and edited regions", async () => {
    render(<FocusPickWindowShell />);
    fireEvent.click(await screen.findByRole("button", { name: /Editor/ }));
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));

    fireEvent.click(await screen.findByRole("button", { name: "focus.bar.editRegions" }));
    fireEvent.click(await screen.findByRole("button", { name: "focus.region.toolMask" }));
    fireEvent.click(screen.getByRole("button", { name: "focus.region.save" }));
    // 没画任何框：保存后回到上一步，仍是「看整幅」。
    await screen.findByText("focus.pickWindow.reviewTitle");
    expect(screen.queryByText("focus.bar.regionsSet")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    await waitFor(() => expect(lastArgs(CMD.FOCUS_PICK_SUBMIT)).toBeDefined());
    expect(lastArgs(CMD.FOCUS_PICK_SUBMIT)).toEqual({
      pickId: "p1",
      targets: [
        {
          key: "window:11",
          target: { kind: "window", hwnd: 11 },
          label: "focus.pickWindow.windowLabel",
          minimized: false,
        },
      ],
      regions: {},
    });
  });

  it("starts from the initial selection and keeps its regions", async () => {
    const regions = { crop: { x: 0, y: 0, width: 0.5, height: 0.5 }, masks: [] };
    bootstrap = {
      initial: {
        targets: [
          { key: "display:0", target: { kind: "display", index: 0 }, label: "x", minimized: false },
        ],
        regions: { "display:0": regions, "window:999": regions },
      },
      exclude_pids: [],
      exclude_hwnds: [],
    };
    render(<FocusPickWindowShell />);
    await screen.findByRole("button", { name: /Editor/ });
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    await screen.findByText("focus.bar.regionsSet");
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    await waitFor(() => expect(lastArgs(CMD.FOCUS_PICK_SUBMIT)).toBeDefined());
    const args = lastArgs(CMD.FOCUS_PICK_SUBMIT);
    expect(args.targets.map((t: { key: string }) => t.key)).toEqual(["display:0"]);
    expect(args.targets[0].label).toBe("focus.pickWindow.displayLabel");
    expect(args.regions).toEqual({ "display:0": regions });
  });

  it("submits an empty selection straight away", async () => {
    render(<FocusPickWindowShell />);
    await screen.findByRole("button", { name: /Editor/ });
    fireEvent.click(screen.getByRole("button", { name: "focus.picker.confirm" }));
    await waitFor(() =>
      expect(lastArgs(CMD.FOCUS_PICK_SUBMIT)).toEqual({ pickId: "p1", targets: [], regions: {} }),
    );
  });

  it("cancels once from the picker", async () => {
    render(<FocusPickWindowShell />);
    await screen.findByRole("button", { name: /Editor/ });
    const cancel = screen.getAllByRole("button", { name: "focus.picker.cancel" });
    fireEvent.click(cancel[cancel.length - 1]);
    fireEvent.click(cancel[0]);
    await waitFor(() => expect(lastArgs(CMD.FOCUS_PICK_CANCEL)).toEqual({ pickId: "p1" }));
    expect(invokeCmd.mock.calls.filter(([name]) => name === CMD.FOCUS_PICK_CANCEL)).toHaveLength(1);
  });

  it("says the pick has ended when bootstrap fails", async () => {
    bootstrap = new Error("FOCUS_PICK_NOT_FOUND");
    render(<FocusPickWindowShell />);
    expect(await screen.findByText("focus.pickWindow.expired")).toBeTruthy();
  });

  it("says the pick has ended outside a picker window", async () => {
    pickId.value = null;
    render(<FocusPickWindowShell />);
    expect(await screen.findByText("focus.pickWindow.expired")).toBeTruthy();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.FOCUS_PICK_BOOTSTRAP, expect.anything());
  });
});
