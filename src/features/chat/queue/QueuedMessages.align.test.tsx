import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import {
  COMPOSER_BLEED_ROW_CLASS,
  COMPOSER_BLEED_X_CLASS,
  COMPOSER_INSET_X_CLASS,
} from "../composer/composerClasses";
import { QueuedMessages } from "./QueuedMessages";
import type { QueuedMessagesControls } from "./useQueuedMessages";

vi.mock("./QueuedEditor", () => ({
  QueuedEditor: () => <div data-testid="queued-editor" />,
}));

const THREAD = "thread-align";

const controls: QueuedMessagesControls = {
  enqueue: vi.fn(),
  sendNow: vi.fn(),
  sendNext: vi.fn(),
  forceSend: vi.fn(),
  steerOrSend: vi.fn(),
  canSendNow: false,
  canForceSend: true,
};

function classesOf(className: string): string[] {
  return className.split(" ").filter(Boolean);
}

beforeEach(() => {
  useQueuedMessageStore.setState(useQueuedMessageStore.getInitialState(), true);
  const { enqueue } = useQueuedMessageStore.getState();
  enqueue(THREAD, { content: "第一条" });
  enqueue(THREAD, { content: "第二条" });
});

// 用户 12-01：排队头、排队项和主输入框共用同一条左右内容线（px-composer）。
describe("QueuedMessages 水平对齐", () => {
  it("头部和列表都用输入框的横向内边距", () => {
    render(<QueuedMessages threadId={THREAD} queue={controls} />);
    const header = screen.getByRole("status").parentElement!;
    const list = screen.getByRole("list");
    for (const element of [header, list]) {
      expect(element).toHaveClass(...classesOf(COMPOSER_INSET_X_CLASS));
    }
  });

  it("行的悬停底色往内边距里出一档，内容仍在内容线上", () => {
    render(<QueuedMessages threadId={THREAD} queue={controls} />);
    for (const row of screen.getAllByTestId("queued-row")) {
      expect(row).toHaveClass(...classesOf(COMPOSER_BLEED_ROW_CLASS));
    }
  });

  it("拖动把手和序号共用打头那一格，正文前不再另占把手位", () => {
    render(<QueuedMessages threadId={THREAD} queue={controls} />);
    const [row] = screen.getAllByTestId("queued-row");
    const handle = within(row).getByRole("button", { name: "queue.dragHandle" });
    const slot = handle.parentElement!;
    expect(slot.parentElement).toBe(row);
    expect(slot).toHaveTextContent("1");
    expect(row.firstElementChild).toBe(slot);
  });

  it("排队编辑框和行一样外出一档，保持原来的位置", () => {
    const id = useQueuedMessageStore.getState().queueByThread[THREAD][0].id;
    useQueuedMessageStore.getState().beginEdit(THREAD, id);
    render(<QueuedMessages threadId={THREAD} queue={controls} />);
    const item = screen.getByTestId("queued-editor").closest("li")!;
    expect(item).toHaveClass(...classesOf(COMPOSER_BLEED_X_CLASS));
  });
});
