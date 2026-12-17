/**
 * editorStore 会话恢复中的浏览器标签用例：扩展快照恢复为 cold、旧站点策略回落、
 * 重复快照与重复恢复去重。
 *
 * 从 `editorStore.test.ts` 的 restoreSession 用例组拆出以控制单文件行数；两者共用 invokeCmd 桩写法。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { BROWSER_SITE_POLICY, PREF_KEY_EDITOR_SESSION } from "../components/editor/constants";
import { useEditorStore } from "./editorStore";
import { useWorkspaceStore } from "./workspaceStore";
import { __resetSessionStateForTests } from "./editorPersistence";
import type { BrowserEditorTab } from "./editorTabs";

const invokeCmdMock = vi.hoisted(() => vi.fn());

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  // editorStore 仅用 CommandError.is 做错误归类；测试默认走非 CommandError 分支。
  CommandError: { is: () => false },
}));

/** 取第一个浏览器标签。 */
function firstBrowser(): BrowserEditorTab {
  const t = useEditorStore.getState().tabs.find((x) => x.kind === "browser");
  if (!t || t.kind !== "browser") throw new Error("no browser tab");
  return t;
}

beforeEach(() => {
  vi.clearAllMocks();
  __resetSessionStateForTests();
  useEditorStore.setState({
    tabs: [],
    documentContentByPath: {},
    activeKey: null,
    errorsByPath: {},
    warningsByPath: {},
    revealRequest: null,
  });
  useWorkspaceStore.setState({ state: null });
});

describe("editorStore restoreSession", () => {
  it("restores a browser tab (as cold) from the extended session schema", async () => {
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string }) => {
      if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
        return Promise.resolve(
          JSON.stringify({
            open: [
              {
                kind: "browser",
                url: "https://example.com/",
                title: "Example",
                policy: "external",
                keepAlive: true,
              },
            ],
            active: null,
          }),
        );
      }
      return Promise.resolve(undefined);
    });
    await useEditorStore.getState().restoreSession();
    const b = firstBrowser();
    expect(b.url).toBe("https://example.com/");
    expect(b.title).toBe("Example");
    expect(b.keepAlive).toBe(true);
    expect(b.state).toBe("cold");
  });

  it.each(["ephemeral", "persistent", "bogus"])(
    "restores a legacy %s policy snapshot as external",
    async (legacyPolicy) => {
      invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string }) => {
        if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
          return Promise.resolve(
            JSON.stringify({
              open: [{ kind: "browser", url: "https://example.com/", policy: legacyPolicy }],
              active: null,
            }),
          );
        }
        return Promise.resolve(undefined);
      });
      await useEditorStore.getState().restoreSession();
      expect(firstBrowser().policy).toBe(BROWSER_SITE_POLICY.EXTERNAL);
    },
  );

  it("dedupes browser tabs across double-restore and corrupted (duplicated) snapshots", async () => {
    const dup = {
      kind: "browser",
      url: "https://example.com/",
      title: "Example",
      policy: "external",
      keepAlive: false,
    };
    invokeCmdMock.mockImplementation((cmd: string, args?: { key?: string }) => {
      if (cmd === CMD.UI_PREF_GET && args?.key === PREF_KEY_EDITOR_SESSION) {
        return Promise.resolve(JSON.stringify({ open: [dup, dup, dup], active: null }));
      }
      return Promise.resolve(undefined);
    });
    // 损坏快照里已有 3 份重复 + 重复触发恢复（StrictMode）都应收敛为单份。
    await useEditorStore.getState().restoreSession();
    await useEditorStore.getState().restoreSession();
    expect(useEditorStore.getState().tabs.filter((t) => t.kind === "browser")).toHaveLength(1);
  });
});
