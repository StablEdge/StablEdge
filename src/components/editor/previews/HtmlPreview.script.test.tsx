/**
 * 内嵌预览跑脚本（0.4.5）：脚本 iframe 的 sandbox 白名单、开关、保存后重新加载、滚动还原、
 * 资源提示条、评论时切回可点选的静态画面。
 *
 * jsdom 不加载 http 地址：脚本 iframe 只检查属性；桥消息由测试以 iframe 的 contentWindow 为
 * source 手动派发。
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const ORIGIN = "http://127.0.0.1:40123";

const mocks = vi.hoisted(() => ({ token: 0 }));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCommand: vi.fn(async () => undefined),
  invokeCmd: vi.fn(async (cmd: string, args?: { network?: string }) => {
    if (cmd === CMD.FS_STAT) return { size: 10, is_file: true, modified_ms: 1 };
    if (cmd === CMD.FS_READ_TEXT) return "";
    if (cmd === CMD.FS_READ_AS_DATA_URL) return "data:image/png;base64,AA";
    if (cmd === CMD.HTML_PREVIEW_SESSION_OPEN) {
      mocks.token += 1;
      const token = `t${mocks.token}`;
      return {
        token,
        url: `${ORIGIN}/html-preview/${token}/page.html`,
        origin: ORIGIN,
        inWorkspace: true,
        network: args?.network,
      };
    }
    return null;
  }),
}));
vi.mock("../htmlOpen", () => ({ previewHtmlInBrowserTab: vi.fn() }));

import { HtmlPreview } from "./HtmlPreview";
import { resetInlinePreviewRegistryForTest } from "../../../features/editor/disk-sync/inlinePreviewRegistry";
import { useHtmlAnnotationStore } from "../../../features/editor/html-annotations/htmlAnnotationStore";
import { resetHtmlPreviewSessionsForTest } from "../../../features/editor/html-script-preview/useHtmlPreviewSession";
import {
  BRIDGE_CHANNEL,
  PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS,
} from "../../../features/editor/html-script-preview/constants";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";

const PAGE = "D:\\proj\\page.html";
const SCRIPT_PAGE = "<canvas></canvas><script>requestAnimationFrame(() => {})</script>";
/** 重新加载防抖 300ms，等待留足余量。 */
const SETTLE = { timeout: 2000 };

async function scriptFrame(): Promise<HTMLIFrameElement> {
  return (await waitFor(() => screen.getByTestId("html-preview-script"))) as HTMLIFrameElement;
}

function fromPage(iframe: HTMLIFrameElement, data: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { channel: BRIDGE_CHANNEL, ...data },
        origin: ORIGIN,
        source: iframe.contentWindow,
      }),
    );
  });
}

beforeEach(() => {
  mocks.token = 0;
  resetInlinePreviewRegistryForTest();
  resetHtmlPreviewSessionsForTest();
  useHtmlAnnotationStore.setState({ pins: {}, nextId: {} });
  useUiPreferences.setState({ values: {} });
});

describe("HtmlPreview 脚本 frame", () => {
  it("有脚本时脚本 iframe 用独立 sandbox 白名单，静态 iframe 原样保留但不可见", async () => {
    render(<HtmlPreview path={PAGE} content={SCRIPT_PAGE} diskContent={SCRIPT_PAGE} />);
    const iframe = await scriptFrame();
    expect(iframe.getAttribute("sandbox")).toBe("allow-scripts allow-same-origin allow-forms");
    expect(iframe.getAttribute("allow")).toBe("");
    expect(iframe.getAttribute("src")).toBe(`${ORIGIN}/html-preview/t1/page.html`);
    expect(screen.getByTestId("html-preview-bar")).toHaveAttribute("data-state", "running");
    const staticFrame = screen.getByTestId("html-preview");
    expect(staticFrame.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(staticFrame.className).toContain("invisible");
  });

  it("没有脚本时不开会话、不显示预览条", async () => {
    render(<HtmlPreview path={PAGE} content="<p>x</p>" />);
    await waitFor(() => screen.getByTestId("html-preview"));
    expect(screen.queryByTestId("html-preview-bar")).toBeNull();
    expect(screen.queryByTestId("html-preview-script")).toBeNull();
  });

  it("关掉「运行脚本」：卸掉脚本 iframe，回到静态预览，并记进偏好", async () => {
    render(<HtmlPreview path={PAGE} content={SCRIPT_PAGE} diskContent={SCRIPT_PAGE} />);
    await scriptFrame();
    const toggle = within(screen.getByTestId("html-preview-run-toggle")).getByRole("switch");
    fireEvent.click(toggle);
    await waitFor(() => expect(screen.queryByTestId("html-preview-script")).toBeNull());
    expect(screen.getByTestId("html-preview-bar")).toHaveAttribute("data-state", "off");
    expect(useUiPreferences.getState().values[PREF_KEY_HTML_PREVIEW_RUN_SCRIPTS]).toBe("off");
    expect(screen.getByTestId("html-preview").className).not.toContain("invisible");
  });

  it("保存后重新加载同一会话，并在新文档 ready 后还原滚动位置", async () => {
    const { rerender } = render(
      <HtmlPreview path={PAGE} content={SCRIPT_PAGE} diskContent={SCRIPT_PAGE} />,
    );
    const iframe = await scriptFrame();
    fromPage(iframe, { type: "ready", scrollX: 0, scrollY: 0, title: "" });
    fromPage(iframe, { type: "scroll", scrollX: 0, scrollY: 300 });

    const saved = `${SCRIPT_PAGE}<p>v2</p>`;
    rerender(<HtmlPreview path={PAGE} content={saved} diskContent={saved} />);
    await waitFor(() => expect(iframe.getAttribute("src")).toContain("se-reload=1"), SETTLE);
    expect(iframe.getAttribute("src")).toContain("/t1/");

    const win = iframe.contentWindow!;
    const postMessage = vi.fn();
    win.postMessage = postMessage as unknown as Window["postMessage"];
    fromPage(iframe, { type: "ready", scrollX: 0, scrollY: 0, title: "" });
    expect(postMessage).toHaveBeenCalledWith(
      { channel: BRIDGE_CHANNEL, type: "restore-scroll", scrollX: 0, scrollY: 300 },
      ORIGIN,
    );
  });

  it("页面报资源被挡：提示条列出；别的源或别的窗口发来的同名消息不收", async () => {
    render(<HtmlPreview path={PAGE} content={SCRIPT_PAGE} diskContent={SCRIPT_PAGE} />);
    const iframe = await scriptFrame();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { channel: BRIDGE_CHANNEL, type: "csp-blocked", directive: "x", url: "https://a" },
          origin: "http://127.0.0.1:1",
          source: iframe.contentWindow,
        }),
      );
    });
    expect(screen.queryByTestId("html-preview-issues")).toBeNull();

    fromPage(iframe, { type: "csp-blocked", directive: "script-src", url: "https://cdn/x.js" });
    fromPage(iframe, { type: "resource-error", tag: "img", url: `${ORIGIN}/a.png` });
    const notice = screen.getByTestId("html-preview-issues");
    fireEvent.click(within(notice).getByTestId("html-preview-issues-details"));
    expect(notice).toHaveTextContent("https://cdn/x.js");
    expect(notice).toHaveTextContent(`${ORIGIN}/a.png`);
  });

  it("开评论时请页面交回快照，放进静态 iframe 供点选；退出后回到活页面", async () => {
    render(<HtmlPreview path={PAGE} content={SCRIPT_PAGE} diskContent={SCRIPT_PAGE} />);
    const iframe = await scriptFrame();
    const postMessage = vi.fn();
    iframe.contentWindow!.postMessage = postMessage as unknown as Window["postMessage"];

    fireEvent.click(screen.getByTestId("html-annotation-toggle"));
    await waitFor(() => expect(postMessage).toHaveBeenCalled());
    const [request, target] = postMessage.mock.calls[0] as [{ requestId: string }, string];
    expect(request).toMatchObject({ channel: BRIDGE_CHANNEL, type: "snapshot-request" });
    expect(target).toBe(ORIGIN);
    // 快照到之前仍显示活页面。
    expect(iframe.className).not.toContain("invisible");

    // 别的请求号的快照不收。
    fromPage(iframe, { type: "snapshot", requestId: "other", html: "<p>wrong</p>" });
    expect(screen.getByTestId("html-preview").getAttribute("srcdoc")).not.toContain("wrong");

    fromPage(iframe, {
      type: "snapshot",
      requestId: request.requestId,
      html: "<!DOCTYPE html><p>frozen</p>",
      scrollX: 0,
      scrollY: 0,
      blankCanvases: 1,
    });
    const staticFrame = screen.getByTestId("html-preview");
    await waitFor(() => expect(staticFrame.getAttribute("srcdoc")).toContain("frozen"));
    expect(staticFrame.className).not.toContain("invisible");
    expect(iframe.className).toContain("invisible");
    expect(screen.getByTestId("html-preview-bar")).toHaveAttribute("data-state", "frozen");

    fireEvent.click(screen.getByTestId("html-annotation-toggle"));
    await waitFor(() => expect(iframe.className).not.toContain("invisible"));
    expect(staticFrame.getAttribute("srcdoc")).not.toContain("frozen");
    expect(screen.getByTestId("html-preview-bar")).toHaveAttribute("data-state", "running");
  });
});
