/**
 * `starter_view.apply` 的执行：只认会话绑定的那张卡（页面指定不了别的），每个浮层只执行一次；
 * 卡片消失、过期或插件停用时不执行；执行走点卡片同一个入口。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginStarterCard } from "../../../../generated/commands";
import { PLUGIN_WORKSPACE_ERROR as ERROR } from "../../../../generated/pluginWorkspaceProtocol";
import { starterCard } from "../pluginCardTestFixtures";
import type { PluginCardClickDeps } from "../pluginCardActions";
import { applyStarterView, findBoundCard, type StarterViewApplyDeps } from "./starterViewApply";
import { bindStarterViewInstance, resetStarterViewStore } from "./starterViewStore";

const click = vi.hoisted(() => vi.fn());
vi.mock("../pluginCardActions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../pluginCardActions")>()),
  handlePluginCardClick: click,
}));

const PLUGIN = "com.example.demo";
const INSTANCE = "view-inst";
const NOW = 1_000_000;

const VIEW = { label: null, iconUrl: null, size: { width: 420, height: 520 } };
const bound = starterCard({
  pluginId: PLUGIN,
  cardId: "outline",
  action: "send",
  canSend: true,
  view: VIEW,
} as Partial<PluginStarterCard>);
const other = starterCard({ pluginId: PLUGIN, cardId: "other", action: "fill", view: VIEW });

function deps(cards: readonly PluginStarterCard[], enabled = true): StarterViewApplyDeps {
  const clickDeps: PluginCardClickDeps = { threadId: "t-1", onPick: vi.fn(), onSend: vi.fn() };
  return {
    cards: () => cards,
    clickDeps: () => clickDeps,
    isPluginEnabled: vi.fn().mockResolvedValue(enabled),
    now: () => NOW,
  };
}

beforeEach(() => {
  click.mockReset();
  resetStarterViewStore();
  bindStarterViewInstance(INSTANCE, { pluginId: PLUGIN, cardId: "outline", source: "static" });
});

describe("applyStarterView", () => {
  it("执行会话绑定的那张卡，用列表里最新的版本，返回实际动作", async () => {
    const latest = { ...bound, prompt: "最新的正文" };
    const input = deps([other, latest]);

    await expect(applyStarterView(INSTANCE, input)).resolves.toEqual({ action: "send" });
    expect(click).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledWith(latest, input.clickDeps());
  });

  it("同一个浮层只执行一次，第二次拒绝", async () => {
    const input = deps([bound]);
    await applyStarterView(INSTANCE, input);
    await expect(applyStarterView(INSTANCE, input)).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("卡片已从列表消失：不执行，报 CARD_NOT_FOUND", async () => {
    await expect(applyStarterView(INSTANCE, deps([other]))).rejects.toMatchObject({
      code: ERROR.PLUGIN_STARTER_VIEW_CARD_NOT_FOUND,
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("卡片已过期：不执行，报 CARD_NOT_FOUND", async () => {
    const expired = { ...bound, expiresAt: NOW };
    await expect(applyStarterView(INSTANCE, deps([expired]))).rejects.toMatchObject({
      code: ERROR.PLUGIN_STARTER_VIEW_CARD_NOT_FOUND,
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("插件已停用：不执行，报 PLUGIN_DISABLED", async () => {
    await expect(applyStarterView(INSTANCE, deps([bound], false))).rejects.toMatchObject({
      code: ERROR.PLUGIN_STARTER_VIEW_PLUGIN_DISABLED,
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("刷新后卡上已没有 view：不执行，报 NOT_DECLARED", async () => {
    const undeclared = { ...bound, view: null };
    await expect(applyStarterView(INSTANCE, deps([undeclared]))).rejects.toMatchObject({
      code: ERROR.PLUGIN_STARTER_VIEW_NOT_DECLARED,
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("只看当前列表：开浮层时在、现在不在了就不执行", async () => {
    let cards: readonly PluginStarterCard[] = [bound];
    const input = { ...deps([]), cards: () => cards };
    cards = [other];
    await expect(applyStarterView(INSTANCE, input)).rejects.toMatchObject({
      code: ERROR.PLUGIN_STARTER_VIEW_CARD_NOT_FOUND,
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("跨一次失败也只认一次：复核失败后卡又回来了也不再执行", async () => {
    await expect(applyStarterView(INSTANCE, deps([]))).rejects.toMatchObject({
      code: ERROR.PLUGIN_STARTER_VIEW_CARD_NOT_FOUND,
    });
    await expect(applyStarterView(INSTANCE, deps([bound]))).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(click).not.toHaveBeenCalled();
  });

  it("会话没绑定（已回收）时不执行", async () => {
    await expect(applyStarterView("unknown", deps([bound]))).rejects.toMatchObject({
      code: ERROR.PLUGIN_WORKSPACE_NOT_ACTIVE,
    });
    expect(click).not.toHaveBeenCalled();
  });
});

describe("findBoundCard", () => {
  it("按插件、卡片 id 和来源三项匹配：同 id 的动态卡不算", () => {
    const binding = { pluginId: PLUGIN, cardId: "outline", source: "static" } as const;
    const dynamic = { ...bound, source: "dynamic" as const };
    const otherPlugin = { ...bound, pluginId: "com.example.other" };
    expect(findBoundCard(binding, [dynamic, otherPlugin, other], NOW)).toBeNull();
    expect(findBoundCard(binding, [dynamic, bound], NOW)).toBe(bound);
  });
});
