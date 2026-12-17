import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";

import { AccountMenuTrigger } from "./AccountMenuTrigger";

const NAME = "Alice";
const NAME_CLASS = "min-w-0 flex-1 truncate text-body font-medium";

function renderTrigger(extra: Partial<Parameters<typeof AccountMenuTrigger>[0]> = {}) {
  const onToggle = vi.fn();
  const view = render(
    <AccountMenuTrigger
      sidebarOpen
      open={false}
      displayName={NAME}
      avatarUrl=""
      onToggle={onToggle}
      {...extra}
    />,
  );
  return { ...view, onToggle };
}

describe("AccountMenuTrigger 可选参数（P-048）", () => {
  it("不传 leading / label 时与原来逐字一致：头像兜底、名称、箭头，aria-label 是账号名", () => {
    const plain = renderTrigger();
    const html = plain.container.innerHTML;
    plain.unmount();
    const explicit = renderTrigger({ leading: undefined, label: undefined });
    expect(explicit.container.innerHTML).toBe(html);

    const button = screen.getByRole("button");
    expect(button.getAttribute("aria-label")).toBe(NAME);
    expect(button.getAttribute("title")).toBe(NAME);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const [avatar, name, chevron] = Array.from(button.children);
    expect(avatar.className).toContain("bg-avatar-fallback");
    expect(name.tagName).toBe("SPAN");
    expect(name.className).toBe(NAME_CLASS);
    expect(name.textContent).toBe(NAME);
    expect(chevron.getAttribute("class")).toContain("rotate-180");
    expect(button.children).toHaveLength(3);
  });

  it("传 leading / label 时替换头像位和名称位，读屏名称跟着 label 走，点击仍调 onToggle", () => {
    const { onToggle } = renderTrigger({
      open: true,
      leading: <i data-testid="lead" />,
      label: <span data-testid="label">today 12K tokens</span>,
    });
    const button = screen.getByRole("button", { name: "today 12K tokens" });
    expect(button.hasAttribute("aria-label")).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.children[0]).toBe(screen.getByTestId("lead"));
    expect(button.children[1]).toBe(screen.getByTestId("label"));
    expect(button.textContent).not.toContain(NAME);
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});
