import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UpdateModal } from "./UpdateModal";

/** U1：安装包已在后台下好时，更新窗口变成「重启并更新」的确认窗口。 */

const mocks = vi.hoisted(() => ({
  closeModal: vi.fn(),
  openModal: vi.fn(),
  downloadAndInstall: vi.fn().mockResolvedValue(undefined),
  status: "ready" as string,
  forceUpdate: false,
  readyVersion: "1.1.0" as string | null,
  activeWork: false,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("./useActiveUserWork", () => ({
  useHasActiveUserWork: () => mocks.activeWork,
}));
vi.mock("./UpdateHighlightsCarousel", () => ({
  UpdateHighlightsCarousel: () => <div data-testid="carousel" />,
}));
vi.mock("./updateStore", () => ({
  useUpdateStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      status: mocks.status,
      modalOpen: true,
      presentPending: false,
      canDownload: true,
      forceUpdate: mocks.forceUpdate,
      readyVersion: mocks.readyVersion,
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      releaseNotes: "New features",
      releaseImages: [],
      releaseImagesState: "fresh",
      progress: null,
      error: null,
      downloadAndInstall: mocks.downloadAndInstall,
      closeModal: mocks.closeModal,
      openModal: mocks.openModal,
    }),
}));

describe("UpdateModal 已就绪", () => {
  beforeEach(() => {
    mocks.status = "ready";
    mocks.forceUpdate = false;
    mocks.readyVersion = "1.1.0";
    mocks.activeWork = false;
    mocks.closeModal.mockClear();
    mocks.downloadAndInstall.mockClear();
  });

  it("标题和主按钮换成已就绪的说法，点主按钮走安装", () => {
    render(<UpdateModal />);

    expect(screen.getByRole("dialog", { name: "updates.ready.title" })).toBeInTheDocument();
    // 没有任务在跑时按钮下面不再写说明（Q-615）。
    expect(screen.queryByText("updates.ready.activeWork")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "updates.ready.action" }));

    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
  });

  it("可以稍后再说", () => {
    render(<UpdateModal />);

    fireEvent.click(screen.getByRole("button", { name: "updates.modal.later" }));

    expect(mocks.closeModal).toHaveBeenCalledOnce();
  });

  it("有任务在跑时提醒重启会中断，按钮仍可用", () => {
    mocks.activeWork = true;
    render(<UpdateModal />);

    expect(screen.getByText("updates.ready.activeWork")).toBeInTheDocument();
    expect(screen.queryByText("updates.ready.hint")).toBeNull();
    expect(screen.getByRole("button", { name: "updates.ready.action" })).toBeEnabled();
  });

  it("重新检查期间（checking）仍显示已就绪", () => {
    mocks.status = "checking";
    render(<UpdateModal />);

    expect(screen.getByRole("button", { name: "updates.ready.action" })).toBeEnabled();
  });

  it("强制更新且已就绪：强制标题，主按钮是重启并更新，不能关闭", () => {
    mocks.forceUpdate = true;
    render(<UpdateModal />);

    expect(screen.getByRole("dialog", { name: "updates.forced.title" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "updates.ready.action" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "updates.modal.later" })).toBeNull();
    expect(screen.getByText("updates.forced.required")).toBeInTheDocument();
  });

  it("安装中不再显示已就绪的说明", () => {
    mocks.status = "installing";
    render(<UpdateModal />);

    expect(screen.getByRole("button", { name: "updates.forced.installing" })).toBeDisabled();
    expect(screen.queryByText("updates.ready.hint")).toBeNull();
  });
});
