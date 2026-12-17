import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import { useModelStore } from "../../stores/modelStore";
import { deleteModel, patchModel } from "./meCoreApi";
import type { MeModel } from "./meCoreTypes";
import { MeModelDetailPage } from "./MeModelDetailPage";

vi.mock("./meCoreApi", () => ({
  deleteModel: vi.fn(async () => {}),
  patchModel: vi.fn(async () => ({})),
}));

const MODEL: MeModel = {
  model_id: "deepseek-chat",
  provider_id: "deepseek",
  display_name: "DeepSeek V3",
  enabled: true,
  config: { context_window: 65536, user_overrides: ["context_window"] },
  revision: "r1",
};

function renderPage(props: Partial<Parameters<typeof MeModelDetailPage>[0]> = {}) {
  return render(
    <MeModelDetailPage
      model={MODEL}
      defaultCurrency="CNY"
      blocked={false}
      onDirty={() => {}}
      onSaved={() => {}}
      onDeleted={() => {}}
      {...props}
    />,
  );
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.mocked(deleteModel).mockClear();
  vi.mocked(patchModel).mockClear();
  useModelStore.setState({ selectedModelKey: "", fallbackModels: [] });
});

describe("模型详情页（P-024）", () => {
  it("上下文和价格一起改时只发一个 PATCH，user_overrides 取并集", async () => {
    const onSaved = vi.fn();
    renderPage({ onSaved });
    const save = screen.getByRole("button", { name: "保存" });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByTestId("me-model-attr-context-input"), {
      target: { value: "128K" },
    });
    fireEvent.change(screen.getByLabelText("输入价"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("输出价"), { target: { value: "8" } });
    fireEvent.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(patchModel).toHaveBeenCalledTimes(1);
    const patch = vi.mocked(patchModel).mock.calls[0][1] as {
      config: Record<string, unknown>;
      pricing: Record<string, unknown>;
    };
    expect(patch.config.context_window).toBe(128_000);
    expect(new Set(patch.config.user_overrides as string[])).toEqual(
      new Set(["context_window", "pricing"]),
    );
    expect(patch.pricing.currency).toBe("CNY");
  });

  it("最大输出没填时灰字显示实际默认值，跟着正在填的窗口变；填了就写进 config（P-040b）", async () => {
    const onSaved = vi.fn();
    renderPage({
      onSaved,
      model: {
        ...MODEL,
        max_output_tokens_source: "context_half",
        effective_max_output_tokens: 32768,
      },
    });
    // 默认值写在输入框占位文字里（Q-615）。
    expect(screen.getByTestId("me-model-attr-output-input").getAttribute("placeholder")).toContain(
      "默认：上下文的一半（约 32K）",
    );
    fireEvent.change(screen.getByTestId("me-model-attr-context-input"), {
      target: { value: "200K" },
    });
    expect(screen.getByTestId("me-model-attr-output-input").getAttribute("placeholder")).toContain(
      "约 100K",
    );
    fireEvent.change(screen.getByTestId("me-model-attr-output-input"), {
      target: { value: "64k" },
    });
    expect(screen.getByTestId("me-model-attr-output-input")).toHaveValue("64k");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const patch = vi.mocked(patchModel).mock.calls[0][1] as { config: Record<string, unknown> };
    expect(patch.config.max_output_tokens).toBe(64_000);
    expect(patch.config.context_window).toBe(200_000);
    expect(new Set(patch.config.user_overrides as string[])).toEqual(
      new Set(["context_window", "max_output_tokens"]),
    );
  });

  it("可以不带 max_tokens 的协议显示「由服务商决定」；超出范围不能保存", () => {
    renderPage({ model: { ...MODEL, max_output_tokens_source: "upstream_default" } });
    expect(screen.getByTestId("me-model-attr-output-input").getAttribute("placeholder")).toContain(
      "默认：由服务商决定",
    );
    fireEvent.change(screen.getByTestId("me-model-attr-output-input"), {
      target: { value: "2m" },
    });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("删除要点两次；默认对话模型和失败切换里的先提醒", async () => {
    useModelStore.setState({
      selectedModelKey: "deepseek-chat",
      fallbackModels: ["deepseek-chat"],
    });
    const onDeleted = vi.fn();
    renderPage({ onDeleted });
    const button = screen.getByTestId("me-model-delete");
    expect(button).toHaveTextContent("删除这个模型");
    expect(button.className).not.toContain("text-danger");
    fireEvent.click(button);
    expect(deleteModel).not.toHaveBeenCalled();
    expect(button).toHaveTextContent("再点一次删除");
    expect(button.className).toContain("text-danger");
    expect(screen.getByText(/默认对话模型/)).toBeInTheDocument();
    expect(screen.getByText(/失败切换顺序/)).toBeInTheDocument();
    fireEvent.click(button);
    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(deleteModel).toHaveBeenCalledWith("deepseek-chat");
  });

  it("不是默认也不在失败切换里时不提醒", () => {
    renderPage();
    fireEvent.click(screen.getByTestId("me-model-delete"));
    expect(screen.queryByText(/默认对话模型/)).toBeNull();
    expect(screen.queryByText(/失败切换顺序/)).toBeNull();
  });
});
