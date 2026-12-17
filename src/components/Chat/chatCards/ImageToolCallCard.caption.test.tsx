/**
 * 生图卡的提示词与模型（Q-284）：模型名跟在右上角工具名后面；底部提示词截断显示、可点，
 * 点开查看器时带上说明（提示词 + 模型），不冒泡成「点图片」。点图片本身仍照原样打开并带说明。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeState = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
const lightbox = vi.hoisted(() => ({ openImageLightbox: vi.fn() }));

vi.mock("../../../platform/invoke", () => invokeState);
vi.mock("../imageLightboxStore", () => lightbox);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import {
  CREATIVE_PROMPT_OPEN_TEST_ID,
  CREATIVE_PROMPT_TEST_ID,
  CREATIVE_PROMPT_TOGGLE_TEST_ID,
} from "./CreativePromptOverlay";
import { ImageToolCallCard } from "./ImageToolCallCard";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const FIRST = "C:\\conv\\t1\\out\\gen-1.png";
const SECOND = "C:\\conv\\t1\\out\\gen-2.png";
const PROMPT = "一只橘猫趴在机械键盘上，午后阳光从百叶窗斜照进来，胶片质感，浅景深，暖色调";
const MODEL = "Seedream 4.0";
const CAPTION = { prompt: PROMPT, model: MODEL };

beforeEach(() => {
  lightbox.openImageLightbox.mockReset();
  invokeState.invokeCmd.mockReset();
  invokeState.invokeCmd.mockResolvedValue({ thumbnail_data_url: PNG });
});

function renderCard(
  paths: string[],
  { detail, model = MODEL }: { detail?: string; model?: string | null } = {},
) {
  return render(
    <ImageToolCallCard
      label="创作图片"
      detail={detail}
      paths={paths}
      status="success"
      creative={{
        count: paths.length,
        aspectRatio: "1:1",
        prompt: PROMPT,
        model: model ?? undefined,
      }}
    />,
  );
}

describe("ImageToolCallCard 生图的模型与提示词", () => {
  it("模型名跟在工具名后面，复用 detail 样式", () => {
    renderCard([FIRST]);
    const model = screen.getByText(MODEL);
    expect(model).toHaveClass("text-on-scrim/70");
    expect(model.previousElementSibling).toHaveTextContent("创作图片");
  });

  it("多张时「N 张」与模型名都显示，用「 · 」分隔", () => {
    renderCard([FIRST, SECOND], { detail: "2 张" });
    expect(screen.getByText(`${MODEL} · 2 张`)).toHaveClass("text-on-scrim/70");
  });

  it("没有模型时只显示原有 detail", () => {
    renderCard([FIRST, SECOND], { detail: "2 张", model: null });
    expect(screen.getByText("2 张")).toHaveClass("text-on-scrim/70");
    expect(screen.queryByText(MODEL)).toBeNull();
  });

  it("提示词两行截断；查看器按钮可键盘聚焦，带「查看完整提示词」标签", () => {
    renderCard([FIRST]);
    const trigger = screen.getByRole("button", { name: "tool.viewFullPrompt" });
    expect(trigger).toHaveAttribute("tabindex", "0");
    expect(trigger).toHaveClass("cursor-pointer");
    expect(screen.getByText(PROMPT)).toHaveClass("line-clamp-2");
    expect(trigger.closest("button")).toBeNull();
  });

  it("点提示词：打开查看器定位第一张并带上说明，不触发图片按钮的点击", () => {
    const outer = vi.fn();
    render(
      <div onClick={outer}>
        <ImageToolCallCard
          label="创作图片"
          paths={[FIRST, SECOND]}
          status="success"
          creative={{ count: 2, aspectRatio: "1:1", prompt: PROMPT, model: MODEL }}
        />
      </div>,
    );
    fireEvent.click(screen.getByTestId(CREATIVE_PROMPT_OPEN_TEST_ID));
    expect(lightbox.openImageLightbox).toHaveBeenCalledTimes(1);
    expect(lightbox.openImageLightbox).toHaveBeenCalledWith(
      expect.objectContaining({ path: FIRST, name: "gen-1.png", caption: CAPTION }),
    );
    expect(outer).not.toHaveBeenCalled();
  });

  it("键盘 Enter 同样打开", () => {
    renderCard([FIRST]);
    fireEvent.keyDown(screen.getByTestId(CREATIVE_PROMPT_OPEN_TEST_ID), { key: "Enter" });
    expect(lightbox.openImageLightbox).toHaveBeenCalledWith(
      expect.objectContaining({ path: FIRST, caption: CAPTION }),
    );
  });

  it("点图片本身仍按原方式打开，也带上说明", () => {
    renderCard([FIRST, SECOND]);
    fireEvent.click(screen.getAllByTestId("tool-image-thumb")[1]);
    expect(lightbox.openImageLightbox).toHaveBeenCalledWith(
      expect.objectContaining({ path: SECOND, caption: CAPTION }),
    );
  });

  it("还在生成（没有成图）时提示词只看不点", () => {
    render(
      <ImageToolCallCard
        label="创作图片"
        paths={[]}
        status="running"
        creative={{ count: 1, aspectRatio: "1:1", prompt: PROMPT, model: MODEL }}
      />,
    );
    expect(screen.getByText(PROMPT)).toBeInTheDocument();
    expect(screen.queryByTestId(CREATIVE_PROMPT_OPEN_TEST_ID)).toBeNull();
  });
});

/** jsdom 不排版：把提示词的 scrollHeight 设得比 clientHeight 高，模拟两行截断。 */
function mockClamped(clamped: boolean) {
  const scroll = vi
    .spyOn(HTMLElement.prototype, "scrollHeight", "get")
    .mockReturnValue(clamped ? 80 : 32);
  const client = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(32);
  return () => {
    scroll.mockRestore();
    client.mockRestore();
  };
}

describe("ImageToolCallCard 提示词原地展开 / 收起", () => {
  it.each([
    ["生成中", [] as string[], "running" as const],
    ["已成图", [FIRST], "success" as const],
  ])("%s：截断的提示词点一下展开全文，再点一下收起，不冒泡", (_name, paths, status) => {
    const restore = mockClamped(true);
    const outer = vi.fn();
    render(
      <div onClick={outer}>
        <ImageToolCallCard
          label="创作图片"
          paths={paths}
          status={status}
          creative={{ count: 1, aspectRatio: "1:1", prompt: PROMPT, model: MODEL }}
        />
      </div>,
    );
    const toggle = screen.getByTestId(CREATIVE_PROMPT_TOGGLE_TEST_ID);
    const overlay = screen.getByTestId(CREATIVE_PROMPT_TEST_ID);
    expect(toggle).toHaveAttribute("role", "button");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveClass("line-clamp-2");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).not.toHaveClass("line-clamp-2");
    expect(toggle).toHaveClass("overflow-y-auto");
    expect(overlay).toHaveAttribute("data-expanded");
    expect(overlay).toHaveClass("opacity-100");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveClass("line-clamp-2");
    expect(overlay).not.toHaveAttribute("data-expanded");
    expect(outer).not.toHaveBeenCalled();
    expect(lightbox.openImageLightbox).not.toHaveBeenCalled();
    restore();
  });

  it("键盘：Enter 展开、空格收起、Esc 也能收起", () => {
    const restore = mockClamped(true);
    renderCard([FIRST]);
    const toggle = screen.getByTestId(CREATIVE_PROMPT_TOGGLE_TEST_ID);
    expect(toggle).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(toggle, { key: " " });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(toggle, { key: "Enter" });
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    restore();
  });

  it("没被截断时不做成按钮", () => {
    const restore = mockClamped(false);
    renderCard([FIRST]);
    const toggle = screen.getByTestId(CREATIVE_PROMPT_TOGGLE_TEST_ID);
    expect(toggle).not.toHaveAttribute("role");
    expect(toggle).not.toHaveAttribute("tabindex");
    fireEvent.click(toggle);
    expect(toggle).toHaveClass("line-clamp-2");
    restore();
  });
});
