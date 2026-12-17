// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { NUL_CHAR } from "../../../shared/format/nulChar";
import { createMentionChip, createSkillChip } from "./chipFactory";
import { serializeFileMarker } from "./fileMarker";
import {
  extractMentionNamesFromEditable,
  extractSkillNamesFromEditable,
  FILE_ATTR,
  serializeEditable,
} from "./serializeEditable";

describe("serializeEditable 块级换行", () => {
  it("2000 个 DIV 逐行序列化正确", () => {
    const el = document.createElement("div");
    const lines = Array.from({ length: 2000 }, (_, i) => `line ${i}`);
    el.append(document.createTextNode(lines[0]));
    for (const line of lines.slice(1)) {
      const div = document.createElement("div");
      div.textContent = line;
      el.append(div);
    }
    expect(serializeEditable(el)).toBe(lines.join("\n"));
  });

  it("已以换行结尾或为空时不重复补换行，空行 DIV 保留", () => {
    const el = document.createElement("div");
    const empty = document.createElement("div");
    empty.append(document.createElement("br"));
    const second = document.createElement("div");
    second.textContent = "b";
    el.append(document.createTextNode("a\n"), empty, second);
    expect(serializeEditable(el)).toBe("a\n\nb");

    const leading = document.createElement("div");
    const div = document.createElement("div");
    div.textContent = "only";
    leading.append(div);
    expect(serializeEditable(leading)).toBe("only");
  });
});

describe("serializeEditable 剥离 NUL", () => {
  it("文本开头、中间、结尾以及附件标记后面的 NUL 都去掉", () => {
    const el = document.createElement("div");
    const file = document.createElement("span");
    file.setAttribute(FILE_ATTR, "tf-1");
    file.setAttribute("data-file-name", "a.jpg");
    file.setAttribute("data-file-path", "D:/a.jpg");
    el.append(
      document.createTextNode(`${NUL_CHAR}看${NUL_CHAR}图`),
      file,
      document.createTextNode(`${NUL_CHAR}`),
      document.createTextNode(`尾${NUL_CHAR}`),
    );
    const marker = serializeFileMarker({
      id: "tf-1",
      name: "a.jpg",
      path: "D:/a.jpg",
      isDirectory: false,
    });
    expect(serializeEditable(el)).toBe(`看图${marker}尾`);
  });

  it("只有 NUL 时序列化为空串", () => {
    const el = document.createElement("div");
    el.textContent = NUL_CHAR.repeat(2);
    expect(serializeEditable(el)).toBe("");
  });
});

describe("structured chat chips", () => {
  it("不会把 Markdown 标题、普通井号或邮箱识别为可执行引用", () => {
    const el = document.createElement("div");
    el.textContent = [
      "# Storage 首轮有效权限能力修复 Wiki",
      "## 1. 问题",
      "普通文本 #pptx",
      "联系 dev@example.com",
    ].join("\n");

    expect(extractSkillNamesFromEditable(el)).toEqual([]);
    expect(extractMentionNamesFromEditable(el)).toEqual([]);
  });

  it("只提取自动补全创建的 Skill 和 mention chip", () => {
    const el = document.createElement("div");
    el.append(
      createSkillChip("pptx"),
      document.createTextNode(" 与 "),
      createMentionChip("user-1", "User One"),
    );

    expect(extractSkillNamesFromEditable(el)).toEqual(["pptx"]);
    expect(extractMentionNamesFromEditable(el)).toEqual(["user-1"]);
    expect(serializeEditable(el)).toBe("#pptx 与 @user-1");
  });
});
