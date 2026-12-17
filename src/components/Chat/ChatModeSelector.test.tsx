import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ChatModeSelector } from "./ChatModeSelector";

describe("ChatModeSelector overlay boundary", () => {
  it("紧凑模式隐藏当前模式文字，避免挤占模型选择器", () => {
    render(<ChatModeSelector value="agent" onChange={vi.fn()} compact />);

    expect(screen.queryByText(/mode\.agentLite\.label/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button")).toHaveAttribute("title");
  });

  it("portals options, selects a mode, and restores focus after Escape", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(<ChatModeSelector value="agent" onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: /mode\.agentLite\.label/i });

    await user.click(trigger);
    const listbox = await screen.findByRole("listbox");
    expect(container).not.toContainElement(listbox);
    expect(document.body).toContainElement(listbox);
    expect(listbox.style.position).toBe("fixed");

    await user.click(screen.getByRole("option", { name: /mode\.chat\.label/i }));
    expect(onChange).toHaveBeenCalledWith("chat");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());

    await user.click(trigger);
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
      expect(trigger).toHaveFocus();
    });
  });
});
