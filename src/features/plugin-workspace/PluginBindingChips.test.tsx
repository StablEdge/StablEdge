import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

const activationItems = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock("./usePluginActivation", () => ({
  useActivationThreadKey: () => "thread-1",
  usePluginActivationItems: () => activationItems.current,
}));

import { PluginBindingChips } from "./PluginBindingChips";

const plugin = (pluginId: string, name: string) => ({
  pluginId,
  pluginName: name,
  pluginDisplayName: null,
  i18n: null,
  hasIcon: false,
});

describe("PluginBindingChips", () => {
  it("常驻插件不在输入框上方占位，按需接入的照常显示", () => {
    activationItems.current = [
      { plugin: plugin("p.pc", "电脑控制"), mode: "resident", active: true },
      { plugin: plugin("p.ocr", "OCR"), mode: "on_demand", active: true },
    ];
    render(<PluginBindingChips />);

    expect(screen.queryByText("电脑控制")).toBeNull();
    expect(screen.getByText("OCR")).toBeInTheDocument();
  });

  it("只有常驻插件时整行不渲染", () => {
    activationItems.current = [
      { plugin: plugin("p.pc", "电脑控制"), mode: "resident", active: true },
    ];
    const { container } = render(<PluginBindingChips />);
    expect(container).toBeEmptyDOMElement();
  });
});
