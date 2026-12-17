import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import { useThreadLinkStore } from "./threadLinkStore";
import { ThreadLinkNoticeToast } from "./ThreadLinkNoticeToast";
import { THREAD_LINK_MAX_SLAVES, THREAD_LINK_NOTICE_MS } from "./constants";

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useChatStore.setState({ focusedChatGroupId: "g1" });
  useThreadLinkStore.setState({ notice: { messageKey: "masterSlave.error.limit", seq: 1 } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ThreadLinkNoticeToast", () => {
  it("只在聚焦栏显示，并可手动关闭", async () => {
    const { rerender } = render(<ThreadLinkNoticeToast ownerId="g2" />);
    expect(screen.queryByTestId("thread-link-notice")).toBeNull();
    rerender(<ThreadLinkNoticeToast ownerId="g1" />);
    expect(screen.getByTestId("thread-link-notice")).toHaveTextContent(
      `一个主对话最多 ${THREAD_LINK_MAX_SLAVES} 个子对话`,
    );
    await userEvent.click(screen.getByRole("button", { name: "关闭提示" }));
    expect(useThreadLinkStore.getState().notice).toBeNull();
  });

  it("上限提示里的数字来自 THREAD_LINK_MAX_SLAVES，不是文案里写死的", () => {
    render(<ThreadLinkNoticeToast ownerId="g1" />);
    const text = screen.getByTestId("thread-link-notice").textContent ?? "";
    expect(text).not.toContain("{{max}}");
    expect(text.match(/\d+/)?.[0]).toBe(String(THREAD_LINK_MAX_SLAVES));
  });

  it("到时自动消失", () => {
    vi.useFakeTimers();
    render(<ThreadLinkNoticeToast ownerId="g1" />);
    act(() => {
      vi.advanceTimersByTime(THREAD_LINK_NOTICE_MS);
    });
    expect(useThreadLinkStore.getState().notice).toBeNull();
  });
});
