import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ChatTaskCardFooter,
  ChatTaskCardHeader,
  ChatTaskCardProgress,
  ChatTaskCardShell,
} from "./ChatTaskCardShell";

describe("ChatTaskCardShell", () => {
  it("renders borderless mist block chrome and slots", () => {
    render(
      <ChatTaskCardShell>
        <ChatTaskCardHeader title="Task" icon={<span>icon</span>} description="Description" />
        <ChatTaskCardProgress value={40} />
        <ChatTaskCardFooter>Actions</ChatTaskCardFooter>
      </ChatTaskCardShell>,
    );

    const shell = screen.getByText("Task").closest(".rounded-chat-block");
    expect(shell).toHaveClass("bg-chat-block");
    expect(shell).not.toHaveClass("border");
    expect(shell?.className).not.toContain("shadow");
    expect(screen.getByText("Description")).toBeInTheDocument();
    expect(screen.getByText("Actions")).toHaveClass("border-chat-divider");
  });

  it("supports collapsible headers and clamps progress", () => {
    const onToggle = vi.fn();
    const { container } = render(
      <ChatTaskCardShell>
        <ChatTaskCardHeader title="Todo" onToggle={onToggle} expanded={false} />
        <ChatTaskCardProgress value={120} complete />
      </ChatTaskCardShell>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Todo" }));
    expect(onToggle).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Todo" })).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector('[style="width: 100%;"]')).toHaveClass("bg-fg-muted");
  });
});
