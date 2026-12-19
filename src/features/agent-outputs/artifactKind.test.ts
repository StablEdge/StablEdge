import { describe, expect, it, vi } from "vitest";

// `.seplugin` 算插件产物只在开放插件的系统上成立；门禁也在 Linux 上跑（Node 的 navigator 报 Linux），
// 固定成非 Linux。不开放插件时算「其它」见 hostPlugins 的测试。
vi.mock("../../platform/hostPlatform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/hostPlatform")>()),
  isLinuxHost: () => false,
}));

import {
  ARTIFACT_KIND,
  ARTIFACT_PRIMARY,
  ARTIFACT_PRIMARY_LABEL_KEY,
  artifactKindOf,
  artifactMetaParts,
  parseArtifactText,
  type ArtifactTextMeta,
} from "./artifactKind";

const linesLabel = (lines: number) => `${lines} 行`;

describe("artifactKindOf", () => {
  it.each([
    ["shot.png", ARTIFACT_KIND.IMAGE, ARTIFACT_PRIMARY.VIEW_IMAGE],
    ["photo.JPG", ARTIFACT_KIND.IMAGE, ARTIFACT_PRIMARY.VIEW_IMAGE],
    ["anim.gif", ARTIFACT_KIND.IMAGE, ARTIFACT_PRIMARY.VIEW_IMAGE],
    ["page.html", ARTIFACT_KIND.HTML, ARTIFACT_PRIMARY.PREVIEW],
    ["page.htm", ARTIFACT_KIND.HTML, ARTIFACT_PRIMARY.PREVIEW],
    ["说明.md", ARTIFACT_KIND.MARKDOWN, ARTIFACT_PRIMARY.OPEN],
    ["main.py", ARTIFACT_KIND.CODE, ARTIFACT_PRIMARY.OPEN],
    ["data.json", ARTIFACT_KIND.CODE, ARTIFACT_PRIMARY.OPEN],
    ["notes.txt", ARTIFACT_KIND.TEXT, ARTIFACT_PRIMARY.OPEN],
    ["表.xlsx", ARTIFACT_KIND.OFFICE, ARTIFACT_PRIMARY.OPEN],
    ["报告.docx", ARTIFACT_KIND.OFFICE, ARTIFACT_PRIMARY.OPEN],
    ["paper.pdf", ARTIFACT_KIND.PDF, ARTIFACT_PRIMARY.OPEN],
    ["writer.seplugin", ARTIFACT_KIND.PLUGIN, ARTIFACT_PRIMARY.OPEN],
    ["archive.zip", ARTIFACT_KIND.OTHER, ARTIFACT_PRIMARY.OPEN],
    ["Makefile", ARTIFACT_KIND.OTHER, ARTIFACT_PRIMARY.OPEN],
  ])("%s → %s / %s", (fileName, kind, primary) => {
    const spec = artifactKindOf(fileName);
    expect(spec.kind).toBe(kind);
    expect(spec.primary).toBe(primary);
  });

  it("只有 html / md / 代码 / 纯文本要读文本", () => {
    const reads = (name: string) => artifactKindOf(name).readsText;
    expect([reads("a.html"), reads("a.md"), reads("a.ts"), reads("a.txt")]).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect([reads("a.png"), reads("a.xlsx"), reads("a.pdf"), reads("a.zip")]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });

  it("代码带语言名，类型色底只用主题 token", () => {
    expect(artifactKindOf("x.py").language).toBe("Python");
    expect(artifactKindOf("x.tsx").language).toBe("TypeScript");
    expect(artifactKindOf("表.xlsx").tintClass).toBe("bg-success-soft");
    expect(artifactKindOf("paper.pdf").tintClass).toBe("bg-danger-soft");
    for (const name of ["a.png", "a.md", "a.xlsx", "a.docx", "a.pdf", "a.zip"]) {
      expect(artifactKindOf(name).tintClass).not.toMatch(/#|rgb|white|black|gray|slate/);
    }
  });

  it("每种主操作都有文案键", () => {
    for (const primary of Object.values(ARTIFACT_PRIMARY)) {
      expect(ARTIFACT_PRIMARY_LABEL_KEY[primary]).toMatch(/^card\./);
    }
  });
});

describe("artifactMetaParts", () => {
  const size = { fileSize: 2048 };
  const sizeLabel = "2.0 KB";
  const parts = (
    name: string,
    text: ArtifactTextMeta | null,
    options: { withType?: boolean; withTitle?: boolean } = {},
  ) => artifactMetaParts(size, artifactKindOf(name), text, { linesLabel, ...options });

  it("图片：扩展名 · 大小；缩略图条里可以不写扩展名", () => {
    expect(parts("a.png", null)).toEqual(["PNG", sizeLabel]);
    expect(parts("a.png", null, { withType: false })).toEqual([sizeLabel]);
  });

  it("html：<title> · 大小；预览面已显示 title 时不重复", () => {
    const text = { lines: 30, title: "首页", head: [] };
    expect(parts("a.html", text)).toEqual(["首页", sizeLabel]);
    expect(parts("a.html", text, { withTitle: false })).toEqual([sizeLabel]);
  });

  it("md：行数 · 大小；代码：语言 · 行数 · 大小；还没读到行数时只写拿得到的", () => {
    const text = { lines: 214, head: [] };
    expect(parts("a.md", text)).toEqual(["214 行", sizeLabel]);
    expect(parts("a.py", text)).toEqual(["Python", "214 行", sizeLabel]);
    expect(parts("a.md", null)).toEqual([sizeLabel]);
  });

  it("xlsx / docx / pdf 只写大小；大小为 0 时什么都不写", () => {
    for (const name of ["a.xlsx", "a.docx", "a.pdf"]) {
      expect(parts(name, null)).toEqual([sizeLabel]);
    }
    const empty = artifactMetaParts({ fileSize: 0 }, artifactKindOf("a.pdf"), null, { linesLabel });
    expect(empty).toEqual([]);
  });
});

describe("parseArtifactText", () => {
  it("数行数（末尾换行不多算一行，兼容 CRLF）", () => {
    expect(parseArtifactText("a\r\nb\r\nc\r\n").lines).toBe(3);
    expect(parseArtifactText("a\nb").lines).toBe(2);
    expect(parseArtifactText("").lines).toBe(0);
  });

  it("前 4 行跳过开头空行，去掉行尾空白", () => {
    const meta = parseArtifactText("\n\n# 标题  \n\n## 小节\n正文\n第五行\n");
    expect(meta.head).toEqual(["# 标题", "", "## 小节", "正文"]);
  });

  it("取 <title>，合并空白并解常见实体", () => {
    const meta = parseArtifactText(
      "<html><head><TITLE>\n  报告 &amp; 总结\n</TITLE></head><body></body></html>",
    );
    expect(meta.title).toBe("报告 & 总结");
    expect(parseArtifactText("<p>no title</p>").title).toBeUndefined();
  });
});
