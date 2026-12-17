// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ChatModel } from "../../stores/modelStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_CHAT_MODEL_PICKER_EXPAND } from "../Layout/layoutPrefs";
import { ModelCascader, type ModelCascaderProps } from "./ModelCascader";

const efforts = [
  { id: "low", display_name: "低" },
  { id: "high", display_name: "高" },
];
const claude: ChatModel = {
  key: "claude-opus-5-wn",
  label: "Claude Opus 5",
  displayName: "Claude Opus 5",
  thinkingEfforts: efforts,
  brand: { id: "claude", name: "Claude" },
};
const claudeSonnet: ChatModel = {
  key: "claude-sonnet-5",
  label: "Claude Sonnet 5",
  displayName: "Claude Sonnet 5",
  thinkingEfforts: efforts,
  brand: { id: "claude", name: "Claude" },
};
const qwen: ChatModel = {
  key: "qwen3.6-plus",
  label: "Qwen3.6 Plus",
  displayName: "Qwen3.6 Plus",
  thinkingEfforts: [{ id: "medium", display_name: "中" }],
  brand: { id: "qwen", name: "Qwen" },
};
const models = [claude, claudeSonnet, qwen];

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

// 本文件测 Q356 的「悬停只预览、点了才固定」，即点击展开模式；悬停展开见 ModelCascader.expand.test.tsx。
beforeEach(() => {
  useUiPreferences.setState({ values: { [PREF_KEY_CHAT_MODEL_PICKER_EXPAND]: "click" } });
});

afterEach(() => {
  useUiPreferences.setState({ values: {} });
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function openCascader(props: Partial<ModelCascaderProps> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <ModelCascader
        models={models}
        selectedKey={claude.key}
        effortByModel={{ [claude.key]: "high" }}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
        {...props}
      />,
    );
  });
  act(() =>
    host?.querySelector<HTMLButtonElement>("[data-testid=model-cascader-trigger]")?.click(),
  );
}

const panel = () => document.querySelector("[data-testid=model-cascader-panel]");
const rows = (kind: "company" | "model") =>
  Array.from(document.querySelectorAll<HTMLElement>(`[data-cascader-row=${kind}]`));
const rowByText = (kind: "company" | "model", text: string) =>
  rows(kind).find((row) => row.textContent?.includes(text));
const modelNames = () => rows("model").map((row) => row.textContent ?? "");
const detail = () => document.querySelector<HTMLElement>("[data-testid=model-cascader-detail]");
const effortRow = (label: string) =>
  Array.from(detail()?.querySelectorAll<HTMLElement>("div.cursor-pointer") ?? []).find(
    (row) => row.textContent === label,
  );
const isSelected = (el: Element | null | undefined) =>
  el?.className.includes("bg-chat-selected") ?? false;

function hover(el: Element | null | undefined) {
  if (!el) throw new Error("hover target missing");
  act(() => {
    el.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
}

describe("ModelCascader 选中项与悬停预览（点击展开）", () => {
  it("打开时三列选中项都有选中底色，第二列当前模型带勾", async () => {
    await openCascader();
    // 第一列只有当前模型所在厂商（排在首位的 Anthropic 一组）铺选中底色，并带归属小圆点。
    const picked = rows("company").filter((row) => isSelected(row));
    expect(picked).toEqual([rows("company")[0]]);
    expect(picked[0]?.querySelector(".bg-chat-selected-fg")).toBeTruthy();
    expect(modelNames().some((name) => name.includes("Claude Sonnet 5"))).toBe(true);

    const current = rowByText("model", "Claude Opus 5");
    expect(isSelected(current)).toBe(true);
    expect(current?.querySelector("svg.text-chat-selected-fg")).toBeTruthy();
    expect(isSelected(rowByText("model", "Claude Sonnet 5"))).toBe(false);

    expect(isSelected(effortRow("高"))).toBe(true);
    expect(isSelected(effortRow("低"))).toBe(false);
  });

  it("悬停别家只是预览，进入第二列空白处后退回选中厂商", async () => {
    await openCascader();
    const qwenCompany = rows("company").find((row) => !isSelected(row));
    hover(qwenCompany);
    expect(modelNames()).toEqual([expect.stringContaining("Qwen3.6 Plus")]);
    expect(qwenCompany?.className).toContain("bg-chat-block");
    expect(isSelected(qwenCompany)).toBe(false);

    // 在预览厂商的模型行之间移动不清预览。
    hover(rowByText("model", "Qwen3.6 Plus"));
    expect(modelNames()).toEqual([expect.stringContaining("Qwen3.6 Plus")]);

    hover(document.querySelector("[data-testid=model-cascader-models]"));
    expect(modelNames().some((name) => name.includes("Claude Opus 5"))).toBe(true);
    expect(modelNames().some((name) => name.includes("Qwen"))).toBe(false);
  });

  it("悬停别的模型预览详情，进入第三列后退回当前模型", async () => {
    await openCascader();
    hover(rowByText("model", "Claude Sonnet 5"));
    expect(detail()?.textContent).toContain("Claude Sonnet 5");
    expect(isSelected(effortRow("高"))).toBe(false);

    hover(detail());
    expect(detail()?.textContent).toContain("Claude Opus 5");
    expect(isSelected(effortRow("高"))).toBe(true);
  });

  it("鼠标离开面板后全部预览作废", async () => {
    await openCascader();
    hover(rows("company").find((row) => !isSelected(row)));
    expect(modelNames().some((name) => name.includes("Qwen"))).toBe(true);
    act(() => {
      panel()?.dispatchEvent(
        new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(modelNames().some((name) => name.includes("Claude Opus 5"))).toBe(true);
  });

  it("点击厂商后第二列固定显示这家，当前模型不变", async () => {
    const onSelectModel = vi.fn();
    await openCascader({ onSelectModel });
    const qwenCompany = rows("company").find((row) => !isSelected(row));
    act(() => qwenCompany?.click());
    expect(isSelected(qwenCompany)).toBe(true);
    expect(rows("company").filter((row) => isSelected(row))).toHaveLength(1);

    hover(document.querySelector("[data-testid=model-cascader-models]"));
    expect(modelNames()).toEqual([expect.stringContaining("Qwen3.6 Plus")]);
    expect(isSelected(rowByText("model", "Qwen3.6 Plus"))).toBe(false);
    expect(detail()?.textContent).toContain("Claude Opus 5");
    expect(onSelectModel).not.toHaveBeenCalled();
    expect(host?.querySelector("button")?.textContent).toContain("Claude Opus 5");
  });

  it("接了强度回调时，点模型立即切换且面板保持打开", async () => {
    const onSelectModel = vi.fn();
    await openCascader({ onSelectModel });
    act(() => rowByText("model", "Claude Sonnet 5")?.click());
    expect(onSelectModel).toHaveBeenCalledWith(claudeSonnet.key);
    expect(panel()?.getAttribute("data-overlay-phase")).toBe("in");
    expect(host?.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("没接强度回调时，点模型后面板照旧关闭", async () => {
    const onSelectModel = vi.fn();
    await openCascader({ onSelectModel, onSelectEffort: undefined });
    act(() => rowByText("model", "Claude Sonnet 5")?.click());
    expect(onSelectModel).toHaveBeenCalledWith(claudeSonnet.key);
    expect(host?.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("点强度后切换并关闭面板", async () => {
    const onSelectEffort = vi.fn();
    await openCascader({ onSelectEffort });
    act(() => effortRow("低")?.click());
    expect(onSelectEffort).toHaveBeenCalledWith(claude.key, "low");
    expect(host?.querySelector("button")?.getAttribute("aria-expanded")).toBe("false");
  });
});
