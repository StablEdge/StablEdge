import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { ME_RESOURCE_STATUS, type MeProvider } from "./meCoreTypes";
import { MeProviderCard, providerHostText } from "./MeProviderCard";

function provider(over: Partial<MeProvider> = {}): MeProvider {
  return {
    id: "qwen",
    type: "openai_compatible",
    name: "通义千问",
    enabled: true,
    status: ME_RESOURCE_STATUS.OK,
    last_error: null,
    key_count: 1,
    enabled_key_count: 1,
    model_count: 7,
    config: {},
    effective_origin: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    revision: "r1",
    ...over,
  };
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("MeProviderCard", () => {
  it("一行：名字和模型数，不写域名和 Key 数；正常启用不写状态（12-17 Q-614）", () => {
    render(<MeProviderCard provider={provider()} name="通义千问" logo={null} onOpen={() => {}} />);
    const row = screen.getByTestId("me-provider-card-qwen");
    expect(row).toHaveClass("items-center");
    expect(row.textContent).toBe("通义千问7 个模型");
    expect(screen.queryByText("dashscope.aliyuncs.com")).not.toBeInTheDocument();
  });

  it("停用：灰点加「已停用」", () => {
    render(
      <MeProviderCard
        provider={provider({ enabled: false })}
        name="通义千问"
        logo={null}
        onOpen={() => {}}
      />,
    );
    const status = screen.getByText("已停用").closest("[data-tone]");
    expect(status).toHaveAttribute("data-tone", "muted");
  });

  it("出错时红点加灰字，点卡片打开详情", () => {
    const onOpen = vi.fn();
    render(
      <MeProviderCard
        provider={provider({ status: ME_RESOURCE_STATUS.ERROR })}
        name="通义千问"
        logo={null}
        onOpen={onOpen}
      />,
    );
    const status = screen.getByText("异常").closest("[data-tone]");
    expect(status).toHaveAttribute("data-tone", "error");
    expect(status).toHaveClass("text-fg-secondary");
    fireEvent.click(screen.getByTestId("me-provider-card-qwen"));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("英文界面数量按单复数写（P-026）", async () => {
    await initI18n("en-US");
    try {
      const { rerender } = render(
        <MeProviderCard
          provider={provider({ model_count: 1 })}
          name="Qwen"
          logo={null}
          onOpen={() => {}}
        />,
      );
      expect(screen.getByText("1 model")).toBeInTheDocument();
      rerender(
        <MeProviderCard
          provider={provider({ model_count: 2 })}
          name="Qwen"
          logo={null}
          onOpen={() => {}}
        />,
      );
      expect(screen.getByText("2 models")).toBeInTheDocument();
    } finally {
      await initI18n("zh-CN");
    }
  });

  it("本机地址写成「本机 · 端口」", () => {
    const t = (key: string) => (key === "meCore.cfg.local" ? "本机" : key);
    expect(providerHostText(t, "http://127.0.0.1:11434/v1")).toBe("本机 · 11434");
    expect(providerHostText(t, null)).toBeNull();
  });
});
