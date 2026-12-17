import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UpdateModal } from "./UpdateModal";
import type { ReleaseImagesState } from "./updateStore";

const mocks = vi.hoisted(() => ({
  closeModal: vi.fn(),
  openModal: vi.fn(),
  downloadAndInstall: vi.fn().mockResolvedValue(undefined),
  openDownloadSiteAfterFailure: vi.fn().mockResolvedValue(undefined),
  forceUpdate: false,
  status: "available",
  error: null as string | null,
  releaseImagesState: "fresh" as string,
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
  UpdateHighlightsCarousel: ({ images }: { images: string[] }) => (
    <div data-testid="carousel">{images.join(",")}</div>
  ),
}));
vi.mock("./updateStore", () => ({
  useUpdateStore: (
    selector: (state: {
      status: string;
      modalOpen: boolean;
      presentPending: boolean;
      canDownload: boolean;
      forceUpdate: boolean;
      currentVersion: string;
      latestVersion: string;
      releaseNotes: string;
      releaseImages: string[];
      releaseImagesState: string;
      progress: null;
      error: string | null;
      downloadAndInstall: () => Promise<void>;
      openDownloadSiteAfterFailure: () => Promise<void>;
      closeModal: () => void;
      openModal: () => void;
    }) => unknown,
  ) =>
    selector({
      status: mocks.status,
      modalOpen: true,
      presentPending: false,
      canDownload: true,
      forceUpdate: mocks.forceUpdate,
      currentVersion: "1.0.0",
      latestVersion: "1.1.0",
      releaseNotes: "New features",
      releaseImages: ["https://oss/signed.jpg"],
      releaseImagesState: mocks.releaseImagesState,
      progress: null,
      error: mocks.error,
      downloadAndInstall: mocks.downloadAndInstall,
      openDownloadSiteAfterFailure: mocks.openDownloadSiteAfterFailure,
      closeModal: mocks.closeModal,
      openModal: mocks.openModal,
    }),
}));

describe("UpdateModal", () => {
  beforeEach(() => {
    mocks.forceUpdate = false;
    mocks.status = "available";
    mocks.error = null;
    mocks.releaseImagesState = "fresh";
    mocks.closeModal.mockClear();
  });

  it("uses the standard workspace modal dimensions", () => {
    render(<UpdateModal />);

    const dialog = screen.getByRole("dialog", { name: "updates.reminderTitle" });
    expect(dialog.firstElementChild).toHaveClass("w-[960px]", "h-[560px]");
    fireEvent.click(screen.getByRole("button", { name: "updates.modal.close" }));
    expect(mocks.closeModal).toHaveBeenCalledOnce();
  });

  it("cannot be passively dismissed for a forced update", () => {
    mocks.forceUpdate = true;
    render(<UpdateModal />);

    expect(screen.queryByRole("button", { name: "updates.modal.close" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(mocks.closeModal).not.toHaveBeenCalled();
  });

  it("offers the download site after an in-app update failure", () => {
    mocks.status = "error";
    mocks.error = "download failed";
    render(<UpdateModal />);

    fireEvent.click(screen.getByTestId("update-failed-download-site"));
    expect(mocks.openDownloadSiteAfterFailure).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "updates.forced.retry" })).toBeEnabled();
  });

  it("passes release images to the carousel only after the on-open refresh", () => {
    render(<UpdateModal />);
    expect(screen.getByTestId("carousel")).toHaveTextContent("https://oss/signed.jpg");
  });

  it.each<ReleaseImagesState>(["stale", "refreshing", "failed"])(
    "keeps the placeholder and install action while images are %s",
    (state) => {
      mocks.releaseImagesState = state;
      render(<UpdateModal />);

      expect(screen.getByTestId("carousel")).toBeEmptyDOMElement();
      expect(screen.getByRole("button", { name: "updates.forced.action" })).toBeEnabled();
    },
  );
});
