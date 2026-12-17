import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useModelStore } from "../../../../stores/modelStore";
import { usePromptCacheTtlStore } from "../../../../stores/promptCacheTtlStore";
import { TaskModelControl } from "./TaskModelControl";

const captured: Array<Record<string, unknown>> = [];

vi.mock("../../../../components/Chat/ModelSelector", () => ({
  ModelCascader: (props: Record<string, unknown>) => {
    captured.push(props);
    return <button>{String(props.selectedKey)}</button>;
  },
}));

const lastProps = () => captured[captured.length - 1];

beforeEach(() => {
  captured.length = 0;
  // 清单已有两条 + 有效期已加载：两个懒加载 effect 都不该再打请求，本文件也就不碰网络。
  useModelStore.setState({
    models: [
      { key: "claude-sonnet", label: "Sonnet", displayName: "Sonnet" },
      { key: "qwen-chat", label: "Qwen", displayName: "Qwen" },
    ],
    loading: false,
    loadModels: vi.fn(),
  });
  usePromptCacheTtlStore.setState({
    value: "1h",
    loaded: true,
    saving: false,
    load: vi.fn(),
  });
});

describe("TaskModelControl", () => {
  it("接齐刷新回调，否则面板里那颗按钮是永久禁用的死控件", () => {
    render(<TaskModelControl selectedKey="claude-sonnet" onSelectModel={vi.fn()} />);
    // `ModelCascader` 对 `onRefresh` 缺席的反应是把按钮 disabled 掉，不报错也不留痕——
    // 任务侧三个入口都曾这样漏掉，所以这里盯住的是"传了"而不是渲染结果。
    expect(lastProps().onRefresh).toBe(useModelStore.getState().loadModels);
    expect(lastProps().refreshing).toBe(false);
  });

  it("缓存有效期只在经 sidecar 的链路上露出", () => {
    render(<TaskModelControl selectedKey="claude-sonnet" promptCache onSelectModel={vi.fn()} />);
    expect(lastProps().promptCacheTtl).toBe("1h");
    expect(typeof lastProps().onSelectPromptCacheTtl).toBe("function");

    // 纯 llm 节点每次都是一次性无状态调用，没有可复用的缓存前缀：给它摆这个开关等于让用户
    // 以为改了这个节点，实际改的是全局设置。
    render(<TaskModelControl selectedKey="claude-sonnet" onSelectModel={vi.fn()} />);
    expect(lastProps().promptCacheTtl).toBeUndefined();
    expect(lastProps().onSelectPromptCacheTtl).toBeUndefined();
  });

  it("两种落位给出的触发器形态不同", () => {
    render(<TaskModelControl selectedKey="claude-sonnet" onSelectModel={vi.fn()} />);
    expect(lastProps().triggerVariant).toBe("field");
    expect(lastProps().placement).toBe("down");

    render(
      <TaskModelControl variant="composer" selectedKey="claude-sonnet" onSelectModel={vi.fn()} />,
    );
    expect(lastProps().triggerVariant).toBe("pill");
    // 输入框里的胶囊不能被撑成整行，所以这一档不带 `w-full`。
    expect(lastProps().triggerClassName).toBeUndefined();
    expect(lastProps().compact).toBe(true);
  });
});
