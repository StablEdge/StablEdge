// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { initI18n } from "../../i18n";
import { tChat } from "../../i18n/t";
import xiaomiRaw from "../../assets/llm-icons/xiaomi.svg?raw";
import hunyuanRaw from "../../assets/llm-icons/hunyuan.svg?raw";
import geminiRaw from "../../assets/llm-icons/gemini.svg?raw";
import { prepareSvg } from "../../features/model-branding/prepareSvg";
import type { ModelBrand } from "../../stores/modelCatalog";
import { ModelIcon, companyForModel } from "./modelSelectorBranding";

const ICON_SIZE = 14;
const FALLBACK_COMPANY_KEY = "model.fallbackCompany";

/** 目录下发的品牌 → 期望图标；分组名就是品牌的 name。 */
const KNOWN_BRANDS = [
  { brand: { id: "mimo", name: "MiMo" }, raw: xiaomiRaw },
  { brand: { id: "hunyuan", name: "混元" }, raw: hunyuanRaw },
  { brand: { id: "gemini", name: "Gemini" }, raw: geminiRaw },
] as const;

/** 没有品牌，或品牌 id 不在素材表里：图标回退 Cpu。 */
const UNKNOWN_BRANDS: (ModelBrand | undefined)[] = [
  undefined,
  { id: "llama", name: "Llama" },
  { id: "constructor", name: "x" },
];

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

function renderIcon(brand: ModelBrand | undefined): HTMLDivElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root?.render(<ModelIcon brand={brand} size={ICON_SIZE} />));
  return host;
}

/** 经同一个 DOM 序列化，消掉自闭合标签等写法差异。 */
function serialized(raw: string): string {
  const box = document.createElement("div");
  box.innerHTML = prepareSvg(raw, ICON_SIZE);
  return box.innerHTML;
}

describe("模型品牌：按目录 brand 取图标和分组", () => {
  it.each(KNOWN_BRANDS)("$brand.id 命中对应图标", ({ brand, raw }) => {
    const el = renderIcon(brand);
    expect(el.querySelector("span")?.innerHTML).toBe(serialized(raw));
    expect(el.querySelector(".lucide-cpu")).toBeNull();
  });

  it.each(KNOWN_BRANDS)("分组名取品牌显示名 $brand.name", ({ brand }) => {
    expect(companyForModel({ brand })).toBe(brand.name);
  });

  it("不看 model_key：key 像某个品牌但目录没给 brand 时不猜", () => {
    const el = renderIcon(undefined);
    expect(el.querySelector(".lucide-cpu")).not.toBeNull();
    expect(companyForModel({ brand: undefined })).toBe(tChat(FALLBACK_COMPANY_KEY));
  });
});

describe("模型品牌：未命中回退", () => {
  it.each(UNKNOWN_BRANDS)("%o 回退到 Cpu 图标", (brand) => {
    const el = renderIcon(brand);
    expect(el.querySelector(".lucide-cpu")).not.toBeNull();
  });

  it("没有模型 / 没有品牌时归入兜底分组", () => {
    expect(companyForModel(null)).toBe(tChat(FALLBACK_COMPANY_KEY));
    expect(companyForModel(undefined)).toBe(tChat(FALLBACK_COMPANY_KEY));
    expect(companyForModel({})).toBe(tChat(FALLBACK_COMPANY_KEY));
  });
});

describe("prepareSvg", () => {
  it.each([xiaomiRaw, hunyuanRaw, geminiRaw])("新图标单色、按目标尺寸输出", (raw) => {
    const svg = prepareSvg(raw, ICON_SIZE);
    expect(svg).toContain(`width="${ICON_SIZE}"`);
    expect(svg).toContain(`height="${ICON_SIZE}"`);
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).not.toMatch(/fill="#/);
  });
});
