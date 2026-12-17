import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PLUGIN_WORKSPACE_METHOD } from "../../generated/pluginWorkspaceProtocol";
import { REDUCED_MOTION_QUERY } from "../../shared/ui/motion/constants";
import { hasPluginSurfaceMethodHandler } from "../plugin-workspace/surface";
import {
  PLUGIN_WINDOW_CHROME,
  PLUGIN_WINDOW_CLOSE_HOVER_DELAY_MS,
  PLUGIN_WINDOW_FADE_MS,
  PLUGIN_WINDOW_READY_TIMEOUT_MS,
} from "./constants";
import { isTransparencyDegraded } from "./pluginWindowCapabilities";
import { PluginWindowShell } from "./PluginWindowShell";
import {
  bootstrapFixture,
  FIXTURE_INSTANCE_ID,
  type BootstrapFixtureOptions,
} from "./testFixtures";
import { resetPluginWindowFade } from "./windowFade";

const mocks = vi.hoisted(() => ({
  bootstrap: vi.fn(),
  closeCurrent: vi.fn(async () => undefined),
  reveal: vi.fn(async () => undefined),
  listen: vi.fn(async () => () => undefined),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../stores/themeStore", () => ({
  selectIsDark: () => false,
  useThemeStore: (selector: (state: unknown) => unknown) => selector({}),
}));
vi.mock("../../components/chrome/CustomTitlebar", () => ({
  CustomTitlebar: ({
    children,
    onCloseRequest,
  }: {
    children: React.ReactNode;
    onCloseRequest: () => void;
  }) => (
    <div data-testid="app-titlebar">
      {children}
      <button type="button" data-testid="titlebar-close" onClick={onCloseRequest} />
    </div>
  ),
}));
vi.mock("../../platform/pluginWindows", () => ({
  bootstrapPluginWindow: mocks.bootstrap,
  closeCurrentWindow: mocks.closeCurrent,
  revealCurrentPluginWindow: mocks.reveal,
  listenPluginWindowChanged: mocks.listen,
  closePluginWindow: vi.fn(async () => undefined),
  focusPluginWindow: vi.fn(),
  openPluginWindow: vi.fn(),
  setPluginWindowTitle: vi.fn(),
  setPluginWindowLayout: vi.fn(),
  setPluginWindowPosition: vi.fn(),
  listPluginWindowDisplays: vi.fn(),
  startCurrentWindowDragging: vi.fn(),
}));
vi.mock("../../platform/pluginWorkspace", () => ({
  fetchPluginI18nMessages: vi.fn(async () => ({})),
}));

/** 「实色底」：除 bg-transparent 之外的任何 bg-* 背景类（hover:/focus: 等状态变体不算）。 */
function hasSolidBackgroundClass(element: Element | null): boolean {
  const classes = element?.getAttribute("class")?.split(/\s+/) ?? [];
  return classes.some((name) => /^bg-/.test(name) && name !== "bg-transparent");
}

async function renderShell(options: BootstrapFixtureOptions = {}) {
  mocks.bootstrap.mockResolvedValueOnce(bootstrapFixture(options));
  const view = render(<PluginWindowShell />);
  // window.* 处理器在壳页的 useEffect 里注册，可能晚于 DOM 出现；等到它，这次提交的 effect 就都跑完了。
  await waitFor(() =>
    expect(hasPluginSurfaceMethodHandler(PLUGIN_WORKSPACE_METHOD.WINDOW_SET_TITLE)).toBe(true),
  );
  return view;
}

/** 插件 iframe 发给宿主的一条 bridge 请求，默认是 `bridge.ready`。 */
function bridgeMessage(
  frame: HTMLIFrameElement | null,
  requestId: string,
  method: string = PLUGIN_WORKSPACE_METHOD.BRIDGE_READY,
  params: Record<string, unknown> = {},
): MessageEvent {
  return new MessageEvent("message", {
    source: frame?.contentWindow ?? null,
    data: {
      protocol_version: "1.0",
      instance_id: FIXTURE_INSTANCE_ID,
      nonce: "nonce-window",
      request_id: requestId,
      method,
      params,
    },
  });
}

function fadeRoot(container: HTMLElement): HTMLElement {
  const root = container.querySelector("[data-plugin-window-fade]");
  if (!(root instanceof HTMLElement)) throw new Error("fade root missing");
  return root;
}

function stubReducedMotion(reduce: boolean) {
  return vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: reduce && query === REDUCED_MOTION_QUERY,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

beforeEach(() => {
  mocks.bootstrap.mockReset();
  mocks.closeCurrent.mockClear();
  mocks.reveal.mockClear();
  resetPluginWindowFade();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PluginWindowShell", () => {
  it("mounts the window surface with the bootstrap session under the app chrome", async () => {
    const view = await renderShell();
    expect(screen.getByTestId("app-titlebar").textContent).toContain("Demo · Float");
    const frame = view.container.querySelector("iframe");
    expect(frame?.getAttribute("data-plugin-surface-instance")).toBe(FIXTURE_INSTANCE_ID);
    expect(view.container.querySelector('[data-plugin-surface="window"]')).not.toBeNull();
    expect(hasPluginSurfaceMethodHandler(PLUGIN_WORKSPACE_METHOD.WINDOW_SET_TITLE)).toBe(true);
    fireEvent.click(screen.getByTestId("titlebar-close"));
    await waitFor(() => expect(mocks.closeCurrent).toHaveBeenCalledTimes(1));
  });

  it("system chrome renders no titlebar and no hotspot", async () => {
    const view = await renderShell({ capabilities: { chrome: PLUGIN_WINDOW_CHROME.SYSTEM } });
    expect(screen.queryByTestId("app-titlebar")).toBeNull();
    expect(view.container.querySelector("[data-plugin-window-close-hotspot]")).toBeNull();
  });

  it("frameless chrome keeps a close hotspot that only closes after the hover delay", async () => {
    const view = await renderShell({
      capabilities: { chrome: PLUGIN_WINDOW_CHROME.FRAMELESS, transparent: true },
    });
    const root = view.container.querySelector("[data-plugin-window-chrome]");
    expect(root?.getAttribute("data-plugin-window-transparent")).toBe("true");
    const hotspot = view.container.querySelector("[data-plugin-window-close-hotspot]");
    if (!(hotspot instanceof HTMLElement)) throw new Error("hotspot missing");
    vi.useFakeTimers();
    fireEvent.click(hotspot);
    expect(mocks.closeCurrent).not.toHaveBeenCalled();
    fireEvent.mouseEnter(hotspot);
    act(() => {
      vi.advanceTimersByTime(PLUGIN_WINDOW_CLOSE_HOVER_DELAY_MS);
    });
    expect(hotspot.getAttribute("data-visible")).toBe("true");
    fireEvent.click(hotspot);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLUGIN_WINDOW_FADE_MS);
    });
    expect(mocks.closeCurrent).toHaveBeenCalledTimes(1);
  });

  it("shows the position notice once and keeps the badge", async () => {
    const view = await renderShell({ positionNotice: true, capabilities: { position: true } });
    expect(view.container.querySelector('[data-plugin-window-notice="position"]')).not.toBeNull();
    expect(view.container.querySelector("[data-plugin-window-position-badge]")).not.toBeNull();
    fireEvent.click(screen.getAllByLabelText("pluginWindow.dismissNotice")[0]);
    expect(view.container.querySelector('[data-plugin-window-notice="position"]')).toBeNull();
    expect(view.container.querySelector("[data-plugin-window-position-badge]")).not.toBeNull();
  });

  it("warns when declared transparency was degraded", async () => {
    const options = {
      declaredTransparent: true,
      capabilities: { chrome: PLUGIN_WINDOW_CHROME.FRAMELESS, transparent: false },
    };
    expect(isTransparencyDegraded(bootstrapFixture(options))).toBe(true);
    expect(
      isTransparencyDegraded(bootstrapFixture({ ...options, declaredTransparent: false })),
    ).toBe(false);
    const view = await renderShell(options);
    expect(
      view.container.querySelector('[data-plugin-window-notice="transparency"]'),
    ).not.toBeNull();
    const root = view.container.querySelector("[data-plugin-window-chrome]");
    expect(root?.getAttribute("data-plugin-window-transparent")).toBe("false");
  });

  it("shows a crash placeholder with a close button after ui.report_crash", async () => {
    const view = await renderShell();
    const frame = view.container.querySelector("iframe");
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const crash = { message: "boom" };
    act(() => {
      window.dispatchEvent(
        bridgeMessage(frame, "request-crash-1", PLUGIN_WORKSPACE_METHOD.UI_REPORT_CRASH, crash),
      );
    });
    await waitFor(() =>
      expect(view.container.querySelector("[data-plugin-surface-crashed]")).not.toBeNull(),
    );
    const close = view.container.querySelector("[data-plugin-window-close-button]");
    if (!(close instanceof HTMLElement)) throw new Error("close button missing");
    fireEvent.click(close);
    await waitFor(() => expect(mocks.closeCurrent).toHaveBeenCalledTimes(1));
    consoleError.mockRestore();
  });

  it("shows a failure with a close button when bootstrap is rejected", async () => {
    mocks.bootstrap.mockRejectedValueOnce(new Error("disabled"));
    const view = render(<PluginWindowShell />);
    await waitFor(() =>
      expect(view.container.querySelector("[data-plugin-window-failed]")).not.toBeNull(),
    );
    expect(screen.getByText("pluginWindow.openFailed")).toBeTruthy();
  });

  it("transparent frameless window paints no host background at any layer", async () => {
    const view = await renderShell({
      capabilities: { chrome: PLUGIN_WINDOW_CHROME.FRAMELESS, transparent: true },
    });
    for (const element of [document.documentElement, document.body]) {
      expect(element.style.background).toBe("transparent");
      expect(element.style.colorScheme).toBe("normal");
    }
    expect(document.documentElement.getAttribute("data-plugin-window-transparent")).toBe("true");
    const root = view.container.querySelector("[data-plugin-window-chrome]");
    expect(root?.className).toContain("bg-transparent");
    expect(hasSolidBackgroundClass(root)).toBe(false);
    const surface = view.container.querySelector('[data-plugin-surface="window"]');
    expect(hasSolidBackgroundClass(surface)).toBe(false);
    const frame = view.container.querySelector("iframe");
    if (!(frame instanceof HTMLIFrameElement)) throw new Error("iframe missing");
    expect(hasSolidBackgroundClass(frame)).toBe(false);
    expect(frame.style.background).toBe("transparent");
    // 插件 ready 前插件文档根是默认 color-scheme，iframe 必须一致，否则 Chromium 画不透明底。
    expect(frame.style.colorScheme).toBe("normal");
    act(() => {
      window.dispatchEvent(bridgeMessage(frame, "request-ready-1"));
    });
    await waitFor(() => expect(frame.style.colorScheme).toBe("light"));
    view.unmount();
    expect(document.documentElement.hasAttribute("data-plugin-window-transparent")).toBe(false);
    expect(document.body.style.background).toBe("");
  });

  it("loading paints nothing and failure is only a centered card", async () => {
    let reject: (error: Error) => void = () => undefined;
    mocks.bootstrap.mockReturnValueOnce(
      new Promise((_, fail: (error: Error) => void) => {
        reject = fail;
      }),
    );
    const view = render(<PluginWindowShell />);
    const shell = view.container.querySelector('[data-plugin-window-shell="loading"]');
    expect(shell).not.toBeNull();
    expect(shell?.childElementCount).toBe(0);
    expect(hasSolidBackgroundClass(shell)).toBe(false);
    act(() => reject(new Error("denied")));
    await waitFor(() =>
      expect(view.container.querySelector('[data-plugin-window-shell="failed"]')).not.toBeNull(),
    );
    const failed = view.container.querySelector('[data-plugin-window-shell="failed"]');
    expect(hasSolidBackgroundClass(failed)).toBe(false);
    const card = view.container.querySelector("[data-plugin-window-failed]");
    expect(card?.className).toContain("rounded-lg");
    expect(card?.className).toContain("bg-surface-elevated");
  });

  it("degraded frameless window uses a theme token surface, never black", async () => {
    const view = await renderShell({
      declaredTransparent: true,
      capabilities: { chrome: PLUGIN_WINDOW_CHROME.FRAMELESS, transparent: false },
    });
    const root = view.container.querySelector("[data-plugin-window-chrome]");
    expect(root?.className).toContain("bg-surface-elevated");
    expect(root?.className).not.toMatch(/bg-(black|transparent)\b/);
    expect(document.documentElement.hasAttribute("data-plugin-window-transparent")).toBe(false);
  });

  it("stays hidden until the plugin is ready, then reveals and fades in", async () => {
    const view = await renderShell({
      capabilities: { chrome: PLUGIN_WINDOW_CHROME.FRAMELESS, transparent: true },
    });
    const root = fadeRoot(view.container);
    expect(mocks.reveal).not.toHaveBeenCalled();
    expect(root.style.opacity).toBe("0");
    expect(root.style.transition).toBe(`opacity ${PLUGIN_WINDOW_FADE_MS}ms ease-out`);
    const frame = view.container.querySelector("iframe");
    if (!(frame instanceof HTMLIFrameElement)) throw new Error("iframe missing");
    act(() => {
      window.dispatchEvent(bridgeMessage(frame, "request-ready-reveal"));
    });
    await waitFor(() => expect(mocks.reveal).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(root.style.opacity).toBe("1"));
    expect(root.getAttribute("data-plugin-window-fade")).toBe("shown");
  });

  it("reveals after the ready timeout when the plugin never calls ready()", async () => {
    vi.useFakeTimers();
    mocks.bootstrap.mockResolvedValueOnce(bootstrapFixture());
    render(<PluginWindowShell />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLUGIN_WINDOW_READY_TIMEOUT_MS - 1);
    });
    expect(mocks.reveal).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.reveal).toHaveBeenCalledTimes(1);
  });

  it("reveals immediately when bootstrap fails so the failure card is visible", async () => {
    mocks.bootstrap.mockRejectedValueOnce(new Error("disabled"));
    render(<PluginWindowShell />);
    await waitFor(() => expect(mocks.reveal).toHaveBeenCalledTimes(1));
  });

  it("fades out before closing", async () => {
    const view = await renderShell();
    vi.useFakeTimers();
    fireEvent.click(screen.getByTestId("titlebar-close"));
    expect(fadeRoot(view.container).getAttribute("data-plugin-window-fade")).toBe("closing");
    expect(fadeRoot(view.container).style.opacity).toBe("0");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLUGIN_WINDOW_FADE_MS - 1);
    });
    expect(mocks.closeCurrent).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.closeCurrent).toHaveBeenCalledTimes(1);
  });

  it("skips the transition and the close delay under prefers-reduced-motion", async () => {
    const media = stubReducedMotion(true);
    const view = await renderShell();
    expect(fadeRoot(view.container).style.transition).toBe("none");
    fireEvent.click(screen.getByTestId("titlebar-close"));
    await waitFor(() => expect(mocks.closeCurrent).toHaveBeenCalledTimes(1));
    media.mockRestore();
  });

  it("refuses to mount when the plugin no longer grants the workspace", async () => {
    const view = await renderShell({ workspaceGranted: false });
    expect(view.container.querySelector("iframe")).toBeNull();
    expect(screen.getByText("pluginWindow.unavailable")).toBeTruthy();
  });
});
