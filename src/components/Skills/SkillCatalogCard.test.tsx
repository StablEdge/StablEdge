import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CATALOG_SHRINK_CLASS } from "./catalogCardStyles";
import { SkillCatalogCard } from "./SkillCatalogCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

/**
 * 彩虹光圈本体是 `index.css` 的 `.sd-ability-new`（两个伪元素叠出来的一圈渐变），
 * 这里只锁"高亮态才挂上这个 class"——它是新装能力在满屏卡片里唯一的识别标记。
 */
describe("SkillCatalogCard 新装高亮", () => {
  it("高亮时挂上彩虹光圈 class", () => {
    render(<SkillCatalogCard title="Demo" highlighted />);

    expect(screen.getByText("Demo").closest(".sd-ability-new")).not.toBeNull();
  });

  it("默认不带光圈", () => {
    render(<SkillCatalogCard title="Demo" />);

    expect(screen.getByText("Demo").closest(".sd-ability-new")).toBeNull();
  });
});

/** jsdom 算不了布局：按类名锁「卡片根与上半容器可收缩」，长串才不会把卡片撑出网格列。 */
describe("SkillCatalogCard 不超出网格列", () => {
  it("卡片根与上半容器带 min-w-0，选中态也一样；徽标渲染在卡内", () => {
    const { container, rerender } = render(
      <SkillCatalogCard title="Demo" badge={<span>badge</span>} meta={<p>meta</p>} />,
    );
    const card = container.firstElementChild as HTMLElement;
    expect(card).toHaveClass(CATALOG_SHRINK_CLASS);
    expect(card.firstElementChild).toHaveClass(CATALOG_SHRINK_CLASS);
    expect(card).toContainElement(screen.getByText("badge"));

    rerender(<SkillCatalogCard title="Demo" selected />);
    expect(container.firstElementChild).toHaveClass(CATALOG_SHRINK_CLASS);
  });
});
