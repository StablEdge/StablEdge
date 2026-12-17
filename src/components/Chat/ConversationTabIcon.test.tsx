import { render, screen } from "@testing-library/react";
import { MessageCircle } from "../../shared/ui/icons";
import { beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { NetworkIcon } from "../../features/chat/master-slave/NetworkIcon";
import { ConversationTabIcon } from "./ConversationTabIcon";

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("ConversationTabIcon", () => {
  it("中断：右上角红点，位置与未读蓝点相同、带 ring-surface，title / aria-label 为中断文案", () => {
    render(<ConversationTabIcon icon={MessageCircle} running={false} unread={false} interrupted />);
    const dot = screen.getByTestId("conversation-tab-interrupted");
    expect(dot).toHaveClass("bg-danger", "ring-surface", "absolute", "-right-1", "-top-1");
    expect(dot).toHaveAttribute("aria-label", "对话意外中断");
    expect(dot.parentElement).toHaveAttribute("title", "对话意外中断");
  });

  it("中断盖过未读：只显示红点", () => {
    render(<ConversationTabIcon icon={MessageCircle} running={false} unread interrupted />);
    expect(screen.getByTestId("conversation-tab-interrupted")).toBeInTheDocument();
    expect(screen.queryByTestId("conversation-tab-unread")).not.toBeInTheDocument();
  });

  it("只未读：蓝点，不出现红点", () => {
    render(<ConversationTabIcon icon={MessageCircle} running={false} unread />);
    expect(screen.getByTestId("conversation-tab-unread")).toHaveClass(
      "bg-brand-500",
      "-right-1",
      "-top-1",
    );
    expect(screen.queryByTestId("conversation-tab-interrupted")).not.toBeInTheDocument();
  });

  it("运行中盖过中断：只显示转圈", () => {
    const { container } = render(
      <ConversationTabIcon icon={MessageCircle} running unread interrupted />,
    );
    expect(screen.queryByTestId("conversation-tab-interrupted")).not.toBeInTheDocument();
    expect(container.querySelector(".anticon-loading")).not.toBeNull();
  });

  it("中断与工作树角标叠加，title 两条都在", () => {
    render(
      <ConversationTabIcon
        icon={MessageCircle}
        running={false}
        unread={false}
        interrupted
        worktree="feat/x"
      />,
    );
    expect(screen.getByTestId("conversation-tab-interrupted")).toBeInTheDocument();
    const worktree = screen.getByTestId("conversation-tab-worktree");
    expect(worktree.parentElement).toHaveAttribute("title", "对话意外中断\nfeat/x");
  });

  it("主对话用网络图标作图标位，状态照常叠加", () => {
    render(<ConversationTabIcon icon={NetworkIcon} running={false} unread interrupted={false} />);
    const icon = screen.getByTestId("network-icon");
    expect(icon).toHaveAttribute("width", "13");
    expect(icon).toHaveClass("text-fg-muted");
    expect(screen.getByTestId("conversation-tab-unread")).toBeInTheDocument();
  });
});
