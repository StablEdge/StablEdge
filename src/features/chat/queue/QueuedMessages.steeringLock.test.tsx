/**
 * Q486：「插话中」的排队项已交给 sidecar、撤不回——行内不能编辑 / 删除，双击不进编辑，
 * 「清空」保留它；全是插话项时「清空」禁用。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import { QueuedMessages } from "./QueuedMessages";
import type { QueuedMessagesControls } from "./useQueuedMessages";

vi.mock("./QueuedEditor", () => ({
  QueuedEditor: () => <div data-testid="queued-editor" />,
}));

const THREAD = "thread-1";
const STEER_TEXT = "顺便把端口改成 8080";
const QUEUED_TEXT = "普通排队";

function controls(): QueuedMessagesControls {
  return {
    enqueue: vi.fn(),
    sendNow: vi.fn(),
    sendNext: vi.fn(),
    forceSend: vi.fn(),
    steerOrSend: vi.fn(),
    canSendNow: false,
    canForceSend: true,
  };
}

function queued() {
  return useQueuedMessageStore.getState().queueByThread[THREAD] ?? [];
}

function steerFirst() {
  useQueuedMessageStore.getState().setSteering(THREAD, queued()[0].id, true);
}

beforeEach(() => {
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  const { enqueue } = useQueuedMessageStore.getState();
  enqueue(THREAD, { content: STEER_TEXT });
  enqueue(THREAD, { content: QUEUED_TEXT });
});

describe("QueuedMessages 插话中锁定", () => {
  it("插话中的行没有编辑 / 删除按钮，双击不进编辑，并带锁定提示", () => {
    steerFirst();
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    const [steerRow, normalRow] = screen.getAllByTestId("queued-row");

    expect(within(steerRow).queryByRole("button", { name: "queue.edit" })).toBeNull();
    expect(within(steerRow).queryByRole("button", { name: "queue.remove" })).toBeNull();
    expect(within(normalRow).getByRole("button", { name: "queue.edit" })).toBeInTheDocument();
    expect(within(normalRow).getByRole("button", { name: "queue.remove" })).toBeInTheDocument();
    expect(steerRow).toHaveAttribute("title", "queue.steeringLocked");
    expect(within(steerRow).getByTestId("queued-steering")).toHaveAttribute(
      "title",
      "queue.steeringLocked",
    );

    fireEvent.doubleClick(within(steerRow).getByText(STEER_TEXT));
    expect(useQueuedMessageStore.getState().editingByThread[THREAD]).toBeUndefined();
    expect(screen.queryByTestId("queued-editor")).toBeNull();
  });

  it("清空只清普通排队项，插话中的行留下并提示会保留", () => {
    steerFirst();
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    const clear = screen.getByTestId("queued-clear");
    expect(clear).toHaveAttribute("title", "queue.clearKeepsSteering");
    expect(clear).toBeEnabled();

    fireEvent.click(clear);

    expect(queued().map((item) => item.options.content)).toEqual([STEER_TEXT]);
    const [row] = screen.getAllByTestId("queued-row");
    expect(within(row).getByTestId("queued-steering")).toBeInTheDocument();
    expect(screen.getByTestId("queued-clear")).toBeDisabled();
  });

  it("全是插话项时清空按钮禁用；没有插话项时不带保留提示", () => {
    const view = render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    expect(screen.getByTestId("queued-clear")).not.toHaveAttribute("title");
    view.unmount();

    for (const item of queued()) {
      useQueuedMessageStore.getState().setSteering(THREAD, item.id, true);
    }
    render(<QueuedMessages threadId={THREAD} queue={controls()} />);
    expect(screen.getByTestId("queued-clear")).toBeDisabled();
  });
});
