/**
 * 设置 → 关于的品牌部分：默认品牌下品牌头 / 发布信息 / Powered by 都按原版（不出现），
 * 非默认品牌显示品牌头、发布信息（空项隐藏）、许可协议弹窗与 Powered by 开关。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BRAND, type BrandInfo } from "../../../../generated/brand";
import { initI18n } from "../../../../i18n";
import { AboutBrandHeader } from "./AboutBrandHeader";
import { AboutPoweredBy, AboutPublishInfo } from "./AboutPublishInfo";

vi.mock("../../../../platform/shell", () => ({ openExternal: vi.fn(() => Promise.resolve()) }));

const NORTHWIND: BrandInfo = {
  ...BRAND,
  displayName: "Northwind 助手",
  publisher: "Northwind 科技有限公司",
  copyright: "© 2026 Northwind 科技有限公司",
  website: "https://northwind.example.com/",
  supportEmail: "support@northwind.example.com",
  licenseText: "许可协议全文",
  aboutLogo: "data:image/png;base64,AA==",
  poweredBy: true,
  isDefault: false,
};

describe("关于页品牌部分", () => {
  beforeEach(async () => {
    await initI18n("zh-CN");
  });

  it("默认品牌：没有主题标志时不出品牌头、发布信息和 Powered by", () => {
    expect(BRAND.isDefault).toBe(true);
    render(
      <>
        <AboutBrandHeader version="0.4.6" />
        <AboutPublishInfo />
        <AboutPoweredBy />
      </>,
    );
    expect(screen.queryByTestId("about-brand-header")).toBeNull();
    expect(screen.queryByText("发布信息")).toBeNull();
    expect(screen.queryByTestId("about-powered-by")).toBeNull();
  });

  it("非默认品牌：品牌头显示名称、版本与发布者", () => {
    render(<AboutBrandHeader version="0.4.6" brand={NORTHWIND} />);
    expect(screen.getByText("Northwind 助手")).toBeInTheDocument();
    expect(screen.getByText("v0.4.6 · Northwind 科技有限公司")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Northwind 助手" })).toHaveAttribute(
      "src",
      NORTHWIND.aboutLogo,
    );
  });

  it("非默认品牌：发布信息逐项显示，官网去掉协议头，许可协议点开看全文", () => {
    render(<AboutPublishInfo brand={NORTHWIND} />);
    expect(screen.getByText("发布信息")).toBeInTheDocument();
    expect(screen.getByText("© 2026 Northwind 科技有限公司")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "northwind.example.com" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看" }));
    expect(screen.getByText("许可协议全文")).toBeInTheDocument();
  });

  it("非默认品牌：空项不显示，全空时整节不显示", () => {
    const bare = { ...NORTHWIND, copyright: "", website: "", supportEmail: "", licenseText: null };
    const { unmount } = render(<AboutPublishInfo brand={bare} />);
    expect(screen.getByText("发布者")).toBeInTheDocument();
    expect(screen.queryByText("版权")).toBeNull();
    expect(screen.queryByText("官网与支持")).toBeNull();
    expect(screen.queryByText("许可协议")).toBeNull();
    unmount();
    render(<AboutPublishInfo brand={{ ...bare, publisher: "" }} />);
    expect(screen.queryByText("发布信息")).toBeNull();
  });

  it("Powered by 随 poweredBy 开关", () => {
    const { unmount } = render(<AboutPoweredBy brand={NORTHWIND} />);
    expect(screen.getByTestId("about-powered-by")).toHaveTextContent("Powered by StablEdge");
    unmount();
    render(<AboutPoweredBy brand={{ ...NORTHWIND, poweredBy: false }} />);
    expect(screen.queryByTestId("about-powered-by")).toBeNull();
  });
});
