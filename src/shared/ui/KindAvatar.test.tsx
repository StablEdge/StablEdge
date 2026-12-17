import { render } from "@testing-library/react";
import { Bell } from "./icons";
import { describe, expect, it } from "vitest";
import { KindAvatar } from "./KindAvatar";
import { KIND_AVATAR_TONE, KIND_AVATAR_TONE_CLASS } from "./kindAvatarConstants";

function circleOf(container: HTMLElement): HTMLElement {
  const circle = container.querySelector<HTMLElement>("[data-kind-circle]");
  if (!circle) throw new Error("circle missing");
  return circle;
}

describe("KindAvatar", () => {
  it("同事：显示名字首字（按码点取，不截断代理对），圆形、按 sizePx 定尺寸，读屏隐藏", () => {
    const { container } = render(
      <KindAvatar
        tone={KIND_AVATAR_TONE.SUCCESS}
        sizePx={32}
        name="张三"
        circleProps={{ "data-kind-circle": "" }}
      />,
    );
    const circle = circleOf(container);
    expect(circle.textContent).toBe("张");
    expect(circle.style.width).toBe("32px");
    expect(circle.style.height).toBe("32px");
    expect(circle.className).toContain("rounded-full");
    expect(circle.className).toContain(KIND_AVATAR_TONE_CLASS[KIND_AVATAR_TONE.SUCCESS]);
    expect(container.firstElementChild).toHaveAttribute("aria-hidden", "true");
  });

  it("类型图标：给了 icon 就不显示首字，图标边长为头像的一半", () => {
    const { container } = render(
      <KindAvatar
        tone={KIND_AVATAR_TONE.INFO}
        sizePx={32}
        name="系统"
        icon={Bell}
        circleProps={{ "data-kind-circle": "" }}
      />,
    );
    const circle = circleOf(container);
    expect(circle.textContent).toBe("");
    expect(circle.querySelector("svg")?.getAttribute("width")).toBe("16");
  });
});
