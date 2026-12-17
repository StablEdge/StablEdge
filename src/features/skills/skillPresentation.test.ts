import { describe, expect, it, vi, beforeEach } from "vitest";

const sidecarFetch = vi.hoisted(() => vi.fn());
vi.mock("../../platform/sidecar", () => ({ sidecarFetch }));

import {
  fetchSkillPresentations,
  skillPresentationIcon,
  skillPresentationKey,
  skillPresentationUrl,
  skillPresentedDescription,
  skillPresentedName,
  type SkillPresentation,
} from "./skillPresentation";

const SVG_URI = "data:image/svg+xml;base64,PHN2Zy8+";
const PNG_URI = "data:image/png;base64,iVBORw==";

function presentation(partial: Partial<SkillPresentation> = {}): SkillPresentation {
  return {
    name: "skill-creator",
    display_name: "技能创作",
    short_description: "创建或更新技能",
    default_prompt: "",
    icon: null,
    icon_dark: null,
    display_source: "stabledge",
    ...partial,
  };
}

beforeEach(() => {
  sidecarFetch.mockReset();
});

describe("skillPresentedName", () => {
  const skill = { name: "skill-creator" };

  it("自定义名优先于声明的显示名", () => {
    expect(skillPresentedName({ ...skill, custom_name: " 我的 " }, presentation())).toBe("我的");
  });

  it("没有自定义名时用声明的显示名", () => {
    expect(skillPresentedName(skill, presentation())).toBe("技能创作");
  });

  it("没有展示元数据或显示名为空时回退原 name", () => {
    expect(skillPresentedName(skill, undefined)).toBe("skill-creator");
    expect(skillPresentedName(skill, presentation({ display_name: "  " }))).toBe("skill-creator");
  });
});

describe("skillPresentedDescription", () => {
  it("声明的简介优先，空值回退 description", () => {
    expect(skillPresentedDescription({ description: "d" }, presentation())).toBe("创建或更新技能");
    expect(
      skillPresentedDescription({ description: "d" }, presentation({ short_description: "" })),
    ).toBe("d");
    expect(skillPresentedDescription({ description: "d" }, undefined)).toBe("d");
  });
});

describe("skillPresentationIcon", () => {
  it("暗色优先 icon_dark，缺失时回退 icon", () => {
    const both = presentation({ icon: SVG_URI, icon_dark: PNG_URI });
    expect(skillPresentationIcon(both, true)).toBe(PNG_URI);
    expect(skillPresentationIcon(both, false)).toBe(SVG_URI);
    expect(skillPresentationIcon(presentation({ icon: SVG_URI }), true)).toBe(SVG_URI);
  });

  it("只接受 svg / png data URI，其余一律丢弃", () => {
    for (const icon of [
      "javascript:alert(1)",
      "https://evil.example/x.svg",
      "data:text/html;base64,PHNjcmlwdD4=",
      "data:image/gif;base64,R0lG",
    ]) {
      expect(skillPresentationIcon(presentation({ icon }), false)).toBeUndefined();
    }
    expect(skillPresentationIcon(undefined, false)).toBeUndefined();
  });
});

describe("fetchSkillPresentations", () => {
  it("按 locale 请求并以 name 建索引", async () => {
    sidecarFetch.mockResolvedValue([presentation()]);
    const map = await fetchSkillPresentations("zh-CN");
    expect(sidecarFetch).toHaveBeenCalledWith("/api/v1/skills/presentation?locale=zh-CN");
    expect(map.get("skill-creator")?.display_name).toBe("技能创作");
  });

  it("locale 做 URL 编码", () => {
    expect(skillPresentationUrl("a&b")).toBe("/api/v1/skills/presentation?locale=a%26b");
  });
});

describe("skillPresentationKey", () => {
  it("只随 name 与 dir_hash 变化", () => {
    expect(skillPresentationKey([{ name: "a", dir_hash: "1" }, { name: "b" }])).toBe("a:1|b:");
    expect(skillPresentationKey([])).toBe("");
  });
});
