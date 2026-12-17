// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../i18n";
import type { ChatModel } from "../../stores/modelStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { PREF_KEY_CHAT_MODEL_PICKER_EXPAND } from "../Layout/layoutPrefs";
import { ModelCascader } from "./ModelCascader";
import { CASCADER_AIM_DELAY_MS, isAimingAtSubmenu } from "./useCascaderExpand";

const claude: ChatModel = {
  key: "claude-opus-5-wn",
  label: "Claude Opus 5",
  displayName: "Claude Opus 5",
  brand: { id: "claude", name: "Claude" },
};
const qwen: ChatModel = {
  key: "qwen3.6-plus",
  label: "Qwen3.6 Plus",
  displayName: "Qwen3.6 Plus",
  brand: { id: "qwen", name: "Qwen" },
};
const deepseek: ChatModel = {
  key: "deepseek-v4",
  label: "DeepSeek V4",
  displayName: "DeepSeek V4",
  brand: { id: "deepseek", name: "DeepSeek" },
};
const models = [claude, qwen, deepseek];

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => {
  vi.useRealTimers();
  useUiPreferences.setState({ values: {} });
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

async function openCascader() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <ModelCascader
        models={models}
        selectedKey={claude.key}
        onSelectModel={vi.fn()}
        onSelectEffort={vi.fn()}
      />,
    );
  });
  act(() =>
    host?.querySelector<HTMLButtonElement>("[data-testid=model-cascader-trigger]")?.click(),
  );
}

const companyRows = () =>
  Array.from(document.querySelectorAll<HTMLElement>("[data-cascader-row=company]"));
const companyRow = (text: string) => companyRows().find((row) => row.textContent?.includes(text));
const modelsColumn = () =>
  document.querySelector<HTMLElement>("[data-testid=model-cascader-models]");
const modelNames = () =>
  Array.from(document.querySelectorAll("[data-cascader-row=model]")).map(
    (r) => r.textContent ?? "",
  );
const toggle = () =>
  document.querySelector<HTMLButtonElement>("[data-testid=model-cascader-expand-toggle]");
const shows = (name: string) => modelNames().some((n) => n.includes(name));

function fire(el: Element | null | undefined, type: string, init: MouseEventInit = {}) {
  if (!el) throw new Error(`${type} target missing`);
  act(() => {
    el.dispatchEvent(new MouseEvent(type, { bubbles: true, ...init }));
  });
}

/** 第二列左边缘放在 x=200、高 0～400；jsdom 默认全 0，相当于「指针已在第二列右侧」。 */
function placeModelsColumn() {
  const col = modelsColumn();
  if (!col) throw new Error("models column missing");
  col.getBoundingClientRect = () =>
    ({
      left: 200,
      right: 400,
      top: 0,
      bottom: 400,
      width: 200,
      height: 400,
      x: 200,
      y: 0,
    }) as DOMRect;
}

/** 指针在第一列里斜着往右下走，最后进入 `text` 那一行。 */
function slideTowardModels(text: string) {
  const row = companyRow(text);
  fire(companyRows()[0], "mousemove", { clientX: 40, clientY: 10 });
  fire(companyRows()[0], "mousemove", { clientX: 80, clientY: 30 });
  fire(row, "mouseover", { clientX: 120, clientY: 50 });
  return row;
}

describe("isAimingAtSubmenu", () => {
  const edge = { left: 200, top: 0, bottom: 400 };
  it("斜着朝第二列去算瞄准", () => {
    expect(isAimingAtSubmenu({ x: 40, y: 10 }, { x: 120, y: 50 }, edge)).toBe(true);
  });
  it("往回走、没有上一个点、已过第二列左边缘都不算", () => {
    expect(isAimingAtSubmenu({ x: 150, y: 50 }, { x: 120, y: 50 }, edge)).toBe(false);
    expect(isAimingAtSubmenu(undefined, { x: 120, y: 50 }, edge)).toBe(false);
    expect(isAimingAtSubmenu({ x: 40, y: 10 }, { x: 210, y: 50 }, edge)).toBe(false);
  });
});

describe("ModelCascader 悬停展开（缺省）", () => {
  it("指针移到别家立即切过去并固定，进入第二列也不回退", async () => {
    await openCascader();
    fire(companyRow("Qwen"), "mouseover");
    expect(shows("Qwen3.6 Plus")).toBe(true);
    expect(companyRow("Qwen")?.getAttribute("data-selected")).toBe("true");
    fire(modelsColumn(), "mouseover");
    expect(shows("Qwen3.6 Plus")).toBe(true);
  });

  it("斜着奔向第二列时路过别家不切；离开第一列后作废", async () => {
    await openCascader();
    placeModelsColumn();
    vi.useFakeTimers();
    const row = slideTowardModels("Qwen");
    expect(shows("Claude Opus 5")).toBe(true);
    fire(row, "mouseout", { relatedTarget: modelsColumn() });
    act(() => vi.advanceTimersByTime(CASCADER_AIM_DELAY_MS * 2));
    expect(shows("Claude Opus 5")).toBe(true);
    expect(shows("Qwen")).toBe(false);
  });

  it("斜移后停在那一家，等一会儿就切过去", async () => {
    await openCascader();
    placeModelsColumn();
    vi.useFakeTimers();
    slideTowardModels("Qwen");
    expect(shows("Qwen")).toBe(false);
    act(() => vi.advanceTimersByTime(CASCADER_AIM_DELAY_MS));
    expect(shows("Qwen3.6 Plus")).toBe(true);
  });
});

describe("ModelCascader 展开方式切换按钮", () => {
  it("缺省显示悬停展开，点一下记成点击展开；点击模式下悬停只预览", async () => {
    await openCascader();
    expect(toggle()?.getAttribute("data-expand")).toBe("hover");
    expect(toggle()?.title).toContain("当前：悬停展开");

    act(() => toggle()?.click());
    expect(useUiPreferences.getState().values[PREF_KEY_CHAT_MODEL_PICKER_EXPAND]).toBe("click");
    expect(toggle()?.getAttribute("data-expand")).toBe("click");
    expect(toggle()?.title).toContain("当前：点击展开");

    fire(companyRow("Qwen"), "mouseover");
    expect(shows("Qwen3.6 Plus")).toBe(true);
    expect(companyRow("Qwen")?.getAttribute("data-selected")).toBeNull();
    fire(modelsColumn(), "mouseover");
    expect(shows("Claude Opus 5")).toBe(true);
  });

  it("已存的偏好是 click 时按点击展开打开", async () => {
    useUiPreferences.setState({ values: { [PREF_KEY_CHAT_MODEL_PICKER_EXPAND]: "click" } });
    await openCascader();
    expect(toggle()?.getAttribute("data-expand")).toBe("click");
  });
});
