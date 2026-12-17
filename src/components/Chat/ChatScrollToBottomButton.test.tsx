import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ChatScrollToBottomButton } from "./ChatScrollToBottomButton";

describe("ChatScrollToBottomButton", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
  });

  it("带「回到底部」提示，点击回调", () => {
    const onClick = vi.fn();
    render(<ChatScrollToBottomButton onClick={onClick} />);
    const button = screen.getByTitle("回到底部");
    expect(button).toHaveClass("sd-scrollBtn");
    expect(button).toHaveAttribute("type", "button");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
