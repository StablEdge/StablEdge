import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { percent?: number }) =>
      options?.percent === undefined ? key : `${key}:${options.percent}`,
  }),
}));
vi.mock("./ArtifactListPanel", () => ({ ArtifactListPanel: () => <div /> }));

import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { ArtifactDrawer } from "./ArtifactDrawer";
import { ArtifactPanelOwnerProvider } from "./artifactPanelOwner";
import { PREF_KEY_ARTIFACT_DRAWER_WIDTH } from "./artifactDrawerWidthPrefs";
import { ARTIFACT_DRAWER_RESERVE_VAR } from "./drawerConstants";
import {
  ARTIFACT_DRAWER_DEFAULT_WIDTH_PX,
  ARTIFACT_DRAWER_GAP_PX,
  ARTIFACT_DRAWER_KEY_STEP_PX,
  ARTIFACT_DRAWER_MIN_WIDTH_PX,
} from "./drawerSizing";

const CONTAINER = 1600;

function drawerWidth(scope: Pick<typeof screen, "getByRole"> = screen): string {
  return scope.getByRole("complementary").style.width;
}

describe("产物窗口拖动调宽", () => {
  let widthSpy: ReturnType<typeof vi.spyOn>;
  const setPref = vi.fn();

  beforeEach(() => {
    widthSpy = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(CONTAINER);
    setPref.mockReset();
    // 偏好写入只改内存（不走宿主命令），并记下写了几次。
    setPref.mockImplementation((key: string, value: string) => {
      useUiPreferences.setState((s) => ({ values: { ...s.values, [key]: value } }));
    });
    useUiPreferences.setState({ values: {}, set: setPref });
    useArtifactOutputStore.setState({
      panelOpen: true,
      panelOwner: null,
      pinned: true,
      reminders: { peek: true, badge: true },
      unseenIds: [],
      items: [],
      panelHolds: 0,
      panelDocked: false,
      panelSection: "artifacts",
    });
  });

  afterEach(() => widthSpy.mockRestore());

  it("常驻时有分隔条，默认宽度并给正文让位", () => {
    const { container } = render(
      <div>
        <ArtifactDrawer threadId="t" />
      </div>,
    );
    const splitter = screen.getByRole("separator");
    expect(splitter).toHaveAttribute("aria-orientation", "vertical");
    expect(splitter).toHaveAttribute("aria-valuenow", String(ARTIFACT_DRAWER_DEFAULT_WIDTH_PX));
    expect(splitter).toHaveAttribute("aria-valuemin", String(ARTIFACT_DRAWER_MIN_WIDTH_PX));
    expect(splitter).toHaveAttribute("aria-valuemax", "720");
    expect(drawerWidth()).toBe(`${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX}px`);
    const host = container.firstElementChild as HTMLElement;
    expect(host.style.getPropertyValue(ARTIFACT_DRAWER_RESERVE_VAR)).toBe(
      `${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX + ARTIFACT_DRAWER_GAP_PX}px`,
    );
  });

  it("未固定（浮层）时没有分隔条，宽度沿用保存值", () => {
    useArtifactOutputStore.setState({ pinned: false });
    useUiPreferences.setState({ values: { [PREF_KEY_ARTIFACT_DRAWER_WIDTH]: "480" } });
    render(<ArtifactDrawer threadId="t" />);
    expect(screen.queryByRole("separator")).toBeNull();
    expect(screen.getByRole("dialog").style.width).toBe("480px");
  });

  it("拖动中只改本地宽度、显示百分比角标，不写偏好；松手写一次", () => {
    const { container } = render(
      <div>
        <ArtifactDrawer threadId="t" />
      </div>,
    );
    const splitter = screen.getByRole("separator");
    fireEvent.pointerDown(splitter, { clientX: 1000, button: 0, pointerId: 1 });
    fireEvent.pointerMove(splitter, { clientX: 880, pointerId: 1 });
    expect(drawerWidth()).toBe("480px");
    const host = container.firstElementChild as HTMLElement;
    expect(host.style.getPropertyValue(ARTIFACT_DRAWER_RESERVE_VAR)).toBe(
      `${480 + ARTIFACT_DRAWER_GAP_PX}px`,
    );
    expect(screen.getByTestId("artifact-drawer-width-badge")).toHaveTextContent(
      "layoutEditor.percent:30",
    );
    expect(setPref).not.toHaveBeenCalled();

    fireEvent.pointerUp(splitter, { clientX: 880, pointerId: 1 });
    expect(setPref).toHaveBeenCalledTimes(1);
    expect(setPref).toHaveBeenCalledWith(PREF_KEY_ARTIFACT_DRAWER_WIDTH, "480");
    expect(screen.queryByTestId("artifact-drawer-width-badge")).toBeNull();
    expect(drawerWidth()).toBe("480px");
  });

  it("拖到对话区下限就拖不动", () => {
    widthSpy.mockReturnValue(1000);
    render(<ArtifactDrawer threadId="t" />);
    const splitter = screen.getByRole("separator");
    fireEvent.pointerDown(splitter, { clientX: 1000, button: 0, pointerId: 1 });
    fireEvent.pointerMove(splitter, { clientX: 0, pointerId: 1 });
    // 1000 − 24 − 540 = 436
    expect(drawerWidth()).toBe("436px");
  });

  it("双击分隔条恢复默认宽度", () => {
    useUiPreferences.setState({ values: { [PREF_KEY_ARTIFACT_DRAWER_WIDTH]: "500" } });
    render(<ArtifactDrawer threadId="t" />);
    expect(drawerWidth()).toBe("500px");
    fireEvent.doubleClick(screen.getByRole("separator"));
    expect(setPref).toHaveBeenCalledWith(
      PREF_KEY_ARTIFACT_DRAWER_WIDTH,
      String(ARTIFACT_DRAWER_DEFAULT_WIDTH_PX),
    );
    expect(drawerWidth()).toBe(`${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX}px`);
  });

  it("键盘：← 变宽 16、→ 变窄 16、Home/End 到最小/最大", () => {
    render(<ArtifactDrawer threadId="t" />);
    const splitter = screen.getByRole("separator");
    expect(splitter).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(splitter, { key: "ArrowLeft" });
    expect(drawerWidth()).toBe(
      `${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX + ARTIFACT_DRAWER_KEY_STEP_PX}px`,
    );
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(drawerWidth()).toBe(
      `${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX - ARTIFACT_DRAWER_KEY_STEP_PX}px`,
    );
    fireEvent.keyDown(splitter, { key: "Home" });
    expect(drawerWidth()).toBe(`${ARTIFACT_DRAWER_MIN_WIDTH_PX}px`);
    fireEvent.keyDown(splitter, { key: "End" });
    expect(drawerWidth()).toBe("720px");
  });

  it("RTL 下窗口仍在右侧，方向键不对调", () => {
    document.documentElement.dir = "rtl";
    try {
      render(<ArtifactDrawer threadId="t" />);
      const splitter = screen.getByRole("separator");
      fireEvent.keyDown(splitter, { key: "ArrowLeft" });
      expect(drawerWidth()).toBe(
        `${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX + ARTIFACT_DRAWER_KEY_STEP_PX}px`,
      );
      expect(screen.getByRole("complementary").style.right).not.toBe("");
    } finally {
      document.documentElement.dir = "";
    }
  });

  it("多栏：拖动只影响当前栏，松手后其它栏随偏好同步", () => {
    render(
      <>
        <div data-testid="pane-a">
          <ArtifactPanelOwnerProvider value="a">
            <ArtifactDrawer threadId="t" />
          </ArtifactPanelOwnerProvider>
        </div>
        <div data-testid="pane-b">
          <ArtifactPanelOwnerProvider value="b">
            <ArtifactDrawer threadId="t" />
          </ArtifactPanelOwnerProvider>
        </div>
      </>,
    );
    const paneA = within(screen.getByTestId("pane-a"));
    const paneB = within(screen.getByTestId("pane-b"));
    const splitter = paneA.getByRole("separator");
    fireEvent.pointerDown(splitter, { clientX: 1000, button: 0, pointerId: 1 });
    fireEvent.pointerMove(splitter, { clientX: 900, pointerId: 1 });
    expect(drawerWidth(paneA)).toBe("460px");
    expect(drawerWidth(paneB)).toBe(`${ARTIFACT_DRAWER_DEFAULT_WIDTH_PX}px`);

    act(() => {
      fireEvent.pointerUp(splitter, { clientX: 900, pointerId: 1 });
    });
    expect(drawerWidth(paneB)).toBe("460px");
  });
});
