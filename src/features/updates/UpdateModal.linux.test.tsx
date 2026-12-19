import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UPDATE_MODE } from "../../api/updatePolicyConstants";
import { UPDATE_LINUX_ERROR } from "../../platform/updateStagingErrorCodes";
import type { PackageRevisions } from "./hostUpdateFlow";
import { UpdateModal } from "./UpdateModal";

/**
 * Linux（宿主安装）：下载没有进度只说「正在下载」；装不上时按错误码给文案，
 * 一直给「重试」和「手动安装」；安装时提示会弹系统授权框。
 */

const mocks = vi.hoisted(() => ({
  closeModal: vi.fn(),
  openModal: vi.fn(),
  downloadAndInstall: vi.fn().mockResolvedValue(undefined),
  openDownloadPage: vi.fn().mockResolvedValue(undefined),
  openManualInstall: vi.fn().mockResolvedValue(undefined),
  status: "available" as string,
  error: null as string | null,
  errorCode: null as string | null,
  hostInstaller: true,
  updateMode: "" as string,
  latestVersion: "0.4.7",
  packageRevisions: null as PackageRevisions | null,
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
      currentVersion: "0.4.6",
      latestVersion: mocks.latestVersion,
      packageRevisions: mocks.packageRevisions,
      releaseNotes: "New features",
      releaseImages: [],
      releaseImagesState: "fresh",
      progress: null,
      error: mocks.error,
      errorCode: mocks.errorCode,
      hostInstaller: mocks.hostInstaller,
      downloadAndInstall: mocks.downloadAndInstall,
      openDownloadPage: mocks.openDownloadPage,
      openManualInstall: mocks.openManualInstall,
      closeModal: mocks.closeModal,
      openModal: mocks.openModal,
    }),
}));

describe("UpdateModal on Linux", () => {
  beforeEach(() => {
    mocks.status = "available";
    mocks.error = null;
    mocks.errorCode = null;
    mocks.hostInstaller = true;
    mocks.updateMode = UPDATE_MODE.IN_APP;
    mocks.latestVersion = "0.4.7";
    mocks.packageRevisions = null;
    vi.clearAllMocks();
  });

  it("shows package revisions when only the revision changes", () => {
    mocks.latestVersion = "0.4.6";
    mocks.packageRevisions = { version: "0.4.6", current: 1, latest: 2 };
    render(<UpdateModal />);

    expect(screen.getByText(/v0\.4\.6-1 →/)).toBeInTheDocument();
    expect(screen.getByText("v0.4.6-2")).toBeInTheDocument();
  });

  it("ignores revisions left over from a check for another version", () => {
    mocks.packageRevisions = { version: "0.4.6", current: 1, latest: 2 };
    render(<UpdateModal />);

    expect(screen.getByText(/v0\.4\.6 →/)).toBeInTheDocument();
    expect(screen.getByText("v0.4.7")).toBeInTheDocument();
  });

  it("shows a plain downloading label without a progress bar", () => {
    mocks.status = "downloading";
    render(<UpdateModal />);

    expect(screen.getAllByText("updates.linux.downloading").length).toBeGreaterThan(0);
    expect(screen.queryByText("updates.forced.downloading")).toBeNull();
  });

  it("tells the user about the authorization prompt while installing", () => {
    mocks.status = "installing";
    render(<UpdateModal />);

    expect(screen.getByText("updates.linux.authHint")).toBeInTheDocument();
  });

  it("explains an unsupported build and offers retry and manual install", () => {
    mocks.status = "error";
    mocks.error = "helper missing";
    mocks.errorCode = UPDATE_LINUX_ERROR.UPDATE_LINUX_HELPER_MISSING;
    render(<UpdateModal />);

    expect(screen.getByText("updates.linux.error.helperMissing")).toBeInTheDocument();
    expect(screen.queryByText("helper missing")).toBeNull();
    expect(screen.getByRole("button", { name: "updates.forced.retry" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "updates.linux.manualInstall" }));

    expect(mocks.openManualInstall).toHaveBeenCalledOnce();
    expect(mocks.downloadAndInstall).not.toHaveBeenCalled();
  });

  it("shows the package manager output under an install failure", () => {
    mocks.status = "error";
    mocks.error = "dpkg: error processing package";
    mocks.errorCode = UPDATE_LINUX_ERROR.UPDATE_LINUX_INSTALL_FAILED;
    render(<UpdateModal />);

    expect(screen.getByText("updates.linux.error.installFailed")).toBeInTheDocument();
    expect(screen.getByText("dpkg: error processing package")).toBeInTheDocument();
  });

  it("does not offer manual install on other platforms", () => {
    mocks.hostInstaller = false;
    mocks.status = "error";
    mocks.error = "network down";
    render(<UpdateModal />);

    expect(screen.getByText("updates.forced.failed")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "updates.linux.manualInstall" })).toBeNull();
  });
});
