import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SkillPresentation } from "../../features/skills/skillPresentation";
import { LoadedSkillCard } from "../../features/skills/LoadedSkillCard";
import type { SkillInfo } from "./skillTypes";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

const SVG_URI = "data:image/svg+xml;base64,PHN2Zy8+";

const skill: SkillInfo = {
  name: "skill-creator",
  description: "Frontmatter description",
  version: "",
  enabled: true,
  is_builtin: true,
  source: "builtin",
  source_path: "C:/skills/skill-creator",
  installed_at: 0,
  last_used_at: null,
  use_count: 0,
};

function renderCard(presentation?: SkillPresentation, overrides: Partial<SkillInfo> = {}) {
  return render(
    <LoadedSkillCard
      skill={{ ...skill, ...overrides }}
      presentation={presentation}
      onToggle={vi.fn()}
      onDelete={vi.fn()}
    />,
  );
}

const zh: SkillPresentation = {
  name: "skill-creator",
  display_name: "技能创作",
  short_description: "创建或更新技能",
  default_prompt: "",
  icon: SVG_URI,
  icon_dark: null,
  display_source: "stabledge",
};

describe("LoadedSkillCard 展示元数据", () => {
  it("显示声明的名字、简介与图标，副标题保留原 name", () => {
    renderCard(zh);
    expect(screen.getByText("技能创作")).toBeTruthy();
    expect(screen.getByText("skill-creator")).toBeTruthy();
    expect(screen.getByText("创建或更新技能")).toBeTruthy();
    const img = screen.getByTestId("skill-icon").querySelector("img");
    expect(img?.getAttribute("src")).toBe(SVG_URI);
  });

  it("没有展示元数据时回退 name、description 与默认图标", () => {
    renderCard(undefined);
    expect(screen.getByText("skill-creator")).toBeTruthy();
    expect(screen.getByText("Frontmatter description")).toBeTruthy();
    expect(screen.getByTestId("skill-icon-default")).toBeTruthy();
  });

  it("用户自定义名压过声明的显示名", () => {
    renderCard(zh, { custom_name: "我的技能" });
    expect(screen.getByText("我的技能")).toBeTruthy();
    expect(screen.queryByText("技能创作")).toBeNull();
  });

  it("图标解码失败时回退默认图标", () => {
    renderCard(zh);
    const img = screen.getByTestId("skill-icon").querySelector("img");
    expect(img).not.toBeNull();
    fireEvent.error(img as HTMLImageElement);
    expect(screen.getByTestId("skill-icon-default")).toBeTruthy();
  });
});
