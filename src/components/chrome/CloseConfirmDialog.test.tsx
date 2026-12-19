import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CloseConfirmDialog } from "./CloseConfirmDialog";

// 宿主平台在这里显式切换：第一项的标题和说明在 Linux 上换一句话（`platform/closeToTrayText.ts`）。
const host = vi.hoisted(() => ({ linux: false }));
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => host.linux,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

beforeEach(() => {
  host.linux = false;
});

describe("CloseConfirmDialog", () => {
  it("uses the compact modal and preserves the selected close behavior", () => {
    const onChoose = vi.fn();
    render(<CloseConfirmDialog onChoose={onChoose} onCancel={vi.fn()} />);

    expect(screen.getByRole("dialog", { name: "closeDialog.title" }).firstElementChild).toHaveClass(
      "w-modal-sm",
    );

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /closeDialog\.exit\.title/ }));
    expect(onChoose).toHaveBeenCalledWith("exit", true);
  });

  it("closes with Escape", () => {
    const onCancel = vi.fn();
    render(<CloseConfirmDialog onChoose={vi.fn()} onCancel={onCancel} />);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("非 Linux：第一项只有原来的标题，不挂说明（Q-615）", () => {
    const onChoose = vi.fn();
    render(<CloseConfirmDialog onChoose={onChoose} onCancel={vi.fn()} />);

    expect(screen.getByText("closeDialog.tray.title")).toBeInTheDocument();
    expect(screen.queryByText("closeDialog.tray.desc")).toBeNull();
    expect(screen.queryByText("closeDialog.tray.titleLinux")).toBeNull();
    expect(screen.queryByText("closeDialog.tray.descLinux")).toBeNull();

    fireEvent.click(screen.getByText("closeDialog.tray.title"));
    expect(onChoose).toHaveBeenCalledWith("tray", false);
  });

  it("Linux：第一项换成不说托盘在哪的标题和说明，选它还是 tray", () => {
    host.linux = true;
    const onChoose = vi.fn();
    render(<CloseConfirmDialog onChoose={onChoose} onCancel={vi.fn()} />);

    expect(screen.getByText("closeDialog.tray.titleLinux")).toBeInTheDocument();
    expect(screen.getByText("closeDialog.tray.descLinux")).toBeInTheDocument();
    expect(screen.queryByText("closeDialog.tray.title")).toBeNull();
    expect(screen.queryByText("closeDialog.tray.desc")).toBeNull();

    fireEvent.click(screen.getByText("closeDialog.tray.titleLinux"));
    expect(onChoose).toHaveBeenCalledWith("tray", false);
  });
});
