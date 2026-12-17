import { describe, expect, it, vi } from "vitest";

vi.mock("../../i18n/t", () => ({ tEditor: (key: string) => key }));

import { newBrowserTab, newFileTab, newHomeTab, newSubAgentTab } from "../../stores/editorTabs";
import { chatPayloadFromEditorTab, fileUrlToAbsolutePath } from "./tabToChatReference";

describe("chatPayloadFromEditorTab", () => {
  it("turns any file tab into a local path attachment regardless of file kind", () => {
    for (const p of [
      "D:\\repo\\src\\main.ts",
      "D:\\repo\\docs\\report.docx",
      "D:\\repo\\assets\\logo.png",
      "D:\\repo\\data\\sales.csv",
      "D:\\repo\\bin\\tool.exe",
    ]) {
      expect(chatPayloadFromEditorTab(newFileTab(p))).toEqual({ paths: [p] });
    }
  });

  it("turns a browser tab into a web page reference carrying url, title and favicon", () => {
    const tab = {
      ...newBrowserTab({ url: "https://example.com/x" }),
      title: "Example",
      favicon: "data:x",
    };
    const payload = chatPayloadFromEditorTab(tab);
    expect(payload && "refs" in payload).toBe(true);
    const ref = (
      payload as { refs: { kind: string; title: string; target: string; icon?: string }[] }
    ).refs[0];
    expect(ref).toMatchObject({
      kind: "web_page",
      title: "Example",
      target: "https://example.com/x",
      icon: "data:x",
    });
  });

  it("maps local file:// previews back to the file path and skips blank / internal pages", () => {
    expect(
      chatPayloadFromEditorTab(newBrowserTab({ url: "file:///D:/site/%E9%A6%96%E9%A1%B5.html" })),
    ).toEqual({ paths: ["D:\\site\\首页.html"] });
    expect(chatPayloadFromEditorTab(newBrowserTab({ url: "about:blank" }))).toBeNull();
    expect(chatPayloadFromEditorTab(newBrowserTab({ url: "" }))).toBeNull();
  });

  it("turns a sub-agent tab into a sub_agent reference and rejects the home tab", () => {
    const payload = chatPayloadFromEditorTab(newSubAgentTab("worker-7", "整理会议纪要"));
    expect(payload).toMatchObject({
      refs: [{ kind: "sub_agent", target: "worker-7", title: "整理会议纪要" }],
    });
    expect(chatPayloadFromEditorTab(newHomeTab())).toBeNull();
  });
});

describe("fileUrlToAbsolutePath", () => {
  it("handles windows and posix file urls and rejects everything else", () => {
    expect(fileUrlToAbsolutePath("file:///D:/a/b%20c.html")).toBe("D:\\a\\b c.html");
    expect(fileUrlToAbsolutePath("file:///home/u/index.html")).toBe("/home/u/index.html");
    expect(fileUrlToAbsolutePath("https://example.com")).toBeNull();
    expect(fileUrlToAbsolutePath("not a url")).toBeNull();
  });
});
