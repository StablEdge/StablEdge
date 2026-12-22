// @vitest-environment jsdom

import { describe, expect, it } from "vitest";

import { chipHintsFromMetadata, hydrateEditable } from "./hydrateEditable";

describe("hydrateEditable", () => {
  it("从目录 marker 还原目录 chip", () => {
    const el = document.createElement("div");
    const files = hydrateEditable(el, "<file:file-1|docs|D:/workspace/docs|directory>");

    expect(files).toHaveLength(1);
    expect(files[0].isDirectory).toBe(true);
    expect(el.innerHTML).toContain('data-icon="folder-open"');
    expect(el.querySelector("[data-file-is-directory]")).not.toBeNull();
  });

  it("编辑历史消息时不把普通井号和邮箱静默还原成可执行 chip", () => {
    const el = document.createElement("div");
    const text = "#Storage\n# Storage 标题\n联系 dev@example.com";

    hydrateEditable(el, text);

    expect(el.textContent).toBe(text);
    expect(el.querySelector("[data-skill-name]")).toBeNull();
    expect(el.querySelector("[data-mention-user]")).toBeNull();
  });

  it("只把 hints 里的技能 / 提及还原成 chip，邻接名字字符与邮箱不算", () => {
    const el = document.createElement("div");
    const text = "#pdf 和 #pdfx，@alice 抄送 bob@alice.com\n# pdf 标题";

    hydrateEditable(el, text, { skills: ["pdf"], mentions: ["alice"] });

    const skills = el.querySelectorAll("[data-skill-name]");
    expect(skills).toHaveLength(1);
    expect(skills[0].getAttribute("data-skill-name")).toBe("pdf");
    const mentions = el.querySelectorAll("[data-mention-user]");
    expect(mentions).toHaveLength(1);
    expect(mentions[0].getAttribute("data-mention-user")).toBe("alice");
    expect(el.textContent).toContain("#pdfx");
    expect(el.textContent).toContain("bob@alice.com");
    expect(el.textContent).toContain("# pdf 标题");
  });

  it("行首、紧挨着的多个 chip 与前导文本都正确还原（无 lookbehind 实现）", () => {
    const el = document.createElement("div");

    hydrateEditable(el, "#pdf @alice,#pdf)@alice 尾", { skills: ["pdf"], mentions: ["alice"] });

    expect(el.querySelectorAll("[data-skill-name]")).toHaveLength(2);
    expect(el.querySelectorAll("[data-mention-user]")).toHaveLength(2);
    expect(el.textContent).toContain(" 尾");
    expect(el.textContent).toContain(",");
    expect(el.textContent).toContain(")");
  });

  it("从片段 metadata 读出 hints，非字符串项忽略", () => {
    expect(
      chipHintsFromMetadata({ explicitSkills: ["pdf", 3, ""], mentionUsers: "alice" }),
    ).toEqual({ skills: ["pdf"], mentions: [] });
    expect(chipHintsFromMetadata(undefined)).toEqual({ skills: [], mentions: [] });
  });
});
