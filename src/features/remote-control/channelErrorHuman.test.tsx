import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TFunction } from "i18next";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { CommandError } from "../../platform/invoke";
import { ChannelErrorNotice } from "./ChannelErrorNotice";
import { channelErrorHuman, channelFailureDetail, channelFailureOf } from "./channelErrorHuman";

const t = ((key: string, options?: { defaultValue?: string }) =>
  key === "channel.errorCode.CHANNEL_PROVIDER_QQ_AUTH"
    ? "qq-human"
    : key.startsWith("channel.errorCode.CHANNEL_")
      ? (options?.defaultValue ?? key)
      : `t:${key}`) as unknown as TFunction;

describe("channelErrorHuman", () => {
  it("三张表按同一顺序查：channel.errors → 通用短名 → 完整码", () => {
    expect(channelErrorHuman("CHANNEL_PROVIDER_AUTH_FAILED", t)).toBe(
      "t:channel.errors.authFailed",
    );
    expect(channelErrorHuman("CHANNEL_PROVIDER_SCOPE_MISSING", t)).toBe(
      "t:channel.errorCode.scopeMissing",
    );
    expect(channelErrorHuman("CHANNEL_PROVIDER_QQ_AUTH", t)).toBe("qq-human");
  });

  it("没登记的码原样显示，没有码给通用说明", () => {
    expect(channelErrorHuman("CHANNEL_PROVIDER_FOO", t)).toBe("CHANNEL_PROVIDER_FOO");
    expect(channelErrorHuman(null, t)).toBe("t:channel.errorHuman.unknown");
  });

  it("命令错误拆出码和原文，复制详情两行；普通异常只有原文", () => {
    const failure = channelFailureOf(
      new CommandError({ code: "CHANNEL_SECRET_INVALID", message: "bad shape", retryable: false }),
    );
    expect(failure).toEqual({ code: "CHANNEL_SECRET_INVALID", message: "bad shape" });
    expect(channelFailureDetail(failure)).toBe("CHANNEL_SECRET_INVALID\nbad shape");
    expect(channelFailureDetail(channelFailureOf(new Error("boom")))).toBe("boom");
  });
});

describe("ChannelErrorNotice", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  it("界面只显示人话，原码与英文原文只进剪贴板", async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <ChannelErrorNotice
        failure={{ code: "CHANNEL_PROVIDER_LARK_SINGLE_ACCOUNT", message: "only one lark" }}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("一台电脑只能连一个飞书账号");
    expect(alert).not.toHaveTextContent("CHANNEL_PROVIDER_LARK_SINGLE_ACCOUNT");
    expect(alert).not.toHaveTextContent("only one lark");
    fireEvent.click(screen.getByRole("button", { name: "复制详情" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("CHANNEL_PROVIDER_LARK_SINGLE_ACCOUNT\nonly one lark"),
    );
    expect(await screen.findByText("已复制")).toBeTruthy();
  });
});
