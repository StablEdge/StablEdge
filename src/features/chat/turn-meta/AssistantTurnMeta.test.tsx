/**
 * U-08：终端面板把对话区挤窄后，回复底部「1分13秒」折成两行、模型名被截。
 * jsdom 不算容器查询，这里校验收起顺序的类名约定：日期先收、时刻再收，耗时与模型名始终在。
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../../components/Chat/modelSelectorBranding", () => ({
  ModelIcon: () => null,
}));

import { formatDateTime, getLocale } from "../../../i18n";
import { AssistantTurnMeta } from "./AssistantTurnMeta";
import { TURN_META_CLOCK_OPTIONS } from "./constants";

const CREATED = Date.UTC(2026, 10, 24, 11, 21, 53);
const ENDED = CREATED + 73_000;
const MODEL = { key: "seed-pro", name: "Doubao Seed 2.0 Pro", dedicated: false };

describe("AssistantTurnMeta 窄栏收起顺序（U-08）", () => {
  it("行是容器；完整时间只在宽行显示，时刻在中等宽度替代，耗时始终显示且不折行", () => {
    const { container } = render(
      <AssistantTurnMeta createdAt={CREATED} endedAt={ENDED} model={MODEL} />,
    );
    expect((container.firstElementChild as HTMLElement).className).toContain("@container");

    const locale = getLocale();
    const full = screen.getByText(formatDateTime(ENDED, locale));
    const clock = screen.getByText(formatDateTime(ENDED, locale, TURN_META_CLOCK_OPTIONS));
    expect(full.className.split(/\s+/)).toEqual(["hidden", "@[24rem]:inline"]);
    expect(clock.className.split(/\s+/)).toEqual(["hidden", "@[18rem]:inline", "@[24rem]:hidden"]);

    const duration = screen.getByText("message.durationMinutesSeconds");
    expect(duration.className).not.toMatch(/(^|\s)hidden/);
    const stamp = duration.parentElement as HTMLElement;
    expect(stamp.className).toContain("whitespace-nowrap");
    expect(stamp.className).toContain("shrink-0");
    expect(stamp.getAttribute("title")).toBe(
      `${formatDateTime(ENDED, locale)} message.durationMinutesSeconds`,
    );
  });

  it("模型名只截断不隐藏，悬停看全名", () => {
    render(<AssistantTurnMeta createdAt={CREATED} endedAt={ENDED} model={MODEL} />);
    const name = screen.getByText(MODEL.name);
    expect(name.className).toContain("truncate");
    expect(name.getAttribute("title")).toBe(MODEL.name);
  });

  it("没有耗时时，时刻是唯一的时间信息，窄栏也不收起", () => {
    render(<AssistantTurnMeta createdAt={CREATED} endedAt={CREATED} model={null} />);
    const clock = screen.getByText(formatDateTime(CREATED, getLocale(), TURN_META_CLOCK_OPTIONS));
    expect(clock.className.split(/\s+/)).toEqual(["inline", "@[24rem]:hidden"]);
    expect(screen.queryByText(/message\.duration/)).toBeNull();
  });
});
