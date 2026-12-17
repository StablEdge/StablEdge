import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { QueuedMessages } from "./QueuedMessages";
import type { QueuedMessagesControls } from "./useQueuedMessages";

vi.mock("./QueuedEditor", () => ({
  QueuedEditor: ({ onDone }: { onDone: () => void }) => (
    <button type="button" data-testid="queued-editor" onClick={onDone} />
  ),
}));

const THREAD = "thread-1";

function controls(overrides: Partial<QueuedMessagesControls> = {}): QueuedMessagesControls {
  return {
    enqueue: vi.fn(),
    sendNow: vi.fn(),
    sendNext: vi.fn(),
    forceSend: vi.fn(),
    steerOrSend: vi.fn(),
    canSendNow: false,
    canForceSend: true,
    ...overrides,
  };
}

function firstId() {
  return useQueuedMessageStore.getState().queueByThread[THREAD][0].id;
}

beforeEach(() => {
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  const { enqueue } = useQueuedMessageStore.getState();
  enqueue(THREAD, { content: "第一条 <file:f1|a.png|D:/a.png>" });
  enqueue(THREAD, { content: "第二条" });
});

describe("QueuedMessages", () => {
  it("空队列不渲染", () => {
    useQueuedMessageStore.getState().clear(THREAD);
    const { container } = render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("每行显示序号与 chip 预览，而不是原始 marker 文本", () => {
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    const rows = screen.getAllByTestId("queued-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("1");
    // 图片 chip 只显示缩略图 / 图标，文件名放在 title 首行（433afe61）；第二行是「双击打开」提示。
    expect(within(rows[0]).getByTitle(/^a\.png(\s|$)/)).toBeInTheDocument();
    expect(rows[0]).not.toHaveTextContent("<file:");
  });

  it("暂停后头部显示暂停态，正在回答时继续只解除暂停", () => {
    const queue = controls();
    render(<QueuedMessages threadId={THREAD} queue={queue} />);
    fireEvent.click(screen.getByTestId("queued-toggle-pause"));
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(true);
    expect(screen.getByTestId("queued-messages")).toHaveAttribute("data-paused");
    expect(screen.getByRole("status")).toHaveTextContent("queue.pausedCount");

    fireEvent.click(screen.getByTestId("queued-toggle-pause"));
    expect(useQueuedMessageStore.getState().pausedByThread[THREAD]).toBe(false);
    expect(queue.sendNow).not.toHaveBeenCalled();
  });

  it("空闲时继续立即发出队首", () => {
    const queue = controls({ canSendNow: true, canForceSend: false });
    useQueuedMessageStore.getState().setPaused(THREAD, true);
    render(<QueuedMessages threadId={THREAD} queue={queue} />);
    fireEvent.click(screen.getByTestId("queued-toggle-pause"));
    expect(queue.sendNow).toHaveBeenCalledWith(firstId());
  });

  it("清空移除本对话全部排队", () => {
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    fireEvent.click(screen.getByTestId("queued-clear"));
    expect(useQueuedMessageStore.getState().queueByThread[THREAD]).toHaveLength(0);
  });

  it("编辑时该行原位换成编辑组件，完成后换回", () => {
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    fireEvent.click(screen.getAllByRole("button", { name: "queue.edit" })[0]);
    expect(screen.getAllByTestId("queued-row")).toHaveLength(1);
    expect(useQueuedMessageStore.getState().editingByThread[THREAD]).toBe(firstId());
    fireEvent.click(screen.getByTestId("queued-editor"));
    expect(screen.getAllByTestId("queued-row")).toHaveLength(2);
    expect(useQueuedMessageStore.getState().editingByThread[THREAD]).toBeUndefined();
  });

  it("队首正在编辑时「继续」不拿原文抢发，交给调度", () => {
    const queue = controls({ canSendNow: true, canForceSend: false });
    useQueuedMessageStore.getState().setPaused(THREAD, true);
    render(<QueuedMessages threadId={THREAD} queue={queue} />);
    fireEvent.click(screen.getAllByRole("button", { name: "queue.edit" })[0]);
    fireEvent.click(screen.getByTestId("queued-toggle-pause"));
    expect(queue.sendNow).not.toHaveBeenCalled();
    expect(queue.sendNext).toHaveBeenCalledTimes(1);
  });

  it("面板卸载时结束编辑，队列不会被一直按住", () => {
    const view = render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    fireEvent.click(screen.getAllByRole("button", { name: "queue.edit" })[0]);
    view.unmount();
    expect(useQueuedMessageStore.getState().editingByThread[THREAD]).toBeUndefined();
  });

  it("生成中点 ↑ 走静默插话（steerOrSend），不打断", () => {
    const queue = controls();
    render(<QueuedMessages threadId={THREAD} queue={queue} />);
    fireEvent.click(screen.getAllByRole("button", { name: "queue.steer" })[0]);
    expect(queue.steerOrSend).toHaveBeenCalledWith(firstId());
    expect(queue.forceSend).not.toHaveBeenCalled();
  });

  it("Shift+点击 ↑ 与「停止并发送」按钮都走 forceSend", () => {
    const queue = controls();
    render(<QueuedMessages threadId={THREAD} queue={queue} />);
    fireEvent.click(screen.getAllByRole("button", { name: "queue.steer" })[0], { shiftKey: true });
    expect(queue.forceSend).toHaveBeenCalledWith(firstId());
    fireEvent.click(screen.getAllByTestId("queued-force-send")[0]);
    expect(queue.forceSend).toHaveBeenCalledTimes(2);
    expect(queue.steerOrSend).not.toHaveBeenCalled();
  });

  it("插话中的一行显示状态、不再提供发送按钮", () => {
    useQueuedMessageStore.getState().setSteering(THREAD, firstId(), true);
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    const [row] = screen.getAllByTestId("queued-row");
    expect(within(row).getByTestId("queued-steering")).toHaveTextContent("queue.steering");
    expect(within(row).queryByRole("button", { name: "queue.steer" })).toBeNull();
    expect(within(row).queryByTestId("queued-force-send")).toBeNull();
  });
});
