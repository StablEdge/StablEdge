/**
 * 手机入口卡：UI 稿 11-06（M12）起 Beta 关着也显示，卡上直接给「开启手机端」；
 * 状态没读到 / 读失败时不渲染。
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ACTION_BTN_CLASS,
  CATALOG_CARD_CLASS,
  CATALOG_CARD_INTERACTIVE_CLASS,
  CATALOG_ICON_BOX_CLASS,
} from "../../components/Skills/catalogCardStyles";

const getMobileStatus = vi.hoisted(() => vi.fn());
const setMobileBetaEnabled = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../api/mobile", () => ({ getMobileStatus, setMobileBetaEnabled }));
vi.mock("../../platform/listen", () => ({
  listenHostEvent: vi.fn().mockResolvedValue(() => {}),
}));

import { MobileEntryCard } from "./MobileEntryCard";

const STATUS_BASE = {
  enabled: true,
  listening: false,
  port: null,
  fingerprint: null,
  devices: [],
};
const WRAPPER_TEST_ID = "mobile-entry-wrapper";

describe("MobileEntryCard", () => {
  beforeEach(() => {
    getMobileStatus.mockReset();
    setMobileBetaEnabled.mockReset();
  });

  it("Beta 关着也显示入口卡（推翻 0.4.4 默认隐藏）：标 Beta，底部「开启手机端」调 setMobileBetaEnabled(true)", async () => {
    getMobileStatus.mockResolvedValue({ ...STATUS_BASE, beta_enabled: false });
    setMobileBetaEnabled.mockResolvedValue({ ...STATUS_BASE, beta_enabled: true });
    const onOpen = vi.fn();
    const { container } = render(
      <div data-testid={WRAPPER_TEST_ID}>
        <MobileEntryCard className="mt-6" onOpen={onOpen} />
      </div>,
    );
    const card = await screen.findByRole("button", { name: "channel.mobile.title" });
    expect(container.querySelector(".mt-6")).not.toBeNull();
    expect(card).toHaveTextContent("Beta");
    expect(card).toHaveTextContent("channel.mobileCard.betaHint");
    const fix = within(card).getByTestId("account-fix");
    expect(within(fix).getAllByRole("button")).toHaveLength(1);
    fireEvent.click(within(fix).getByRole("button", { name: "channel.mobileCard.enableBeta" }));
    expect(setMobileBetaEnabled).toHaveBeenCalledWith(true);
    // 按钮只做自己的事，不顺带打开面板。
    expect(onOpen).not.toHaveBeenCalled();
    // 打开后切成正常的手机卡。
    expect(await screen.findByText("channel.mobile.cardEmpty")).toBeInTheDocument();
  });

  it("unslop 稿：图标块中性底（和渠道卡同一份），Beta 是 muted 纯文字，「开启手机端」是次按钮", async () => {
    getMobileStatus.mockResolvedValue({ ...STATUS_BASE, beta_enabled: false });
    render(<MobileEntryCard onOpen={vi.fn()} />);
    const card = await screen.findByRole("button", { name: "channel.mobile.title" });
    expect(within(card).getByTestId("rc-card-icon").className).toBe(CATALOG_ICON_BOX_CLASS);
    expect(card.innerHTML).not.toContain("brand");
    const beta = within(card).getByText("Beta");
    expect(beta.className).toContain("text-fg-muted");
    expect(beta.className).not.toMatch(/\bbg-/);
    expect(card.querySelector("[data-status-tone]")).toBeNull();
    expect(
      within(card).getByRole("button", { name: "channel.mobileCard.enableBeta" }).className,
    ).toBe(ACTION_BTN_CLASS);
  });

  it("有手机在线：图标角上实心连接点；没有在线或已暂停时不画", async () => {
    getMobileStatus.mockResolvedValue({
      ...STATUS_BASE,
      beta_enabled: true,
      devices: [{ online: true }],
    });
    const { unmount } = render(<MobileEntryCard onOpen={vi.fn()} />);
    const card = await screen.findByRole("button", { name: "channel.mobile.title" });
    expect(card.querySelector("[data-connection-dot]")).toHaveAttribute(
      "data-connection-dot",
      "solid",
    );
    unmount();
    render(<MobileEntryCard paused onOpen={vi.fn()} />);
    const paused = await screen.findByRole("button", { name: "channel.mobile.title" });
    expect(paused.querySelector("[data-connection-dot]")).toBeNull();
  });

  it("状态读失败时不渲染", async () => {
    getMobileStatus.mockRejectedValue(new Error("boom"));
    render(<MobileEntryCard onOpen={vi.fn()} />);
    await waitFor(() => expect(getMobileStatus).toHaveBeenCalled());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("设置里打开 beta 后显示入口卡", async () => {
    getMobileStatus.mockResolvedValue({ ...STATUS_BASE, beta_enabled: true });
    render(<MobileEntryCard onOpen={vi.fn()} />);
    expect(await screen.findByRole("button", { name: /channel.mobile.title/ })).toBeTruthy();
    expect(screen.getByText("channel.mobile.cardEmpty")).toBeTruthy();
  });

  it("与渠道卡同一外壳：标题、右上状态、信息行「已配对 · 在线」，点击打开手机面板", async () => {
    getMobileStatus.mockResolvedValue({
      ...STATUS_BASE,
      beta_enabled: true,
      devices: [{ online: true }, { online: false }],
    });
    const onOpen = vi.fn();
    render(<MobileEntryCard onOpen={onOpen} />);
    const card = await screen.findByRole("button", { name: "channel.mobile.title" });
    // 外框就是能力卡（技能 / 插件）那一份。
    expect(card.className).toBe(`${CATALOG_CARD_CLASS} ${CATALOG_CARD_INTERACTIVE_CLASS}`);
    expect(card).toHaveTextContent("channel.mobile.cardSummary");
    const dot = card.querySelector("[data-status-tone]");
    expect(dot?.getAttribute("data-status-tone")).toBe("ok");
    expect(dot).toHaveTextContent("channel.mobile.statusOnline");
    fireEvent.click(card);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("手机连接关着：状态灰色写「已关闭」，仍可点开去打开", async () => {
    getMobileStatus.mockResolvedValue({ ...STATUS_BASE, enabled: false, beta_enabled: true });
    render(<MobileEntryCard onOpen={vi.fn()} />);
    const card = await screen.findByRole("button", { name: "channel.mobile.title" });
    const dot = card.querySelector("[data-status-tone]");
    expect(dot?.getAttribute("data-status-tone")).toBe("off");
    expect(dot).toHaveTextContent("channel.mobile.cardOff");
  });

  it("远端控制总开关关着：手机卡置灰并标「已暂停」", async () => {
    getMobileStatus.mockResolvedValue({ ...STATUS_BASE, beta_enabled: true });
    render(<MobileEntryCard paused onOpen={vi.fn()} />);
    const card = await screen.findByRole("button", { name: "channel.mobile.title" });
    expect(card).toHaveAttribute("data-dim", "true");
    expect(card).toHaveTextContent("channel.accountTag.paused");
  });
});
