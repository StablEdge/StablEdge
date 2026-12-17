/**
 * 磁盘同步的组成部分：HTML 依赖解析（I）、内嵌预览登记表（G）、子代理写盘触发（C）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  notify: vi.fn(),
  mtime: new Map<string, number>(),
}));

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: mocks.invoke,
  CommandError: { is: () => false },
}));
vi.mock("./diskSync", () => ({ notifyDiskChanged: mocks.notify }));

import { HTML_DEPENDENCY_SCAN_MAX_BYTES } from "./constants";
import { parseHtmlDependencies, readHtmlDependencies } from "./htmlDependencies";
import {
  refreshInlinePreviews,
  registerInlinePreview,
  resetInlinePreviewRegistryForTest,
  setInlinePreviewDeps,
  unregisterInlinePreview,
} from "./inlinePreviewRegistry";
import { notifySubagentToolResult } from "./subagentDiskSync";
import type { ChatSegment } from "../../../entities/chat/types";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mtime.clear();
  resetInlinePreviewRegistryForTest();
  mocks.invoke.mockImplementation(async (cmd: string, args: { path: string }) => {
    if (cmd !== CMD.FS_STAT) return undefined;
    const modified = mocks.mtime.get(args.path);
    if (modified === undefined) throw new Error("not found");
    return { size: 1, is_file: true, modified_ms: modified };
  });
});

describe("parseHtmlDependencies", () => {
  const PAGE = "D:\\ws\\site\\index.html";

  it("解析样式 / 脚本 / 图片 / 媒体，含 ../ 与三种引号写法，去重", () => {
    const html = `
      <link rel="stylesheet" href="style.css">
      <link href='../shared/base.css' rel=stylesheet>
      <script src=app.js></script>
      <img src="img/logo.png"><img src="img/logo.png">
      <video poster="media/cover.jpg"><source src="media/clip.mp4"></video>`;
    const deps = parseHtmlDependencies(html, PAGE).map((p) => p.replace(/\//g, "\\"));
    expect(deps).toEqual([
      "D:\\ws\\site\\style.css",
      "D:\\ws\\shared\\base.css",
      "D:\\ws\\site\\app.js",
      "D:\\ws\\site\\img\\logo.png",
      "D:\\ws\\site\\media\\cover.jpg",
      "D:\\ws\\site\\media\\clip.mp4",
    ]);
  });

  it("远程地址、data:、锚点与 <a href> 导航链接都不算依赖", () => {
    const html = `
      <link href="https://cdn.example.com/x.css">
      <img src="data:image/png;base64,AAAA">
      <a href="other.html">next</a>
      <link href="#top">`;
    expect(parseHtmlDependencies(html, PAGE)).toEqual([]);
  });

  it("readHtmlDependencies 读不到时返回空", async () => {
    expect(await readHtmlDependencies("D:\\ws\\missing.html")).toEqual([]);
  });
});

describe("readHtmlDependencies", () => {
  const PAGE = "D:\\ws\\site\\index.html";
  const HTML = `<link href="style.css"><script src="app.js"></script>`;

  function mockHead(head: { text: string; truncated: boolean; total_size: number }): void {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.FS_READ_TEXT_HEAD) return head;
      throw new Error(`unexpected command ${cmd}`);
    });
  }

  it("按具名字节上限读开头并解析依赖，不整读、不另做 stat", async () => {
    mockHead({ text: HTML, truncated: false, total_size: HTML.length });
    const deps = (await readHtmlDependencies(PAGE)).map((p) => p.replace(/\//g, "\\"));
    expect(deps).toEqual(["D:\\ws\\site\\style.css", "D:\\ws\\site\\app.js"]);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith(CMD.FS_READ_TEXT_HEAD, {
      path: PAGE,
      maxBytes: HTML_DEPENDENCY_SCAN_MAX_BYTES,
    });
  });

  it("文件超过上限（truncated）时不扫描，返回空", async () => {
    mockHead({ text: HTML, truncated: true, total_size: HTML_DEPENDENCY_SCAN_MAX_BYTES + 1 });
    expect(await readHtmlDependencies(PAGE)).toEqual([]);
  });

  it("读取失败时返回空", async () => {
    mocks.invoke.mockRejectedValue(new Error("permission denied"));
    expect(await readHtmlDependencies(PAGE)).toEqual([]);
  });
});

describe("inlinePreviewRegistry", () => {
  it("命中依赖的路径通知才回调；不相关路径不回调", async () => {
    const onStale = vi.fn();
    const id = registerInlinePreview(onStale);
    mocks.mtime.set("D:\\ws\\a.css", 1);
    await setInlinePreviewDeps(id, ["D:\\ws\\a.css"]);
    expect(await refreshInlinePreviews(["D:\\ws\\other.css"])).toBe(0);
    expect(await refreshInlinePreviews(["d:/ws/A.css"])).toBe(1);
    expect(onStale).toHaveBeenCalledTimes(1);
  });

  it("全量核对：CSS 修改时间变了才回调", async () => {
    const onStale = vi.fn();
    const id = registerInlinePreview(onStale);
    mocks.mtime.set("D:\\ws\\a.css", 1);
    await setInlinePreviewDeps(id, ["D:\\ws\\a.css"]);
    expect(await refreshInlinePreviews(null)).toBe(0);
    mocks.mtime.set("D:\\ws\\a.css", 2);
    expect(await refreshInlinePreviews(null)).toBe(1);
    expect(await refreshInlinePreviews(null)).toBe(0);
    expect(onStale).toHaveBeenCalledTimes(1);
  });

  it("没有依赖或已注销的预览不回调", async () => {
    const onStale = vi.fn();
    const id = registerInlinePreview(onStale);
    expect(await refreshInlinePreviews(null)).toBe(0);
    await setInlinePreviewDeps(id, ["D:\\ws\\a.css"]);
    unregisterInlinePreview(id);
    expect(await refreshInlinePreviews(["D:\\ws\\a.css"])).toBe(0);
    expect(onStale).not.toHaveBeenCalled();
  });
});

describe("notifySubagentToolResult", () => {
  const segment = (toolCallId: string, content: string) =>
    ({ segType: "tool_call", toolCallId, content }) as unknown as ChatSegment;

  it("按 call_id 找回入参：写盘工具带路径通知", () => {
    const segments = [segment("c1", JSON.stringify({ action: "create", path: "D:\\ws\\x.html" }))];
    notifySubagentToolResult({ tool: "text_file", call_id: "c1", output: "ok" }, segments);
    expect(mocks.notify).toHaveBeenCalledWith(["D:\\ws\\x.html"], "subagent");
  });

  it("终端执行路径未知，按全量通知", () => {
    const segments = [segment("c2", JSON.stringify({ action: "execute", command: "x" }))];
    notifySubagentToolResult({ tool: "terminal", call_id: "c2" }, segments);
    expect(mocks.notify).toHaveBeenCalledWith(null, "subagent");
  });

  it("只读工具或找不到入参的 text_file 不通知", () => {
    const segments = [segment("c3", JSON.stringify({ action: "read", path: "a.ts" }))];
    notifySubagentToolResult({ tool: "text_file", call_id: "c3" }, segments);
    notifySubagentToolResult({ tool: "text_file", call_id: "missing" }, segments);
    notifySubagentToolResult({ tool: "web_search", call_id: "c3" }, segments);
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});
