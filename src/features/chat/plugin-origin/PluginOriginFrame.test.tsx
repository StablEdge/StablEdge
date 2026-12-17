import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name === undefined ? key : `${key}|${options.name}`,
  }),
}));

vi.mock("../../../platform/pluginWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/pluginWorkspace")>()),
  fetchPluginIconDataUrl: vi.fn(),
}));

import { META_PLUGIN_ORIGIN, META_STARTER_ORIGIN } from "../../../entities/chat/pluginOrigin";
import enUS from "../../../i18n/locales/en-US/chat.json";
import zhCN from "../../../i18n/locales/zh-CN/chat.json";
import { fetchPluginIconDataUrl } from "../../../platform/pluginWorkspace";
import { useChatStore } from "../../../stores/chatStore";
import type { AvailablePluginWorkspace } from "../../plugin-workspace/pluginWorkspaceStore";
import { usePluginWorkspaceStore } from "../../plugin-workspace/pluginWorkspaceStore";
import { PluginOriginFrame } from "./PluginOriginFrame";
import { pluginOriginIdOf, starterOriginNameOf } from "./pluginOriginId";

const TID = "thread-p";
const SEG = "seg-user-p";
const PLUGIN_ID = "acme.meter";
const ORIGIN_KEY = "message.origin.plugin";
const CARD_ORIGIN_KEY = "message.origin.pluginCard";
const STARTER = { pluginId: PLUGIN_ID, pluginName: "发送时的名字", cardId: "digest" };
const ICON_DATA_URL = "data:image/png;base64,AAAA";
const ORIGIN = { pluginId: PLUGIN_ID, runId: "run-1", surfaceKind: "workspace" };
const fetchIcon = vi.mocked(fetchPluginIconDataUrl);

const DEFINITION = {
  pluginId: PLUGIN_ID,
  pluginVersion: "1.0.0",
  pluginName: "Acme Meter",
  pluginDisplayName: null,
  i18n: null,
  hasIcon: true,
} as unknown as AvailablePluginWorkspace;

function seedSegment(metadata: Record<string, unknown>): void {
  useChatStore.setState({
    segmentsByThread: {
      [TID]: [
        {
          id: SEG,
          threadId: TID,
          turnId: "turn-user-p",
          seqNo: 1,
          createdAt: 1,
          role: "user",
          segType: "user",
          content: "hello",
          metadata,
        },
      ],
    },
  });
}

function renderFrame() {
  return render(
    <PluginOriginFrame threadId={TID} segmentId={SEG}>
      <div data-testid="bubble">hello</div>
    </PluginOriginFrame>,
  );
}

describe("PluginOriginFrame", () => {
  const initialAvailable = usePluginWorkspaceStore.getState().available;

  beforeEach(() => {
    fetchIcon.mockReset();
    fetchIcon.mockResolvedValue(null);
    usePluginWorkspaceStore.setState({ available: [DEFINITION] });
  });

  afterEach(() => {
    usePluginWorkspaceStore.setState({ available: initialAvailable });
    useChatStore.setState({ segmentsByThread: {} });
  });

  it("带插件来源时在气泡上方显示插件展示名", () => {
    seedSegment({
      [META_PLUGIN_ORIGIN]: { pluginId: PLUGIN_ID, runId: "run-1", surfaceKind: "workspace" },
    });
    renderFrame();
    const frame = screen.getByTestId("plugin-origin");
    expect(frame.textContent).toContain(`${ORIGIN_KEY}|Acme Meter`);
    expect(screen.getByTestId("bubble")).toBeTruthy();
  });

  it("插件已停用 / 卸载（不在可用列表里）时显示 pluginId", () => {
    usePluginWorkspaceStore.setState({ available: [] });
    seedSegment({ [META_PLUGIN_ORIGIN]: { pluginId: PLUGIN_ID, runId: "run-1" } });
    renderFrame();
    const frame = screen.getByTestId("plugin-origin");
    expect(frame.textContent).toContain(`${ORIGIN_KEY}|${PLUGIN_ID}`);
  });

  it("没有来源时不显示，渲染结构与直接渲染 children 完全一致", () => {
    seedSegment({ chatMode: "agent" });
    const { container } = renderFrame();
    expect(screen.queryByTestId("plugin-origin")).toBeNull();
    const { container: plain } = render(<div data-testid="bubble">hello</div>);
    expect(container.innerHTML).toBe(plain.innerHTML);
  });

  it("来源形状不对（pluginId 缺失或不是字符串）时不显示", () => {
    for (const bad of [{ pluginId: 7 }, { runId: "run-1" }, "acme.meter", null, []]) {
      expect(pluginOriginIdOf(bad)).toBeNull();
    }
    seedSegment({ [META_PLUGIN_ORIGIN]: { pluginId: "" } });
    renderFrame();
    expect(screen.queryByTestId("plugin-origin")).toBeNull();
  });

  it("来源行在名称前显示插件图标，按来源 pluginId 取图", async () => {
    fetchIcon.mockResolvedValue(ICON_DATA_URL);
    seedSegment({ [META_PLUGIN_ORIGIN]: ORIGIN });
    renderFrame();
    const frame = screen.getByTestId("plugin-origin");
    await waitFor(() =>
      expect(frame.querySelector("img")?.getAttribute("src")).toBe(ICON_DATA_URL),
    );
    expect(fetchIcon).toHaveBeenCalledWith(PLUGIN_ID);
    const label = frame.querySelector("img")?.parentElement;
    expect(label?.textContent).toBe(`${ORIGIN_KEY}|Acme Meter`);
  });

  it("图标加载失败时退回通用插件图标，文字照常显示", async () => {
    fetchIcon.mockRejectedValue(new Error("icon broken"));
    seedSegment({ [META_PLUGIN_ORIGIN]: ORIGIN });
    renderFrame();
    const frame = screen.getByTestId("plugin-origin");
    await waitFor(() => expect(fetchIcon).toHaveBeenCalledWith(PLUGIN_ID));
    await Promise.resolve();
    expect(frame.querySelector("img")).toBeNull();
    expect(frame.querySelector("[aria-hidden] svg")).not.toBeNull();
    expect(frame.textContent).toContain(`${ORIGIN_KEY}|Acme Meter`);
  });

  it("插件没声明图标或已停用 / 卸载时不取图，直接用通用插件图标", () => {
    for (const available of [[{ ...DEFINITION, hasIcon: false }], []]) {
      usePluginWorkspaceStore.setState({ available });
      seedSegment({ [META_PLUGIN_ORIGIN]: ORIGIN });
      const { unmount } = renderFrame();
      const frame = screen.getByTestId("plugin-origin");
      expect(frame.querySelector("img")).toBeNull();
      expect(frame.querySelector("[aria-hidden] svg")).not.toBeNull();
      unmount();
    }
    expect(fetchIcon).not.toHaveBeenCalled();
  });

  it("点示例卡发出的消息标「来自插件」，名字按当前列表，插件不在了用发送时记下的", () => {
    seedSegment({ [META_STARTER_ORIGIN]: STARTER });
    const { unmount } = renderFrame();
    expect(screen.getByTestId("plugin-origin").textContent).toContain(
      `${CARD_ORIGIN_KEY}|Acme Meter`,
    );
    unmount();

    usePluginWorkspaceStore.setState({ available: [] });
    renderFrame();
    expect(screen.getByTestId("plugin-origin").textContent).toContain(
      `${CARD_ORIGIN_KEY}|${STARTER.pluginName}`,
    );
  });

  it("两种来源都在时按插件发起显示；示例卡来源形状不对时不显示", () => {
    seedSegment({ [META_PLUGIN_ORIGIN]: ORIGIN, [META_STARTER_ORIGIN]: STARTER });
    const { unmount } = renderFrame();
    expect(screen.getByTestId("plugin-origin").textContent).toContain(`${ORIGIN_KEY}|Acme Meter`);
    unmount();

    expect(starterOriginNameOf({ pluginName: 3 })).toBeNull();
    seedSegment({ [META_STARTER_ORIGIN]: { pluginName: "x" } });
    renderFrame();
    expect(screen.queryByTestId("plugin-origin")).toBeNull();
  });

  it("zh-CN / en-US 文案带 {{name}} 插值", () => {
    expect(zhCN[ORIGIN_KEY]).toBe("由插件「{{name}}」发起");
    expect(enUS[ORIGIN_KEY]).toBe("Sent by plugin “{{name}}”");
    expect(zhCN[CARD_ORIGIN_KEY]).toBe("来自插件「{{name}}」");
    expect(enUS[CARD_ORIGIN_KEY]).toBe("From plugin “{{name}}”");
  });
});
