/**
 * 终端结果不再刷新改动栏之后，终端写下的改动靠这两个时点进栏（Q446 ②）：
 * 切到对话时立即拉一次、一轮结束时节流刷新一次。这里锁住它们不被顺手去掉。
 */
import { act, render, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useChatStore } from "../../../stores/chatStore";
import { resetEditChangesRefresh, useEditChangesStore } from "../../../stores/editChangesStore";
import { EditChangesBar } from "./EditChangesBar";

const invokeCmd = vi.hoisted(() => vi.fn(async (_cmd: string, _args?: unknown) => []));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../../platform/accountScope", () => ({ requireAccountScopeToken: () => "scope" }));
vi.mock("../../../stores/streamHandlers/fileRefresh", () => ({
  scheduleFileMutationRefresh: vi.fn(),
}));
vi.mock("../../chat-peek/openFromChat", () => ({
  openChatFile: vi.fn(() => Promise.resolve()),
  wantsDirectOpen: () => false,
}));
vi.mock("../../../components/editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));

const TID = "t1";
const scheduleRefresh = vi.fn();
const realScheduleRefresh = useEditChangesStore.getState().scheduleRefresh;

beforeEach(() => {
  invokeCmd.mockClear();
  scheduleRefresh.mockClear();
  resetEditChangesRefresh();
  useEditChangesStore.setState({
    changesByThread: {},
    batchesByThread: {},
    scheduleRefresh: realScheduleRefresh,
  });
  useChatStore.setState({ streamingByThread: {} } as never);
});

describe("EditChangesBar 刷新时点", () => {
  it("切到对话时立即拉一次改动列表", async () => {
    render(<EditChangesBar threadId={TID} active />);
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("edit_changes_list", { threadId: TID }),
    );
  });

  it("一轮结束（流式 → 停止）时节流刷新本对话", async () => {
    useEditChangesStore.setState({ scheduleRefresh });
    useChatStore.setState({
      streamingByThread: { [TID]: { turnId: "turn", streamId: "stream" } },
    } as never);
    render(<EditChangesBar threadId={TID} active />);
    expect(scheduleRefresh).not.toHaveBeenCalled();

    act(() => {
      useChatStore.setState({ streamingByThread: {} } as never);
    });
    await waitFor(() => expect(scheduleRefresh).toHaveBeenCalledWith(TID));
    expect(scheduleRefresh).toHaveBeenCalledTimes(1);
  });
});
