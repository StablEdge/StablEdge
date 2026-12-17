/**
 * 回归：只有"新的安装请求代次"才允许打开选包文件框。
 *
 * 背景 bug：插件页会莫名其妙弹出文件夹。原因是安装请求代次（installRequestKey）
 * 存在能力页外层，而 `PluginManagerSection` 在切换分段时会卸载重挂载；挂载副作用
 * 只判断 `installRequestKey > 0`，于是旧代次被重放，用户什么都没点就被塞了一个
 * 文件选择框。本测试锁住"重挂载不重放、代次自增才触发"。
 */
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginManagerSection } from "./PluginManagerSection";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "zh-CN" },
  }),
}));

const pickFilePath = vi.fn(() => Promise.resolve(null));

vi.mock("./api", () => ({
  listPlugins: vi.fn(() => Promise.resolve([])),
  uninstallPlugin: vi.fn(),
  installPlugin: vi.fn(),
  setPluginEnabled: vi.fn(),
}));
vi.mock("../plugin-workers", () => ({ PluginWorkerManager: () => null }));
vi.mock("../plugin-workspace", () => ({
  usePluginWorkspaceStore: { getState: () => ({ refresh: vi.fn(() => Promise.resolve()) }) },
}));
vi.mock("../../platform/dialog", () => ({
  pickFilePath: (...args: unknown[]) => pickFilePath(...(args as [])),
}));
vi.mock("../../platform/pluginWorkspace", () => ({ previewPluginPackage: vi.fn() }));
vi.mock("../../platform/log", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("./PluginStorageSummary", () => ({ PluginStorageSummary: () => null }));
vi.mock("./PluginIcon", () => ({ PluginIcon: () => null }));

beforeEach(() => {
  pickFilePath.mockClear();
});

describe("PluginManagerSection 安装请求代次", () => {
  it("带着非零代次挂载不会打开文件框", () => {
    render(<PluginManagerSection mode="catalog" installRequestKey={3} />);
    expect(pickFilePath).not.toHaveBeenCalled();
  });

  it("切走再切回（重挂载）不会重放旧代次", () => {
    const first = render(<PluginManagerSection mode="catalog" installRequestKey={1} />);
    first.unmount();
    render(<PluginManagerSection mode="installed" installRequestKey={1} />);
    expect(pickFilePath).not.toHaveBeenCalled();
  });

  it("代次自增才打开文件框，且已装载分段也能触发", () => {
    const view = render(<PluginManagerSection mode="installed" installRequestKey={1} />);
    expect(pickFilePath).not.toHaveBeenCalled();

    view.rerender(<PluginManagerSection mode="installed" installRequestKey={2} />);
    expect(pickFilePath).toHaveBeenCalledOnce();

    // 同一代次的额外重渲染不重复弹框。
    view.rerender(<PluginManagerSection mode="installed" installRequestKey={2} />);
    expect(pickFilePath).toHaveBeenCalledOnce();
  });
});
