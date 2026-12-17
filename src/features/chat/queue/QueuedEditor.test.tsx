// @vitest-environment jsdom
import { render } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { MENTION_ATTR, SKILL_ATTR } from "../../../components/Chat/chatInput";
import type { QueuedMessage } from "../../../stores/queuedMessageStore";

vi.mock("../../../components/Chat/useChatAttachments", () => ({
  useChatAttachments: () => ({
    setAttachedFiles: vi.fn(),
    handlePaste: vi.fn(),
    isCopyingFiles: false,
  }),
}));
vi.mock("../../../components/Chat/EditableTextContextMenu", () => ({
  useEditableTextContextMenu: () => ({}),
}));

import { QueuedEditor } from "./QueuedEditor";

beforeAll(async () => {
  await initI18n("zh-CN");
});

function queued(options: Partial<QueuedMessage["options"]>): QueuedMessage {
  return {
    id: "q1",
    options: { content: "用 #pdf 问 @alice，#标题 不动", ...options },
  } as unknown as QueuedMessage;
}

describe("编辑排队消息", () => {
  it("入队时记下的技能 / 提及还原成 chip，其余 # 保持纯文本", () => {
    const view = render(
      <QueuedEditor
        threadId="t1"
        item={queued({ explicitSkills: ["pdf"], mentionUsers: ["alice"] })}
        onDone={vi.fn()}
      />,
    );
    const el = view.container.querySelector<HTMLElement>("[contenteditable]")!;
    expect(el.querySelector(`[${SKILL_ATTR}="pdf"]`)).not.toBeNull();
    expect(el.querySelector(`[${MENTION_ATTR}="alice"]`)).not.toBeNull();
    expect(el.querySelectorAll(`[${SKILL_ATTR}]`)).toHaveLength(1);
    expect(el.textContent).toContain("#标题");
  });

  it("没有记录时 #pdf 保持纯文本", () => {
    const view = render(<QueuedEditor threadId="t1" item={queued({})} onDone={vi.fn()} />);
    const el = view.container.querySelector<HTMLElement>("[contenteditable]")!;
    expect(el.querySelector(`[${SKILL_ATTR}]`)).toBeNull();
    expect(el.textContent).toContain("#pdf");
  });
});
