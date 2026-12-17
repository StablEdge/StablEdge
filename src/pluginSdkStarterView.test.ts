/**
 * SDK 的示例卡查看浮层：手写的 StarterViewContext 字段清单要和 bridge schema 的
 * `$defs/starterViewContext` 一致；浏览器 mock 的 `starterView` 按宿主规则校验。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installMockPlugin } from "../plugin/sdk/mock";
import { MOCK_CHAT_ERROR } from "../plugin/sdk/mockChat";
import {
  STARTER_VIEW_APPLY_ACTIONS,
  STARTER_VIEW_CARD_SOURCES,
} from "../plugin/sdk/starterViewTypes";
import { STARTER_VIEW_CONTEXT_KEYS, type StarterViewContext } from "../plugin/sdk/workspace";

const SCHEMA_PATH = "plugin/protocol/v2/workspace-bridge.schema.json";

interface ObjectSchema {
  properties?: Record<string, { enum?: string[] }>;
  required?: string[];
}

function schemaDefs(): Record<string, ObjectSchema> {
  const schema = JSON.parse(readFileSync(resolve(SCHEMA_PATH), "utf8")) as {
    $defs: Record<string, ObjectSchema>;
  };
  return schema.$defs;
}

const CONTEXT: StarterViewContext = {
  card_id: "outline",
  source: "static",
  ref: "tpl-1",
  locale: "zh-CN",
};

describe("StarterViewContext 与 schema 对齐", () => {
  it("字段集合与 $defs/starterViewContext 的 properties、required 一致", () => {
    const definition = schemaDefs().starterViewContext;
    expect(definition, "$defs/starterViewContext").toBeTruthy();
    const keys = [...STARTER_VIEW_CONTEXT_KEYS].sort();
    expect(Object.keys(definition.properties ?? {}).sort()).toEqual(keys);
    expect([...(definition.required ?? [])].sort()).toEqual(keys);
  });

  it("source 与 apply 结果 action 的取值和 schema 的 enum 一致", () => {
    const defs = schemaDefs();
    const sources = defs.starterViewContext?.properties?.source?.enum ?? [];
    const actions = defs.starterViewApplyResult?.properties?.action?.enum ?? [];
    expect([...sources].sort()).toEqual([...STARTER_VIEW_CARD_SOURCES].sort());
    expect([...actions].sort()).toEqual([...STARTER_VIEW_APPLY_ACTIONS].sort());
  });
});

describe("plugin SDK mock: starterView", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function install(options: Parameters<typeof installMockPlugin>[0] = {}) {
    vi.stubGlobal("navigator", { language: "zh-CN" });
    vi.stubGlobal("window", {});
    return installMockPlugin(options);
  }

  it("不在浮层里：context() 为 null，apply() 拒绝", async () => {
    const api = install();
    expect(api.starterView?.context()).toBeNull();
    await expect(api.starterView?.apply()).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.PERMISSION_DENIED,
    });
  });

  it("在浮层里：context() 返回上下文；apply() 交给 onStarterViewApply，缺省按 fill", async () => {
    const seen: StarterViewContext[] = [];
    const api = install({
      starterView: CONTEXT,
      onStarterViewApply: (context) => {
        seen.push(context);
        return { action: "send" };
      },
    });
    expect(api.starterView?.context()).toEqual(CONTEXT);
    await expect(api.starterView?.apply()).resolves.toEqual({ action: "send" });
    expect(seen).toEqual([CONTEXT]);

    const plain = install({ starterView: CONTEXT });
    await expect(plain.starterView?.apply()).resolves.toEqual({ action: "fill" });
  });

  it("apply() 要手势，且每个浮层只认一次", async () => {
    const noGesture = install({ starterView: CONTEXT, userActivated: () => false });
    await expect(noGesture.starterView?.apply()).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.USER_ACTIVATION_REQUIRED,
    });

    const api = install({ starterView: CONTEXT });
    await api.starterView?.apply();
    await expect(api.starterView?.apply()).rejects.toMatchObject({
      code: MOCK_CHAT_ERROR.NOT_ACTIVE,
    });
  });
});
