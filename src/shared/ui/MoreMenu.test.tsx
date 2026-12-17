import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { MoreMenu, type MoreMenuItem } from "./MoreMenu";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

const TRIGGER_LABEL = "more";

function setup(overrides: Partial<Record<string, Partial<MoreMenuItem>>> = {}) {
  const onCard = vi.fn();
  const handlers = { edit: vi.fn(), restart: vi.fn(), remove: vi.fn() };
  const items: MoreMenuItem[] = [
    { id: "edit", label: "Edit", onSelect: handlers.edit, ...overrides.edit },
    { id: "restart", label: "Restart", onSelect: handlers.restart, ...overrides.restart },
    { id: "remove", label: "Remove", danger: true, onSelect: handlers.remove, ...overrides.remove },
  ];
  render(
    <div>
      <div data-testid="card" onClick={onCard} onKeyDown={onCard}>
        <MoreMenu label={TRIGGER_LABEL} items={items} />
      </div>
      <button type="button">outside</button>
    </div>,
  );
  const trigger = screen.getByRole("button", { name: TRIGGER_LABEL });
  return { onCard, handlers, trigger, user: userEvent.setup() };
}

describe("MoreMenu", () => {
  it("触发按钮带 aria-haspopup / aria-expanded，点击开合菜单，不冒泡到卡片", async () => {
    const { onCard, trigger, user } = setup();
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
    await user.click(trigger);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(onCard).not.toHaveBeenCalled();
  });

  it("点菜单项执行并关闭，焦点回到触发按钮，不冒泡到卡片", async () => {
    const { onCard, handlers, trigger, user } = setup();
    await user.click(trigger);
    await user.click(await screen.findByRole("menuitem", { name: "Restart" }));
    expect(handlers.restart).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
    expect(onCard).not.toHaveBeenCalled();
  });

  it("危险项用危险色", async () => {
    const { trigger, user } = setup();
    await user.click(trigger);
    expect(await screen.findByRole("menuitem", { name: "Remove" })).toHaveClass("text-danger");
  });

  it.each(["{Enter}", " ", "{ArrowDown}"])("键盘 %s 打开菜单并聚焦第一项", async (key) => {
    const { onCard, trigger, user } = setup();
    trigger.focus();
    await user.keyboard(key);
    await screen.findByRole("menu");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus());
    expect(onCard).not.toHaveBeenCalled();
  });

  it("方向键循环移动，Home / End 跳首尾，跳过禁用项", async () => {
    const { trigger, user } = setup({ restart: { disabled: true } });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    const edit = await screen.findByRole("menuitem", { name: "Edit" });
    const remove = screen.getByRole("menuitem", { name: "Remove" });
    await waitFor(() => expect(edit).toHaveFocus());
    await user.keyboard("{ArrowDown}");
    expect(remove).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    expect(edit).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(remove).toHaveFocus();
    await user.keyboard("{Home}");
    expect(edit).toHaveFocus();
    await user.keyboard("{End}");
    expect(remove).toHaveFocus();
  });

  it("Escape 关闭并把焦点还给触发按钮", async () => {
    const { trigger, user } = setup();
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus());
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(trigger).toHaveFocus();
  });

  it("Tab 关闭菜单", async () => {
    const { trigger, user } = setup();
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(screen.getByRole("menuitem", { name: "Edit" })).toHaveFocus());
    await user.keyboard("{Tab}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("禁用项点了不触发、菜单不关", async () => {
    const { handlers, trigger, user } = setup({ restart: { disabled: true } });
    await user.click(trigger);
    const item = await screen.findByRole("menuitem", { name: "Restart" });
    expect(item).toBeDisabled();
    await user.click(item);
    expect(handlers.restart).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });

  it("点外部关闭", async () => {
    const { handlers, trigger, user } = setup();
    await user.click(trigger);
    await screen.findByRole("menu");
    await user.click(screen.getByRole("button", { name: "outside" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(handlers.edit).not.toHaveBeenCalled();
  });
});
