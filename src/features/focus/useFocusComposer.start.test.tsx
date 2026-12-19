/**
 * 点「开始专注」之后：非 Linux 先弹确认框（说明纯色壁纸，可以不换）；Linux 上宿主换不了壁纸，
 * 不弹，直接开始并且不要求换壁纸。宿主平台在这里显式切换，在哪个系统上跑都查同一份。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useCallback, useRef, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UI_MODE_FOCUS } from "../../entities/chat/modeTiers";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", () => ({ invokeCmd }));
const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

import { useFocusStore } from "./focusStore";
import { windowCandidate } from "./focusTargets";
import { useFocusComposer } from "./useFocusComposer";

function Harness() {
  const ref = useRef<HTMLDivElement>(null);
  const [rawText, setRawText] = useState("");
  const syncFromDom = useCallback(() => {
    const text = ref.current?.textContent ?? "";
    setRawText(text);
    return text;
  }, []);
  const focus = useFocusComposer({
    enabled: true,
    threadId: "t1",
    chatMode: UI_MODE_FOCUS,
    editableRef: ref,
    rawText,
    syncFromDom,
  });
  return (
    <>
      <div ref={ref} data-testid="box" contentEditable onInput={syncFromDom} />
      <button
        type="button"
        data-testid="start"
        disabled={focus.action?.disabled}
        onClick={focus.action?.onClick}
      />
      {focus.modal}
    </>
  );
}

const target = windowCandidate({
  hwnd: 11,
  title: "Terminal",
  process_name: "terminal",
  pid: 1,
  width: 800,
  height: 600,
  minimized: false,
});
const initial = useFocusStore.getState();
const start = vi.fn<(threadKey: string, solidWallpaper: boolean) => Promise<void>>();

beforeEach(() => {
  host.linux = false;
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue(null);
  start.mockReset();
  start.mockResolvedValue(undefined);
  useFocusStore.setState(
    {
      ...initial,
      hydrated: true,
      candidatesLoaded: true,
      candidates: [target],
      configByThread: { t1: { targets: [target], systemPrompt: "" } },
      start,
    },
    true,
  );
});

describe("useFocusComposer start", () => {
  it("非 Linux：先弹确认框，默认换纯色壁纸，点「开始」才开始", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("start"));
    expect(screen.getByText("focus.start.solid")).toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "focus.start.confirm" }));
    await waitFor(() => expect(start).toHaveBeenCalledWith("t1", true));
    expect(screen.queryByText("focus.start.solid")).toBeNull();
  });

  it("Linux：不弹确认框，直接开始，不要求换壁纸", async () => {
    host.linux = true;
    render(<Harness />);
    fireEvent.click(screen.getByTestId("start"));
    await waitFor(() => expect(start).toHaveBeenCalledWith("t1", false));
    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("focus.start.solid")).toBeNull();
    expect(screen.queryByText("focus.start.message")).toBeNull();
  });
});
