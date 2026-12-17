import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
}));

import { BackgroundCompactRow } from "./BackgroundCompactRow";
import { cancelBackgroundCompaction } from "./cancelBackgroundCompaction";
import { CMD } from "../../platform/commands";
import { useBackgroundCompactStore } from "./backgroundCompactStore";
import { useChatStore } from "../../stores/chatStore";
import type { ThreadStreamRuntime } from "../../stores/chatState";

const THREAD = "thread-1";

function setStreaming(on: boolean) {
  useChatStore.setState({
    streamingByThread: on ? { [THREAD]: { turnId: "turn-1" } as ThreadStreamRuntime } : {},
  });
}

function startPending() {
  useBackgroundCompactStore.getState().start(THREAD, {
    compactionId: "compaction-1",
    coversThroughSeqNo: 4,
    prefixFingerprint: "fp",
    tokensBefore: 1,
    contextWindow: 2,
  });
}

beforeEach(() => {
  invokeCmd.mockReset();
  invokeCmd.mockResolvedValue({ cancelled: true });
  useBackgroundCompactStore.setState({ byThread: {} });
  setStreaming(true);
});

describe("BackgroundCompactRow", () => {
  it("shows only while a background compaction is pending for the thread", () => {
    render(<BackgroundCompactRow threadId={THREAD} />);
    expect(screen.queryByTestId("background-compact-row")).toBeNull();

    act(() => startPending());
    expect(screen.getByText("dock.chip.compact")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("compact.backgroundHint");

    act(() => useBackgroundCompactStore.getState().clear(THREAD, "compaction-1"));
    expect(screen.queryByTestId("background-compact-row")).toBeNull();
  });

  it("stays after the stream ends: the task may have been handed off for post-turn delivery", () => {
    render(<BackgroundCompactRow threadId={THREAD} />);
    act(() => startPending());
    expect(screen.getByTestId("background-compact-row")).toBeInTheDocument();

    act(() => setStreaming(false));
    expect(screen.getByTestId("background-compact-row")).toBeInTheDocument();
  });

  it("cancel clears the pending row and asks the sidecar to cancel that compaction", async () => {
    render(<BackgroundCompactRow threadId={THREAD} />);
    act(() => startPending());
    await act(async () => {
      fireEvent.click(screen.getByTestId("background-compact-cancel"));
    });
    expect(screen.queryByTestId("background-compact-row")).toBeNull();
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_WORKERS_CANCEL_COMPACTION, {
      threadId: THREAD,
      compactionId: "compaction-1",
    });
  });

  it("still drops the pending entry when the sidecar call fails", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("sidecar down"));
    act(() => startPending());
    await cancelBackgroundCompaction(THREAD, "compaction-1");
    expect(useBackgroundCompactStore.getState().byThread[THREAD]).toBeUndefined();
  });
});
