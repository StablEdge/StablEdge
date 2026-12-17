import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useIntroStore } from "../usage-intro/introStore";
import { UpdateModal } from "./UpdateModal";

/** 0066：新手导览期间更新提示延后，导览（含布局询问卡）结束后自动出现。 */

const mocks = vi.hoisted(() => ({ activeWork: false }));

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
vi.mock("./updateStore", async () => {
  const { create } = await import("zustand");
  interface FakeUpdateState {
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
    error: null;
    downloadAndInstall: () => Promise<void>;
    openModal: () => void;
    closeModal: () => void;
  }
  const useUpdateStore = create<FakeUpdateState>((set) => ({
    status: "available",
    modalOpen: false,
    presentPending: false,
    canDownload: true,
    forceUpdate: false,
    currentVersion: "1.0.0",
    latestVersion: "1.1.0",
    releaseNotes: "New features",
    releaseImages: [],
    releaseImagesState: "fresh",
    progress: null,
    error: null,
    downloadAndInstall: async () => {},
    openModal: () => set({ modalOpen: true, presentPending: false }),
    closeModal: () => set({ modalOpen: false, presentPending: false }),
  }));
  return { useUpdateStore };
});

import { useUpdateStore } from "./updateStore";

const updateDialog = () => screen.queryByRole("dialog", { name: "updates.reminderTitle" });
const forcedDialog = () => screen.queryByRole("dialog", { name: "updates.forced.title" });

function setIntro(active: boolean, layoutPromptPending = false) {
  act(() => {
    useIntroStore.setState({ active, layoutPromptPending, stage: "tour", stepIndex: 1 });
  });
}

function setUpdate(partial: Record<string, unknown>) {
  act(() => {
    useUpdateStore.setState(partial);
  });
}

describe("UpdateModal 与新手导览的出现顺序（0066）", () => {
  beforeEach(() => {
    mocks.activeWork = false;
    useIntroStore.setState({ active: false, layoutPromptPending: false });
    useUpdateStore.setState({ modalOpen: false, presentPending: false, forceUpdate: false });
  });

  it("导览进行中挂起的更新提示不开窗，导览结束后自动弹出", () => {
    setIntro(true);
    render(<UpdateModal />);
    setUpdate({ presentPending: true });

    expect(updateDialog()).not.toBeInTheDocument();
    expect(useUpdateStore.getState().presentPending).toBe(true);
    expect(useUpdateStore.getState().modalOpen).toBe(false);

    setIntro(false);

    expect(updateDialog()).toBeInTheDocument();
    expect(useUpdateStore.getState().modalOpen).toBe(true);
  });

  it("已打开的更新弹窗在导览期间暂不渲染，状态保留，导览结束后原样出现", () => {
    setUpdate({ modalOpen: true });
    render(<UpdateModal />);
    expect(updateDialog()).toBeInTheDocument();

    setIntro(true);
    expect(updateDialog()).not.toBeInTheDocument();
    expect(useUpdateStore.getState().modalOpen).toBe(true);

    setIntro(false);
    expect(updateDialog()).toBeInTheDocument();
  });

  it("导览结束后的布局询问卡还在时继续延后，询问卡关掉后才弹出", () => {
    setIntro(false, true);
    setUpdate({ presentPending: true });
    render(<UpdateModal />);
    expect(updateDialog()).not.toBeInTheDocument();

    act(() => {
      useIntroStore.getState().dismissLayoutPrompt();
    });
    expect(updateDialog()).toBeInTheDocument();
  });

  it("强制更新同样只延后到导览结束，不会丢失", () => {
    setIntro(true);
    setUpdate({ forceUpdate: true, presentPending: true });
    render(<UpdateModal />);
    expect(forcedDialog()).not.toBeInTheDocument();

    setIntro(false);
    expect(forcedDialog()).toBeInTheDocument();
  });

  it("没有导览时行为不变：有前台任务仍等任务结束，无任务直接弹出", () => {
    mocks.activeWork = true;
    setUpdate({ presentPending: true });
    const { rerender } = render(<UpdateModal />);
    expect(updateDialog()).not.toBeInTheDocument();

    mocks.activeWork = false;
    rerender(<UpdateModal />);
    expect(updateDialog()).toBeInTheDocument();
  });
});
