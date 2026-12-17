/**
 * 查看浮层：会话随浮层开关、同一时间只有一个；标题行在所有状态下都在；超时与 open 报错显示
 * 加载失败与重试；崩溃停止显示；×、Esc、点外面、页面 `ui.close`、apply 之后都会关。
 * 插件页面换成替身，直接拿它收到的 handler 模拟页面请求。
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  close: vi.fn(),
  click: vi.fn(),
  host: { current: null as null | Record<string, unknown> },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../../../../platform/pluginStarterView", () => ({
  openPluginStarterView: mocks.open,
  closePluginStarterView: mocks.close,
}));
// 插件启用中；manifest 留空，定义查不到（Worker 方法本就不在这里测）。
vi.mock("../../../../platform/pluginWorkspace", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../platform/pluginWorkspace")>()),
  listPluginRecords: vi
    .fn()
    .mockResolvedValue([{ plugin_id: "com.example.demo", status: "enabled", manifest: {} }]),
}));
vi.mock("../../../plugin-workspace/pluginWorkspaceLabels", () => ({
  loadPluginMessages: vi.fn().mockResolvedValue({ locale: "zh-CN", messages: {} }),
}));
vi.mock("../../../plugin-workspace/surface/PluginSurfaceHost", () => ({
  PluginSurfaceHost: (props: Record<string, unknown>) => {
    mocks.host.current = props;
    return <div data-testid="surface-host" />;
  },
}));
vi.mock("../pluginCardActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pluginCardActions")>()),
  handlePluginCardClick: mocks.click,
}));

import type { PluginStarterCard } from "../../../../generated/commands";
import {
  PLUGIN_WORKSPACE_ERROR as ERROR,
  PLUGIN_WORKSPACE_METHOD as METHOD,
} from "../../../../generated/pluginWorkspaceProtocol";
import type { PluginSurfaceRequestHandler } from "../../../plugin-workspace/surface/pluginSurfaceTypes";
import { starterCard } from "../pluginCardTestFixtures";
import { STARTER_VIEW_READY_TIMEOUT_MS, STARTER_VIEW_TEST_ID } from "./starterViewConstants";
import { StarterViewPopover } from "./StarterViewPopover";
import { openStarterView, resetStarterViewStore } from "./starterViewStore";

const PLUGIN = "com.example.demo";
const VIEW = { label: null, iconUrl: null, size: { width: 420, height: 520 } };

function viewCard(cardId: string): PluginStarterCard {
  return starterCard({
    pluginId: PLUGIN,
    pluginName: "示例插件",
    cardId,
    label: `卡片 ${cardId}`,
    view: VIEW,
  } as Partial<PluginStarterCard>);
}

function session(instanceId: string) {
  return {
    pluginId: PLUGIN,
    workspaceId: "preview",
    instanceId,
    url: "http://127.0.0.1:17641/secure/plugin-ui/token/index.html",
    nonce: "nonce",
    bridgeVersion: "1.0",
    title: "Preview",
    initialContext: { card_id: "a", source: "static", ref: null, locale: "zh-CN" },
  };
}

const CARD_A = viewCard("a");
const CARD_B = viewCard("b");

function setup(cards: readonly PluginStarterCard[] = [CARD_A, CARD_B]) {
  const clickDeps = { threadId: "t-1", onPick: vi.fn() };
  const utils = render(
    <div>
      <div data-testid="anchor">
        <button type="button" data-testid="trigger-a" />
        <button type="button" data-testid="trigger-b" />
      </div>
      <button type="button" data-testid="outside" />
      <StarterViewPopover cards={cards} clickDeps={clickDeps} />
    </div>,
  );
  const openFor = (card: PluginStarterCard, trigger: string) =>
    act(() =>
      openStarterView({
        slotId: `plugin:${card.pluginId}:${card.cardId}`,
        card,
        anchor: screen.getByTestId("anchor"),
        trigger: screen.getByTestId(trigger),
      }),
    );
  return { ...utils, clickDeps, openFor };
}

function bridge(method: string, params: Record<string, unknown> = {}, instanceId = "inst-a") {
  const handler = mocks.host.current?.handler as PluginSurfaceRequestHandler;
  return handler({
    envelope: {
      protocol_version: "1.0",
      instance_id: instanceId,
      nonce: "nonce",
      request_id: `req-${method}-${Math.random()}`,
      method,
      params,
    },
    context: {
      pluginId: PLUGIN,
      workspaceId: "preview",
      instanceId,
      surfaceKind: "starter_view",
    },
  } as Parameters<PluginSurfaceRequestHandler>[0]);
}

const popover = () => screen.queryByTestId(STARTER_VIEW_TEST_ID.POPOVER);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.host.current = null;
  resetStarterViewStore();
  mocks.open.mockImplementation(({ cardId }: { cardId: string }) =>
    Promise.resolve(session(`inst-${cardId}`)),
  );
  mocks.close.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("StarterViewPopover", () => {
  it("打开即按卡片签发会话；标题行带插件名与卡片文案，加载中直到页面 ready", async () => {
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");

    expect(mocks.open).toHaveBeenCalledWith({ pluginId: PLUGIN, cardId: "a", source: "static" });
    expect(screen.getByText("示例插件")).toBeTruthy();
    expect(screen.getByText("卡片 a")).toBeTruthy();
    expect(screen.getByTestId(STARTER_VIEW_TEST_ID.LOADING)).toBeTruthy();

    await screen.findByTestId("surface-host");
    expect(mocks.host.current?.initialContext).toEqual({
      starter_view: session("inst-a").initialContext,
    });
    await act(() => bridge(METHOD.BRIDGE_READY));
    expect(screen.queryByTestId(STARTER_VIEW_TEST_ID.LOADING)).toBeNull();
    expect(screen.getByText("卡片 a")).toBeTruthy();
  });

  it("× 关浮层、回收会话，焦点回到查看按钮", async () => {
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");
    await screen.findByTestId("surface-host");

    fireEvent.click(screen.getByTestId(STARTER_VIEW_TEST_ID.CLOSE));
    expect(popover()).toBeNull();
    expect(mocks.close).toHaveBeenCalledWith("inst-a");
    expect(document.activeElement).toBe(screen.getByTestId("trigger-a"));
  });

  it("同一时间只有一个：开另一张卡先回收当前会话", async () => {
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");
    await screen.findByTestId("surface-host");
    openFor(CARD_B, "trigger-b");

    expect(mocks.close).toHaveBeenCalledWith("inst-a");
    expect(screen.getAllByTestId(STARTER_VIEW_TEST_ID.POPOVER)).toHaveLength(1);
    expect(screen.getByText("卡片 b")).toBeTruthy();
    await waitFor(() => expect(mocks.open).toHaveBeenCalledTimes(2));
  });

  it("Esc 与点外面都会关", async () => {
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(popover()).toBeNull();

    openFor(CARD_A, "trigger-a");
    fireEvent.pointerDown(screen.getByTestId(STARTER_VIEW_TEST_ID.CLOSE));
    expect(popover()).not.toBeNull();
    fireEvent.pointerDown(screen.getByTestId("outside"));
    expect(popover()).toBeNull();
  });

  it("open 报错：浮层里显示加载失败，标题行还在；重试换一条新会话", async () => {
    mocks.open.mockRejectedValueOnce(new Error("card gone"));
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");

    await screen.findByTestId(STARTER_VIEW_TEST_ID.FAILED);
    expect(screen.getByText("卡片 a")).toBeTruthy();
    fireEvent.click(screen.getByTestId(STARTER_VIEW_TEST_ID.RETRY));
    await screen.findByTestId("surface-host");
    expect(mocks.open).toHaveBeenCalledTimes(2);
  });

  it("8 秒内没收到 bridge.ready：显示加载失败", async () => {
    vi.useFakeTimers();
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(STARTER_VIEW_READY_TIMEOUT_MS);
    });
    expect(screen.getByTestId(STARTER_VIEW_TEST_ID.FAILED)).toBeTruthy();
    expect(screen.getByText("卡片 a")).toBeTruthy();
  });

  it("页面崩溃：停止显示页面，标题行还在", async () => {
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");
    await screen.findByTestId("surface-host");

    act(() => (mocks.host.current?.onCrash as (message: string) => void)("boom"));
    expect(screen.getByTestId(STARTER_VIEW_TEST_ID.CRASHED)).toBeTruthy();
    expect(screen.queryByTestId("surface-host")).toBeNull();
    expect(screen.getByText("示例插件")).toBeTruthy();
  });

  it("页面调 ui.close：先应答再关", async () => {
    const { openFor } = setup();
    openFor(CARD_A, "trigger-a");
    await screen.findByTestId("surface-host");

    await expect(bridge(METHOD.UI_CLOSE)).resolves.toBeNull();
    await waitFor(() => expect(popover()).toBeNull());
    expect(mocks.close).toHaveBeenCalledWith("inst-a");
  });

  it("apply：执行绑定的那张卡（页面带的 card_id 不算），执行完关浮层，第二次拒绝", async () => {
    const { openFor, clickDeps } = setup();
    openFor(CARD_A, "trigger-a");
    await screen.findByTestId("surface-host");
    const handler = mocks.host.current?.handler;

    const params = { user_activated: true, card_id: "b" };
    await expect(bridge(METHOD.STARTER_VIEW_APPLY, params)).resolves.toEqual({ action: "fill" });
    expect(mocks.click).toHaveBeenCalledTimes(1);
    expect(mocks.click).toHaveBeenCalledWith(CARD_A, clickDeps);
    await waitFor(() => expect(popover()).toBeNull());

    mocks.host.current = { handler };
    await expect(bridge(METHOD.STARTER_VIEW_APPLY, params)).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(mocks.click).toHaveBeenCalledTimes(1);
  });

  it("apply 时卡片已不在列表里：不执行、报 CARD_NOT_FOUND，并关浮层", async () => {
    const { openFor } = setup([CARD_B]);
    openFor(CARD_A, "trigger-a");
    await screen.findByTestId("surface-host");

    await expect(bridge(METHOD.STARTER_VIEW_APPLY, { user_activated: true })).rejects.toMatchObject(
      { code: ERROR.PLUGIN_STARTER_VIEW_CARD_NOT_FOUND },
    );
    expect(mocks.click).not.toHaveBeenCalled();
    await waitFor(() => expect(popover()).toBeNull());
  });
});
