import { describe, expect, it } from "vitest";
import { Marked } from "marked";
import { barePathExtension } from "./barePath";
import { BARE_PATH_ATTR } from "./constants";
import { BARE_DRIVE_PATH_RE, WINDOWS_FILE_RE } from "./windowsPath";

const marked = new Marked().use({
  extensions: [barePathExtension] as Parameters<Marked["use"]>[0]["extensions"],
});

function links(markdown: string): string[] {
  const out = marked.parseInline(markdown) as string;
  return [...out.matchAll(/<a href="([^"]*)" data-sd-bare-path="">([^<]*)<\/a>/g)].map((m) => m[2]);
}

describe("barePathExtension", () => {
  it("正文裸盘符路径渲染成带标记的链接，href 为 encodeURI 结果", () => {
    const out = marked.parseInline("见 D:\\测试\\报告.md 即可") as string;
    expect(out).toContain(`<a href="${encodeURI("D:\\测试\\报告.md")}" ${BARE_PATH_ATTR}="">`);
    expect(links("见 D:\\测试\\报告.md 即可")).toEqual(["D:\\测试\\报告.md"]);
  });

  it("「D:\\a\\b.md 和 c.txt」只取第一个路径", () => {
    expect(links("D:\\a\\b.md 和 c.txt")).toEqual(["D:\\a\\b.md"]);
  });

  it("路径后紧跟中文、中文句号、ASCII 句号、行尾都能正确收口", () => {
    expect(links("打开D:\\a\\b.md查看")).toEqual(["D:\\a\\b.md"]);
    expect(links("已保存到 D:\\a\\b.md。")).toEqual(["D:\\a\\b.md"]);
    expect(links("Saved to D:\\a\\b.md.")).toEqual(["D:\\a\\b.md"]);
    expect(links("D:\\a\\b.md")).toEqual(["D:\\a\\b.md"]);
    expect(links("（D:\\a\\b.md）")).toEqual(["D:\\a\\b.md"]);
  });

  it("目录名带点、文件名多扩展名与空格时取完整路径", () => {
    expect(links("D:\\build.v2\\still.title.final.png 好了")).toEqual([
      "D:\\build.v2\\still.title.final.png",
    ]);
    expect(links("D:\\My Docs\\a b.txt")).toEqual(["D:\\My Docs\\a b.txt"]);
  });

  it("行号后缀一并放进链接", () => {
    expect(links("D:\\a\\b.ts:12 处")).toEqual(["D:\\a\\b.ts:12"]);
  });

  it("UNC、无扩展名、粘在单词里的盘符不识别", () => {
    expect(links("\\\\\\\\srv\\share\\x.md")).toEqual([]);
    expect(links("目录 D:\\a\\b 下")).toEqual([]);
    expect(links("abcD:\\a\\b.md")).toEqual([]);
  });

  it("链接内部不重复识别", () => {
    expect(links("[D:\\a\\b.md](<D:\\a\\b.md>)")).toEqual([]);
  });
});

describe("windowsPath 正则", () => {
  it("BARE_DRIVE_PATH_RE 拆出路径与行号", () => {
    const m = BARE_DRIVE_PATH_RE.exec("D:\\a.c:3 行");
    expect(m?.[1]).toBe("D:\\a.c");
    expect(m?.[2]).toBe(":3");
  });

  it("WINDOWS_FILE_RE 仍匹配 UNC 与贪婪末段（右键菜单行为不变）", () => {
    WINDOWS_FILE_RE.lastIndex = 0;
    expect("\\\\srv\\share\\x.md".match(WINDOWS_FILE_RE)).toEqual(["\\\\srv\\share\\x.md"]);
    expect("D:\\a\\b.md 和 c.txt".match(WINDOWS_FILE_RE)).toEqual(["D:\\a\\b.md 和 c.txt"]);
  });
});
