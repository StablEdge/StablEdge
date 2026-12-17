// @vitest-environment jsdom
import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ModalShell } from "./ModalShell";

const suspendBrowserViews = vi.hoisted(() => vi.fn());

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: suspendBrowserViews,
}));

describe("ModalShell", () => {
  it("portals to body, labels the dialog, and closes with Escape", () => {
    const onClose = vi.fn();
    render(
      createElement(ModalShell, {
        title: "最终产物",
        onClose,
        children: createElement("p", null, "content"),
      }),
    );

    const dialog = screen.getByRole("dialog");
    expect(dialog.parentElement).toBe(document.body);
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBe(screen.getByRole("heading").id);
    expect(suspendBrowserViews).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes from the backdrop but not from card content", () => {
    const onClose = vi.fn();
    render(
      createElement(ModalShell, {
        title: "确认",
        onClose,
        children: createElement("button", null, "内部操作"),
      }),
    );

    fireEvent.mouseDown(screen.getByRole("button", { name: "内部操作" }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("restores focus when unmounted", () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();

    const view = render(
      createElement(ModalShell, {
        title: "确认",
        onClose: vi.fn(),
        children: createElement("p", null, "content"),
      }),
    );

    expect(document.activeElement).toBe(screen.getByRole("dialog"));
    view.unmount();
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  it("can disable backdrop and Escape dismissal", () => {
    const onClose = vi.fn();
    render(
      createElement(ModalShell, {
        title: "处理中",
        onClose,
        dismissible: false,
        children: createElement("p", null, "content"),
      }),
    );

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
  });
});
