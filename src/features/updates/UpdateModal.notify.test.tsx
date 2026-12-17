import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UPDATE_MODE } from "../../api/updatePolicyConstants";
import { UpdateModal } from "./UpdateModal";

/** 只提示的版本：更新窗口不提供下载安装，主按钮是「前往下载页」，始终可以关闭。 */

const mocks = vi.hoisted(() => ({
  closeModal: vi.fn(),
  openModal: vi.fn(),
  downloadAndInstall: vi.fn().mockResolvedValue(undefined),
  openDownloadPage: vi.fn().mockResolvedValue(undefined),
  status: "available" as string,
  updateMode: "notify" as string,
  error: null as string | null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));
vi.mock("./useActiveUserWork", () => ({
  useHasActiveUserWork: () => false,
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
      forceUpdate: false,
      readyVersion: null,
      updateMode: mocks.updateMode,
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      releaseNotes: "New features",
      releaseImages: [],
      releaseImagesState: "fresh",
      progress: null,
      error: mocks.error,
      downloadAndInstall: mocks.downloadAndInstall,
      openDownloadPage: mocks.openDownloadPage,
      closeModal: mocks.closeModal,
      openModal: mocks.openModal,
    }),
}));

describe("UpdateModal 只提示的版本", () => {
  beforeEach(() => {
    mocks.status = "available";
    mocks.updateMode = UPDATE_MODE.NOTIFY;
    mocks.error = null;
    mocks.closeModal.mockClear();
    mocks.downloadAndInstall.mockClear();
    mocks.openDownloadPage.mockClear();
  });

  it("主按钮是前往下载页，点了不走下载安装", () => {
    render(<UpdateModal />);

    expect(screen.getByRole("dialog", { name: "updates.reminderTitle" })).toBeInTheDocument();
    expect(screen.getByText("updates.notify.hint")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "updates.forced.action" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "updates.notify.action" }));

    expect(mocks.openDownloadPage).toHaveBeenCalledOnce();
    expect(mocks.downloadAndInstall).not.toHaveBeenCalled();
  });

  it("可以稍后再说", () => {
    render(<UpdateModal />);

    fireEvent.click(screen.getByRole("button", { name: "updates.modal.later" }));

    expect(mocks.closeModal).toHaveBeenCalledOnce();
  });

  it("一次手动检查失败不改按钮，也不显示下载失败", () => {
    mocks.status = "error";
    mocks.error = "network down";
    render(<UpdateModal />);

    expect(screen.getByRole("button", { name: "updates.notify.action" })).toBeEnabled();
    expect(screen.queryByText("updates.forced.failed")).toBeNull();
    expect(screen.queryByRole("button", { name: "updates.forced.retry" })).toBeNull();
  });

  it("应用内安装的版本：主按钮仍是下载并安装", () => {
    mocks.updateMode = UPDATE_MODE.IN_APP;
    render(<UpdateModal />);

    fireEvent.click(screen.getByRole("button", { name: "updates.forced.action" }));

    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.openDownloadPage).not.toHaveBeenCalled();
    expect(screen.queryByText("updates.notify.hint")).toBeNull();
  });
});
