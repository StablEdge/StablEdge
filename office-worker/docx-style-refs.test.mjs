import { describe, expect, it } from "vitest";
import { markStyleRefTargets, noteParagraphStyleId, resolveStyleRefField, styleRefResolver } from "./docx-style-refs.mjs";

const STYLES =
  '<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Sub"><w:name w:val="Subtitle"/></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/></w:style>';

describe("STYLEREF 的样式名解析", () => {
  const resolve = styleRefResolver(STYLES);

  it("按样式名（不分大小写）或样式 id 找段落样式；字符样式和找不到的返回 null", () => {
    expect(resolve("Subtitle")).toBe("Sub");
    expect(resolve("SUBTITLE")).toBe("Sub");
    expect(resolve("Sub")).toBe("Sub");
    expect(resolve("Strong")).toBeNull();
    expect(resolve("nope")).toBeNull();
  });

  it("数字和本地化的「标题 N」都是内置 heading N", () => {
    for (const ref of ["heading 1", "Heading 1", "1", "标题 1", "Überschrift 1"]) expect(resolve(ref)).toBe("1");
  });

  it("域的参数换成样式 id；认不出时不标；其它域原样", () => {
    expect(resolveStyleRefField({ kind: "styleRef", argument: "标题 1", fromBottom: true }, resolve)).toEqual({
      kind: "styleRef",
      argument: "1",
      fromBottom: true,
    });
    expect(resolveStyleRefField({ kind: "styleRef", argument: "nope" }, resolve)).toBeNull();
    expect(resolveStyleRefField({ kind: "page" }, resolve)).toEqual({ kind: "page" });
  });
});

describe("正文段落的 styleId 只在被引用时输出", () => {
  const body = () => {
    const blocks = [
      { kind: "paragraph", style: {}, runs: [] },
      { kind: "paragraph", style: {}, runs: [] },
    ];
    noteParagraphStyleId(blocks[0], "1");
    noteParagraphStyleId(blocks[1], "Normal");
    return blocks;
  };
  const header = [{ kind: "paragraph", runs: [{ field: { kind: "styleRef", argument: "1" } }] }];

  it("页眉引用了 heading 1：只有那一段带 styleId", () => {
    const blocks = body();
    markStyleRefTargets(blocks, header);
    expect(blocks.map((block) => block.style.styleId)).toEqual(["1", undefined]);
  });

  it("页眉页脚里没有 STYLEREF：都不输出", () => {
    const blocks = body();
    markStyleRefTargets(blocks, [{ kind: "paragraph", runs: [{ field: { kind: "page" } }] }]);
    expect(blocks.map((block) => block.style.styleId)).toEqual([undefined, undefined]);
  });
});
