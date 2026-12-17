import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const locale = vi.hoisted(() => ({ current: "zh-CN" }));
vi.mock("../../i18n", () => ({ getLocale: () => locale.current }));

import { OFFERED_CHANNELS } from "./channelCatalog";
import { PLANNED_CHANNELS, WizardChannelPicker } from "./WizardChannelPicker";

describe("WizardChannelPicker", () => {
  it("规划中的渠道列出来但灰着不可点", () => {
    const onPick = vi.fn();
    render(<WizardChannelPicker onPick={onPick} />);
    expect(screen.getByText("channel.wizard.group.planned")).toBeTruthy();
    for (const planned of PLANNED_CHANNELS) {
      const tile = screen.getByRole("button", {
        name: new RegExp(`channel\\.planned\\.${planned.id}`),
      });
      expect(tile).toBeDisabled();
      fireEvent.click(tile);
    }
    expect(onPick).not.toHaveBeenCalled();
  });

  it("点一下可用的渠道就交给上层进下一步", () => {
    const onPick = vi.fn();
    render(<WizardChannelPicker onPick={onPick} />);
    fireEvent.click(screen.getByRole("button", { name: /channel\.flow\.telegram\.name/ }));
    expect(onPick).toHaveBeenCalledWith("telegram");
  });

  it("A6：飞书始终可选，接过一个也能再接；磁贴上写的是渠道能力而不是「每台只能一个」", () => {
    const onPick = vi.fn();
    render(<WizardChannelPicker onPick={onPick} />);
    const lark = screen.getByRole("button", { name: /channel\.flow\.lark\.name/ });
    expect(lark).not.toBeDisabled();
    expect(lark).not.toHaveTextContent("channel.wizard.larkTaken");
    fireEvent.click(lark);
    expect(onPick).toHaveBeenCalledWith("lark");
  });

  it("「最快」手机入口只有给了 onOpenMobile 才出现", () => {
    const onOpenMobile = vi.fn();
    const { unmount } = render(<WizardChannelPicker onPick={vi.fn()} />);
    expect(screen.queryByText("channel.wizard.group.fastest")).toBeNull();
    unmount();

    render(<WizardChannelPicker onPick={vi.fn()} onOpenMobile={onOpenMobile} />);
    fireEvent.click(screen.getByRole("button", { name: /channel\.wizard\.phoneName/ }));
    expect(onOpenMobile).toHaveBeenCalledTimes(1);
  });

  it.each([
    // 组内顺序沿用渠道目录顺序（与改前一致）：海外组首位是 Telegram，国内组首位是飞书。
    ["zh-CN", "channel.flow.lark.name", "channel.flow.telegram.name"],
    ["en-US", "channel.flow.telegram.name", "channel.flow.lark.name"],
    ["zh-TW", "channel.flow.telegram.name", "channel.flow.lark.name"],
  ])("%s：分组是「常用 / 更多 / 通用 / 规划中」，常用组首位随语言变", (lang, first, moreFirst) => {
    locale.current = lang;
    render(<WizardChannelPicker onPick={vi.fn()} />);
    const titles = screen.getAllByRole("heading").map((node) => node.textContent);
    expect(titles).toEqual([
      "channel.wizard.group.common",
      "channel.wizard.group.more",
      "channel.wizard.group.general",
      "channel.wizard.group.planned",
    ]);
    const common = screen.getByText("channel.wizard.group.common").closest("section")!;
    const more = screen.getByText("channel.wizard.group.more").closest("section")!;
    expect(within(common).getAllByRole("button")[0]).toHaveTextContent(first);
    expect(within(more).getAllByRole("button")[0]).toHaveTextContent(moreFirst);
    locale.current = "zh-CN";
  });

  it("每个提供接入的渠道都落在某一组里，不会因漏配消失", () => {
    render(<WizardChannelPicker onPick={vi.fn()} />);
    for (const entry of OFFERED_CHANNELS) {
      expect(
        screen.getByRole("button", { name: new RegExp(`channel\\.flow\\.${entry.kind}\\.name`) }),
      ).toBeTruthy();
    }
  });
});
