// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ChatModel } from "../../stores/modelStore";
import { ModelCascader } from "./ModelSelector";

const model: ChatModel = {
  key: "qwen-chat",
  label: "Qwen Chat",
  displayName: "Qwen Chat",
  description: "",
  icon: "qwen",
};

/** 缓存有效期只看目录下发的 promptCacheTtls（P-013），那段 UI 的用例挂在列了档位的模型上。 */
const claude: ChatModel = {
  key: "claude-opus-5-wn",
  label: "Claude Opus 5",
  displayName: "Claude Opus 5",
  description: "",
  icon: "claude",
  promptCacheTtls: ["5m", "1h"],
  promptCacheTtlDefault: "5m",
};

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

describe("ModelCascader refresh", () => {
  it("shows an unselected placeholder instead of the first catalog model", async () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader models={[model, claude]} selectedKey="" onSelectModel={vi.fn()} />,
      );
    });

    expect(host.querySelector("button")?.textContent).toContain("选择模型");
    expect(host.querySelector("button")?.textContent).not.toContain(model.displayName);
  });

  it("悬停模型行名称时可查看完整名称", async () => {
    const longName = "Claude Opus 5 Thinking High Enterprise Dedicated";
    const longNamedModel: ChatModel = {
      ...claude,
      key: "claude-opus-5-thinking-high-enterprise-dedicated",
      displayName: longName,
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader
          models={[longNamedModel]}
          selectedKey={longNamedModel.key}
          onSelectModel={vi.fn()}
        />,
      );
    });
    act(() => host?.querySelector("button")?.click());

    const modelName = Array.from(document.querySelectorAll("span")).find(
      (element) => element.textContent === longName && element.className.includes("truncate"),
    );
    expect(modelName?.getAttribute("title")).toBe(longName);
  });

  it("keeps a refresh action in the model panel", async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined);
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader
          models={[model]}
          selectedKey={model.key}
          onSelectModel={vi.fn()}
          onRefresh={onRefresh}
        />,
      );
    });
    const trigger = host.querySelector("button");
    expect(trigger).toBeTruthy();
    act(() => trigger?.click());

    const refresh = document.querySelector<HTMLButtonElement>('button[aria-label="刷新模型"]');
    expect(refresh).toBeTruthy();
    await act(async () => refresh?.click());

    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it("shows and checks the server default effort without a saved selection", async () => {
    const qwen: ChatModel = {
      key: "qwen3.6-plus",
      label: "Qwen3.6 Plus",
      displayName: "Qwen3.6 Plus",
      defaultThinkingEffortId: "medium",
      thinkingEfforts: [
        { id: "low", display_name: "低" },
        { id: "medium", display_name: "中", is_default: true },
        { id: "high", display_name: "高" },
      ],
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader
          models={[qwen]}
          selectedKey={qwen.key}
          effortByModel={{}}
          onSelectModel={vi.fn()}
        />,
      );
    });

    const trigger = host.querySelector("button");
    expect(trigger?.textContent).toContain("Qwen3.6 Plus · 中");
    act(() => trigger?.click());

    const defaultEffort = Array.from(document.querySelectorAll("span")).find(
      (element) => element.textContent === "中",
    );
    expect(defaultEffort?.parentElement?.querySelector("svg")).toBeTruthy();
  });

  it("shows the shared cache TTL and persists a new selection", async () => {
    const onSelectPromptCacheTtl = vi.fn();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader
          models={[claude]}
          selectedKey={claude.key}
          promptCacheTtl="1h"
          onSelectPromptCacheTtl={onSelectPromptCacheTtl}
          onSelectModel={vi.fn()}
        />,
      );
    });
    act(() => host?.querySelector("button")?.click());

    const fiveMinutes = Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "5 分钟",
    );
    expect(fiveMinutes).toBeTruthy();
    await act(async () => fiveMinutes?.click());

    expect(onSelectPromptCacheTtl).toHaveBeenCalledWith("5m");
  });

  it("细分价格只在悬停浮层里，不占常显行", async () => {
    const priced: ChatModel = {
      ...claude,
      pricing: {
        currency: "CNY",
        price_per_million_input_tokens: "6.50000000",
        price_per_million_output_tokens: "27.00000000",
        price_per_million_thoughts_tokens: "27.00000000",
        price_per_million_cache_creation_input_tokens: "1.10000000",
        price_per_million_cache_read_input_tokens: "1.10000000",
      },
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader models={[priced]} selectedKey={priced.key} onSelectModel={vi.fn()} />,
      );
    });
    act(() => host?.querySelector("button")?.click());

    // 常显只有输入/输出两档，不写悬停说明行（维护者 12-14 代定）；三档细分此刻不该出现在 DOM 里。
    const text = document.body.textContent ?? "";
    expect(text).toContain("输入价格");
    expect(text).toContain("输出价格");
    expect(text).not.toContain("悬停查看更多价格");
    expect(text).not.toContain("缓存写入价格");
    expect(text).not.toContain("缓存读取价格");
    expect(text).not.toContain("思考价格");
  });

  it("三列高度锁死，不随 hover 的模型内容变化", async () => {
    // jsdom 不做布局，量不到像素高度。这里守的是造成抖动的两个结构性成因：
    // 列高由内容决定（`min-h` 只锁下限，实际是 clamp(360px, 内容, 60vh)），
    // 以及第三列的滚动区缺 `min-h-0`——flex 子项的 `min-height:auto` 会让档位多的
    // 模型把整列顶高，而不是在列内滚动。
    const many: ChatModel = {
      key: "gpt-5.6-luna",
      label: "GPT-5.6 Luna",
      displayName: "GPT-5.6 Luna",
      thinkingEfforts: ["low", "medium", "high", "ultra", "max"].map((id) => ({
        id,
        display_name: id,
      })),
    };
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader models={[many, claude]} selectedKey={many.key} onSelectModel={vi.fn()} />,
      );
    });
    act(() => host?.querySelector("button")?.click());

    const columns = Array.from(document.querySelectorAll(".ant-cascader-menu"));
    expect(columns).toHaveLength(3);
    for (const column of columns) {
      expect(column.className).toMatch(/\bh-\[min\(/);
      expect(column.className).not.toMatch(/\bmin-h-\[/);
      expect(column.className).not.toMatch(/\bmax-h-\[/);
    }

    const scroller = columns[2]?.querySelector(".flex-1");
    expect(scroller?.className).toContain("min-h-0");
    expect(scroller?.className).toContain("overflow-y-auto");
  });

  it.each([
    ["目录没给字段", model],
    ["目录给了空数组", { ...claude, promptCacheTtls: [] }],
  ])("%s时只说明无需选择，不给出可点的档位", async (_case, target) => {
    const onSelectPromptCacheTtl = vi.fn();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      root?.render(
        <ModelCascader
          models={[target]}
          selectedKey={target.key}
          promptCacheTtl="1h"
          onSelectPromptCacheTtl={onSelectPromptCacheTtl}
          onSelectModel={vi.fn()}
        />,
      );
    });
    act(() => host?.querySelector("button")?.click());

    const options = Array.from(document.querySelectorAll("button")).filter((button) =>
      ["1 小时", "5 分钟"].includes(button.textContent ?? ""),
    );
    expect(options).toHaveLength(0);
    expect(document.body.textContent).toContain("无需设置有效期");
  });
});
