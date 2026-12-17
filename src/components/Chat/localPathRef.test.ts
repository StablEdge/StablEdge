import { describe, expect, it } from "vitest";
import { parseHrefPathRef, parseInlinePathRef } from "./localPathRef";
import { editorsForPath, isBinaryDocument } from "./chatCards/openWithApps";

describe("parseInlinePathRef", () => {
  it("识别带空格与中文的 Windows 绝对路径", () => {
    expect(parseInlinePathRef("D:\\测试总文件夹\\2\\思维导图\\报告.md")).toEqual({
      path: "D:\\测试总文件夹\\2\\思维导图\\报告.md",
      line: null,
    });
    expect(parseInlinePathRef("C:\\Program Files\\app")?.path).toBe("C:\\Program Files\\app");
  });

  it("剥离行号后缀但不把盘符冒号当行号", () => {
    expect(parseInlinePathRef("src/app.ts:12")).toEqual({ path: "src/app.ts", line: 12 });
    expect(parseInlinePathRef("src/app.ts:12:5")).toEqual({ path: "src/app.ts", line: 12 });
    expect(parseInlinePathRef("src/app.ts#L7-L9")).toEqual({ path: "src/app.ts", line: 7 });
    expect(parseInlinePathRef("D:\\a.c:3")).toEqual({ path: "D:\\a.c", line: 3 });
  });

  it("识别 file URL、UNC 与带扩展名的相对文件名", () => {
    expect(parseInlinePathRef("file:///D:/work/a.txt")?.path).toBe("D:\\work\\a.txt");
    expect(parseInlinePathRef("\\\\server\\share\\x.docx")?.path).toBe("\\\\server\\share\\x.docx");
    expect(parseInlinePathRef("README.md")?.path).toBe("README.md");
  });

  it("去掉 `\\\\?\\` 前缀后再判定，`?` 不再拦下合法路径", () => {
    expect(parseInlinePathRef("\\\\?\\D:\\a\\b.md")).toEqual({ path: "D:\\a\\b.md", line: null });
    expect(parseInlinePathRef("\\\\?\\D:\\a\\b.md:7")).toEqual({ path: "D:\\a\\b.md", line: 7 });
    expect(parseInlinePathRef("\\\\?\\UNC\\srv\\share\\x.md")?.path).toBe("\\\\srv\\share\\x.md");
    expect(parseHrefPathRef(encodeURI("\\\\?\\D:\\测试\\a.md"))?.path).toBe("D:\\测试\\a.md");
    // 去前缀后剩下的部分仍按原规则检查：通配符照样拒绝。
    expect(parseInlinePathRef("\\\\?\\D:\\a\\*.md")).toBeNull();
  });

  it("主目录路径保持 `~/` / `~\\` 原样，不拼到工作区下", () => {
    expect(parseInlinePathRef("~/Desktop/报告.md:3")).toEqual({
      path: "~/Desktop/报告.md",
      line: 3,
    });
    expect(parseInlinePathRef("~\\Desktop\\报告.md")).toEqual({
      path: "~\\Desktop\\报告.md",
      line: null,
    });
    expect(parseInlinePathRef("~/My Docs/a b.docx")?.path).toBe("~/My Docs/a b.docx");
    expect(parseHrefPathRef(encodeURI("~/Desktop/测试"))?.path).toBe("~/Desktop/测试");
  });

  it("不把普通代码片段当路径", () => {
    for (const code of [
      "useState",
      "fs_stat",
      "foo.bar()",
      "a = b/c",
      "https://example.com/a.md",
      "npm run build",
      "src/**/*.ts",
      "--flag",
      "//comment",
    ]) {
      expect(parseInlinePathRef(code), code).toBeNull();
    }
  });
});

describe("parseHrefPathRef", () => {
  it("解码 marked encodeURI 后的盘符路径", () => {
    const href = encodeURI("D:\\测试\\a b.md");
    expect(parseHrefPathRef(href)?.path).toBe("D:\\测试\\a b.md");
  });

  it("显式链接中的相对路径允许空格", () => {
    expect(parseHrefPathRef("docs/my%20notes")?.path).toBe("docs/my notes");
  });

  it("外部链接与锚点不处理", () => {
    expect(parseHrefPathRef("https://example.com")).toBeNull();
    expect(parseHrefPathRef("mailto:a@b.c")).toBeNull();
    expect(parseHrefPathRef("#section")).toBeNull();
    expect(parseHrefPathRef("javascript:alert(1)")).toBeNull();
  });
});

describe("editorsForPath", () => {
  const all = [
    { id: "vscode", name: "VS Code", extensions: [], icon: null },
    { id: "notepadpp", name: "Notepad++", extensions: [], icon: null },
    { id: "wps", name: "WPS Office", extensions: ["docx", "xlsx", "pdf"], icon: null },
    { id: "msexcel", name: "Microsoft Excel", extensions: ["xlsx", "csv"], icon: null },
  ];

  it("办公文档只给匹配的办公软件", () => {
    expect(editorsForPath(all, "D:\\a\\表.XLSX", false).map((e) => e.id)).toEqual([
      "wps",
      "msexcel",
    ]);
    expect(isBinaryDocument("D:\\a\\报告.docx")).toBe(true);
  });

  it("文本文件给代码编辑器，csv 同时给 Excel", () => {
    expect(editorsForPath(all, "main.c", false).map((e) => e.id)).toEqual(["vscode", "notepadpp"]);
    expect(editorsForPath(all, "data.csv", false).map((e) => e.id)).toEqual([
      "vscode",
      "notepadpp",
      "msexcel",
    ]);
  });

  it("文件夹只给能打开目录的代码编辑器", () => {
    expect(editorsForPath(all, "D:\\proj", true).map((e) => e.id)).toEqual(["vscode"]);
  });
});
