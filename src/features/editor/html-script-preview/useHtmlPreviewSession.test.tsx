/**
 * 内嵌脚本预览会话：开 / 关会话、端口未就绪重试一次、工作区外强制「不联网」、预览条改档位。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ invokeCmd: vi.fn() }));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));

import { CommandError } from "../../../platform/invoke";
import { CMD } from "../../../platform/commands";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_HTML_PREVIEW_NETWORK, SESSION_OPEN_RETRY_DELAY_MS } from "./constants";
import {
  HTML_PREVIEW_SESSION_STATUS,
  parseHtmlPreviewNetwork,
  resetHtmlPreviewSessionsForTest,
  resolveNetwork,
  useHtmlPreviewSession,
} from "./useHtmlPreviewSession";

const PAGE = "D:\\ws\\scene.html";
const ORIGIN = "http://127.0.0.1:40123";

interface OpenArgs {
  path: string;
  network: string;
}

let nextToken = 0;
function respondOpen(inWorkspace = true) {
  mocks.invokeCmd.mockImplementation(async (cmd: string, args: OpenArgs | { token: string }) => {
    if (cmd === CMD.HTML_PREVIEW_SESSION_CLOSE) return null;
    const { network } = args as OpenArgs;
    nextToken += 1;
    const token = `t${nextToken}`;
    return {
      token,
      url: `${ORIGIN}/html-preview/${token}/scene.html`,
      origin: ORIGIN,
      inWorkspace,
      network,
    };
  });
}

function opens(): OpenArgs[] {
  return mocks.invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.HTML_PREVIEW_SESSION_OPEN)
    .map(([, args]) => args as OpenArgs);
}

function closedTokens(): string[] {
  return mocks.invokeCmd.mock.calls
    .filter(([cmd]) => cmd === CMD.HTML_PREVIEW_SESSION_CLOSE)
    .map(([, args]) => (args as { token: string }).token);
}

beforeEach(() => {
  nextToken = 0;
  mocks.invokeCmd.mockReset();
  resetHtmlPreviewSessionsForTest();
  useUiPreferences.setState({ values: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("resolveNetwork", () => {
  it("prefers the per-file override, then forces offline outside the workspace, then the pref", () => {
    expect(resolveNetwork({ override: "full", outside: true, pref: "offline" })).toBe("full");
    expect(resolveNetwork({ override: undefined, outside: true, pref: "full" })).toBe("offline");
    expect(resolveNetwork({ override: undefined, outside: false, pref: "full" })).toBe("full");
    expect(resolveNetwork({ override: undefined, outside: false, pref: undefined })).toBe(
      "resources",
    );
    expect(parseHtmlPreviewNetwork("bogus")).toBe("resources");
  });
});

describe("useHtmlPreviewSession", () => {
  it("stays off when disabled", () => {
    const { result } = renderHook(() => useHtmlPreviewSession(PAGE, false));
    expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.OFF);
    expect(mocks.invokeCmd).not.toHaveBeenCalled();
  });

  it("opens with the default network and closes the token on unmount", async () => {
    respondOpen();
    const { result, unmount } = renderHook(() => useHtmlPreviewSession(PAGE, true));
    await waitFor(() => expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.READY));
    expect(opens()).toEqual([{ path: PAGE, network: "resources" }]);
    expect(result.current.url).toBe(`${ORIGIN}/html-preview/t1/scene.html`);
    expect(result.current.origin).toBe(ORIGIN);
    unmount();
    expect(closedTokens()).toEqual(["t1"]);
  });

  it("never hands a networked session to the frame for a file outside the workspace", async () => {
    respondOpen(false);
    useUiPreferences.setState({ values: { [PREF_KEY_HTML_PREVIEW_NETWORK]: "full" } });
    const { result } = renderHook(() => useHtmlPreviewSession(PAGE, true));
    await waitFor(() => expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.READY));
    expect(opens().map((a) => a.network)).toEqual(["full", "offline"]);
    expect(closedTokens()).toEqual(["t1"]);
    expect(result.current.url).toContain("/t2/");
    expect(result.current.network).toBe("offline");
    expect(result.current.inWorkspace).toBe(false);
  });

  it("lets the user raise the network for an outside file by hand", async () => {
    respondOpen(false);
    const { result } = renderHook(() => useHtmlPreviewSession(PAGE, true));
    await waitFor(() => expect(result.current.network).toBe("offline"));
    await waitFor(() => expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.READY));
    act(() => result.current.setNetwork("resources"));
    await waitFor(() => expect(result.current.url).toContain("/t3/"));
    expect(opens().map((a) => a.network)).toEqual(["resources", "offline", "resources"]);
    expect(closedTokens()).toEqual(["t1", "t2"]);
  });

  it("reload opens a fresh session and keeps the old url until it is ready", async () => {
    respondOpen();
    const { result } = renderHook(() => useHtmlPreviewSession(PAGE, true));
    await waitFor(() => expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.READY));
    act(() => result.current.reload());
    expect(result.current.url).toContain("/t1/");
    await waitFor(() => expect(result.current.url).toContain("/t2/"));
    expect(closedTokens()).toEqual(["t1"]);
  });

  it("retries once when the preview port is not bound yet, then fails", async () => {
    vi.useFakeTimers();
    mocks.invokeCmd.mockRejectedValue(
      new CommandError({ code: "HTML_PREVIEW_UNAVAILABLE", message: "x", retryable: true }),
    );
    const { result } = renderHook(() => useHtmlPreviewSession(PAGE, true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(opens()).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SESSION_OPEN_RETRY_DELAY_MS);
    });
    expect(opens()).toHaveLength(2);
    expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.FAILED);
    expect(result.current.errorCode).toBe("HTML_PREVIEW_UNAVAILABLE");
  });

  it("fails without retry on a denied path", async () => {
    mocks.invokeCmd.mockRejectedValue(
      new CommandError({ code: "HTML_PREVIEW_PATH_DENIED", message: "x", retryable: false }),
    );
    const { result } = renderHook(() => useHtmlPreviewSession(PAGE, true));
    await waitFor(() => expect(result.current.status).toBe(HTML_PREVIEW_SESSION_STATUS.FAILED));
    expect(opens()).toHaveLength(1);
    expect(result.current.url).toBeNull();
  });
});
