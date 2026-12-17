import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { HTML_SELECTION_TEST_ID as TEST_ID } from "./constants";
import { HtmlSelectionActions } from "./HtmlSelectionActions";

function setup(canReferToChat: boolean) {
  const handlers = { onCopy: vi.fn(), onQuote: vi.fn(), onComment: vi.fn() };
  render(<HtmlSelectionActions copied={false} canReferToChat={canReferToChat} {...handlers} />);
  return handlers;
}

describe("HtmlSelectionActions", () => {
  it("有对话分屏：复制、引用到对话、进行注释、注释并新建对话四项", () => {
    setup(true);
    for (const id of [TEST_ID.COPY, TEST_ID.QUOTE, TEST_ID.COMMENT, TEST_ID.COMMENT_NEW_CHAT]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it("没有可写的对话：不显示引用到对话，注释两项照常", () => {
    setup(false);
    expect(screen.queryByTestId(TEST_ID.QUOTE)).toBeNull();
    expect(screen.getByTestId(TEST_ID.COMMENT)).toBeTruthy();
    expect(screen.getByTestId(TEST_ID.COMMENT_NEW_CHAT)).toBeTruthy();
  });

  it("两个注释按钮分别带 newChat=false / true", () => {
    const { onComment } = setup(true);
    fireEvent.click(screen.getByTestId(TEST_ID.COMMENT));
    fireEvent.click(screen.getByTestId(TEST_ID.COMMENT_NEW_CHAT));
    expect(onComment.mock.calls).toEqual([[false], [true]]);
  });
});
