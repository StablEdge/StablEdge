/**
 * 删对话是否连带删子代理对话（Q-286-6）：`deleteThread` 默认不连带，只有用户主动删的入口传
 * `USER_THREAD_DELETE`；以后新加的自动删除不传就是安全的。静态部分锁住「谁能传 true」。
 *
 * @vitest-environment jsdom
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn();
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: (...args: unknown[]) => invokeCmd(...args),
  invokeCommand: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../platform/dialog", () => ({ pickDirectoryPath: vi.fn() }));
vi.mock("../browserOverlaySuspend", () => ({
  suspendBrowserViewsForOverlay: vi.fn(),
  resumeBrowserViewsForOverlay: vi.fn(),
}));

import { useChatStore } from "../chatStore";
import { USER_THREAD_DELETE } from "./threadConstants";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SOURCE_RE = /\.tsx?$/;
const TEST_RE = /\.test\.tsx?$/;

/** 用户主动删对话的入口：侧栏单删、侧栏多选删、岛对话删、手机随行删。 */
const USER_DELETE_ENTRIES = [
  "components/Layout/workspaceSidebar/useSidebarDeleteFlow.ts",
  "features/chat/sidebarSelection/SidebarSelectionHost.tsx",
  "features/island/islandThreadActions.ts",
  "features/mobile-companion/bridgeManage.ts",
];

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === "generated" ? [] : sources(full);
    return SOURCE_RE.test(name) && !TEST_RE.test(name) ? [full] : [];
  });
}

/** 整个 src 只读一遍（几千个文件，机器忙时要十几秒），在 beforeAll 里读，两条断言共用。 */
let corpus: { file: string; text: string }[] = [];
const CORPUS_TIMEOUT_MS = 120_000;

function filesMatching(pattern: RegExp): string[] {
  return corpus
    .filter(({ text }) => pattern.test(text))
    .map(({ file }) => file)
    .sort();
}

const thread = (id: string) => ({ id, title: id, createdAt: 0, updatedAt: 0 });

describe("deleteThread 的连带开关", () => {
  beforeEach(() => {
    invokeCmd.mockReset().mockResolvedValue(undefined);
    useChatStore.setState({ threads: [thread("t1"), thread("t2")] });
  });

  it("默认不连带删子代理对话", async () => {
    await useChatStore.getState().deleteThread("t1");
    expect(invokeCmd).toHaveBeenCalledWith(
      "thread_delete",
      expect.objectContaining({ id: "t1", cascadeSubagents: false }),
    );
  });

  it("用户主动删的入口传 USER_THREAD_DELETE 才连带", async () => {
    await useChatStore.getState().deleteThread("t2", USER_THREAD_DELETE);
    expect(invokeCmd).toHaveBeenCalledWith(
      "thread_delete",
      expect.objectContaining({ id: "t2", cascadeSubagents: true }),
    );
  });
});

describe("谁能连带删子代理对话（静态）", () => {
  beforeAll(() => {
    corpus = sources(SRC).map((full) => ({
      file: relative(SRC, full).split("\\").join("/"),
      text: readFileSync(full, "utf8"),
    }));
  }, CORPUS_TIMEOUT_MS);

  it("只有用户主动删的入口用 USER_THREAD_DELETE", () => {
    const users = filesMatching(/\bUSER_THREAD_DELETE\b/).filter(
      (file) => file !== "stores/chatActions/threadConstants.ts",
    );
    expect(users).toEqual([...USER_DELETE_ENTRIES].sort());
  });

  it("cascadeSubagents 只在 deleteThread 和常量里赋值，别处直接调 THREAD_DELETE 都不带", () => {
    expect(filesMatching(/\bcascadeSubagents\s*:/)).toEqual([
      "stores/chatActions/threadActions.ts",
      "stores/chatActions/threadConstants.ts",
    ]);
  });
});
