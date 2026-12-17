import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MESSAGE_ORIGIN, MessageOriginFrame } from "./MessageOriginBadge";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("MessageOriginFrame", () => {
  it("标签靠右、气泡拉满宽度（外层不用 items-end，否则气泡缩到内容宽）", () => {
    render(
      <MessageOriginFrame origin={MESSAGE_ORIGIN.USER_STEER}>
        <div data-testid="bubble">插话</div>
      </MessageOriginFrame>,
    );
    const frame = screen.getByTestId("message-origin-frame");
    expect(frame.className).not.toContain("items-end");
    expect(screen.getByTestId("message-origin-badge").className).toContain("self-end");
    expect(screen.getByTestId("bubble").parentElement).toBe(frame);
  });
});
