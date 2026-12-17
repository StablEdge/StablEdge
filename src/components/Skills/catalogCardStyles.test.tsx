import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ACTION_BTN_CLASS,
  CATALOG_CARD_CLASS,
  MarketplaceSkillCard,
  SkillCatalogCard,
} from "./SkillCatalogCard";
import * as styles from "./catalogCardStyles";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

/**
 * 能力卡外框（Q388：p-5、细线替代 shadow-sm；11-21：加 min-w-0，长路径不再把卡片撑出网格列；
 * P2：内边距改读 --space-card-padding 的 p-card，默认仍是 1.25rem）：渲染结果必须逐字等于这一份。
 */
const ORIGINAL_CARD_CLASS =
  "flex min-h-catalog-card min-w-0 flex-col justify-between rounded-2xl border border-line-hairline bg-surface-elevated p-card";
/** 卡片上半容器：同样可收缩。 */
const ORIGINAL_BODY_CLASS = "min-w-0 space-y-2";
const ORIGINAL_INTERACTIVE_SUFFIX =
  " cursor-pointer transition-colors hover:bg-surface-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong";
const ORIGINAL_ACTION_BTN_CLASS =
  "flex items-center gap-1.5 rounded-lg bg-surface-card-control px-3 py-1.5 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50";
const ORIGINAL_ICON_BOX_CLASS =
  "flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-card-control text-fg-muted";
const ORIGINAL_ADD_CARD_CLASS =
  "flex min-h-catalog-card flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-line p-card text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-line-strong";

describe("catalogCardStyles 抽出后能力卡不变", () => {
  it("常量字符串与抽出前逐字相同，旧导入路径仍可用", () => {
    expect(styles.CATALOG_CARD_CLASS).toBe(ORIGINAL_CARD_CLASS);
    expect(styles.ACTION_BTN_CLASS).toBe(ORIGINAL_ACTION_BTN_CLASS);
    expect(styles.CATALOG_ICON_BOX_CLASS).toBe(ORIGINAL_ICON_BOX_CLASS);
    expect(styles.CATALOG_ADD_CARD_CLASS).toBe(ORIGINAL_ADD_CARD_CLASS);
    expect(CATALOG_CARD_CLASS).toBe(styles.CATALOG_CARD_CLASS);
    expect(ACTION_BTN_CLASS).toBe(styles.ACTION_BTN_CLASS);
  });

  it("可点击卡片的 className 与抽出前一致", () => {
    render(<SkillCatalogCard title="Demo" subtitle="v1" onClick={() => {}} />);
    const card = screen.getByRole("button", { name: "Demo" });
    expect(card.className).toBe(`${ORIGINAL_CARD_CLASS}${ORIGINAL_INTERACTIVE_SUFFIX}`);
    expect(card).not.toHaveAttribute("data-dim");
    expect(card.firstElementChild?.className).toBe(ORIGINAL_BODY_CLASS);
  });

  it("不可点击卡片只有外框", () => {
    const { container } = render(<SkillCatalogCard title="Static" />);
    expect((container.firstElementChild as HTMLElement).className).toBe(ORIGINAL_CARD_CLASS);
  });

  it("dim 只让上半变淡，底部操作区不变淡", () => {
    render(
      <SkillCatalogCard
        title="Paused"
        dim
        onClick={() => {}}
        footer={<button type="button">act</button>}
      />,
    );
    const card = screen.getByRole("button", { name: "Paused" });
    expect(card).toHaveAttribute("data-dim", "true");
    expect(card.firstElementChild?.className).toContain(styles.CATALOG_CARD_DIM_CLASS);
    const footer = screen.getByRole("button", { name: "act" }).parentElement;
    expect(footer?.className).not.toContain(styles.CATALOG_CARD_DIM_CLASS);
  });

  it("卡片上的「已安装」按钮与安装数徽标用卡片控件底，不用 surface-active（深色下与卡片底同色）", () => {
    const item = {
      uid: "u1",
      slug: "demo",
      name: "Demo",
      description: "",
      scope_type: "",
      owner_name: "",
      category: "",
      tags: [],
      icon_url: "",
      latest_hash: "",
      visibility: "public",
      install_count: 3,
    };
    render(
      <MarketplaceSkillCard
        item={item}
        onInstall={() => {}}
        installing={false}
        installedUids={new Set(["u1"])}
      />,
    );
    const installed = screen.getByRole("button", { name: /marketplace\.installed/ });
    expect(installed).toHaveClass("bg-surface-card-control");
    expect(installed).not.toHaveClass("bg-surface-active");
    const badge = screen.getByText("marketplace.installCount");
    expect(badge).toHaveClass("bg-surface-card-control");
    expect(badge).not.toHaveClass("bg-surface-active");
  });
});
