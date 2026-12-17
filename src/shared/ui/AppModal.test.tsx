import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
  AppModalSidebar,
} from "./AppModal";

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

describe("AppModal", () => {
  it.each([
    ["compact", "w-modal-sm"],
    ["form", "w-modal-form"],
    ["workspace", "w-modal-lg"],
  ] as const)("renders the %s surface", (variant, expectedClass) => {
    render(
      <AppModal variant={variant} onClose={vi.fn()}>
        <AppModalHeader title={`${variant} title`} />
        <AppModalBody>content</AppModalBody>
      </AppModal>,
    );

    const dialog = screen.getByRole("dialog", { name: `${variant} title` });
    expect(dialog.firstElementChild).toHaveClass(expectedClass);
  });

  it("composes header, sidebar, body, and footer", () => {
    render(
      <AppModal variant="workspace" onClose={vi.fn()}>
        <AppModalHeader title="技能详情" description="说明" meta="元数据">
          <button type="button">头部操作</button>
        </AppModalHeader>
        <AppModalBody padded={false} scrollable={false}>
          <AppModalSidebar>文件树</AppModalSidebar>
          <main>编辑器</main>
        </AppModalBody>
        <AppModalFooter>
          <button type="button">保存</button>
        </AppModalFooter>
      </AppModal>,
    );

    expect(screen.getByRole("dialog", { name: "技能详情" })).toBeInTheDocument();
    expect(screen.getByText("文件树")).toBeInTheDocument();
    expect(screen.getByText("编辑器")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument();
  });

  it("uses the standard close button", () => {
    const onClose = vi.fn();
    render(
      <AppModal variant="compact" onClose={onClose}>
        <AppModalHeader title="确认删除" closeLabel="关闭确认框" />
        <AppModalBody>content</AppModalBody>
      </AppModal>,
    );

    fireEvent.click(screen.getByRole("button", { name: "关闭确认框" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("hides passive close controls when not dismissible", () => {
    const onClose = vi.fn();
    render(
      <AppModal variant="form" onClose={onClose} dismissible={false}>
        <AppModalHeader title="处理中" closeLabel="关闭" />
        <AppModalBody>content</AppModalBody>
      </AppModal>,
    );

    expect(screen.queryByRole("button", { name: "关闭" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the close button when only light dismiss is redirected", () => {
    const onClose = vi.fn();
    const onLightDismiss = vi.fn();
    render(
      <AppModal variant="form" onClose={onClose} onLightDismiss={onLightDismiss}>
        <AppModalHeader title="新建项目" closeLabel="关闭" />
        <AppModalBody>content</AppModalBody>
      </AppModal>,
    );

    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onLightDismiss).toHaveBeenCalledTimes(2);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledOnce();
  });
});
