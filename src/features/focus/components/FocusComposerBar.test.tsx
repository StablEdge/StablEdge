import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

import { useFocusStore } from "../focusStore";
import { windowCandidate } from "../focusTargets";
import { FocusComposerBar } from "./FocusComposerBar";

const win = (hwnd: number, title: string, process_name: string) =>
  windowCandidate({ hwnd, title, process_name, pid: 1, width: 800, height: 600, minimized: false });

const initial = useFocusStore.getState();

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
});

describe("FocusComposerBar", () => {
  it("marks screens that can no longer be found", () => {
    useFocusStore.setState(
      {
        ...initial,
        hydrated: true,
        candidatesLoaded: true,
        candidates: [win(5, "Other tab", "WindowsTerminal.exe")],
        configByThread: {
          t1: {
            targets: [win(11, "Terminal", "WindowsTerminal.exe"), win(12, "WeChat", "Weixin.exe")],
            systemPrompt: "",
          },
        },
      },
      true,
    );
    render(<FocusComposerBar threadId="t1" />);
    expect(screen.getByText("focus.bar.frameLost")).toBeInTheDocument();
    expect(screen.getByText("focus.bar.appLost")).toBeInTheDocument();
  });
});
