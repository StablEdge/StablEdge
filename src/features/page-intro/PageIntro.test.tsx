import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

import { PageIntro } from "./PageIntro";
import { IntroKicker, PAGE_INTRO_TESTID } from "./PageIntroShell";
import { INTRO_KICKER_CLASS } from "./pageIntroMotion";
import { PAGE_INTRO_KIND, hasSeenPageIntro, markPageIntroSeen } from "./pageIntroSeen";

const originalMatchMedia = window.matchMedia;

function setReducedMotion(reduce: boolean) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: reduce && query.includes("prefers-reduced-motion"),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
}

beforeEach(() => {
  localStorage.clear();
  setReducedMotion(false);
});

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { writable: true, value: originalMatchMedia });
});

const intro = () => screen.queryByTestId(PAGE_INTRO_TESTID);

describe("PageIntro", () => {
  it("第一次进入四个页面都会显示开场；团队页和其它页不显示", () => {
    for (const tab of ["remote-control", "skills", "task", "issues"] as const) {
      const { unmount } = render(<PageIntro activeTab={tab} />);
      expect(intro()).toBeInTheDocument();
      unmount();
    }
    for (const tab of ["team", "kb", "settings"] as const) {
      const { unmount } = render(<PageIntro activeTab={tab} />);
      expect(intro()).toBeNull();
      unmount();
    }
  });

  it("看过之后不再显示", () => {
    markPageIntroSeen(PAGE_INTRO_KIND.REMOTE);
    render(<PageIntro activeTab="remote-control" />);
    expect(intro()).toBeNull();
  });

  it("点「跳过」立即结束并记为看过，不留遮挡", () => {
    render(<PageIntro activeTab="issues" />);
    fireEvent.click(screen.getByRole("button", { name: "pageIntro.skip" }));
    expect(intro()).toBeNull();
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.ISSUES)).toBe(true);
  });

  it("按 Esc 或点画面空白处也立即结束", () => {
    const { unmount } = render(<PageIntro activeTab="task" />);
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(intro()).toBeNull();
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.AUTOMATION)).toBe(true);
    unmount();

    render(<PageIntro activeTab="skills" />);
    const layer = screen.getByTestId(PAGE_INTRO_TESTID);
    fireEvent.click(layer);
    expect(intro()).toBeNull();
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.ABILITY)).toBe(true);
  });

  it("动画模式下按钮要等文案浮出后才能点", () => {
    vi.useFakeTimers();
    try {
      render(<PageIntro activeTab="remote-control" />);
      const cta = screen.getByRole("button", { name: /pageIntro\.remote\.cta/ });
      expect(cta).toBeDisabled();
      act(() => {
        vi.advanceTimersByTime(1600);
      });
      expect(cta).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("减少动态效果时直接显示终态，按钮可点，点了立即结束", () => {
    setReducedMotion(true);
    render(<PageIntro activeTab="remote-control" />);
    const cta = screen.getByRole("button", { name: /pageIntro\.remote\.cta/ });
    expect(cta).toBeEnabled();
    fireEvent.click(cta);
    expect(intro()).toBeNull();
    expect(hasSeenPageIntro(PAGE_INTRO_KIND.REMOTE)).toBe(true);
  });

  it("能力页开关关着时，画面里没有命令行工具这一类", async () => {
    render(<PageIntro activeTab="skills" />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByText("pageIntro.ability.cat.skill")).toBeInTheDocument();
    expect(screen.queryByText("pageIntro.ability.cat.cli")).toBeNull();
    for (const name of ["git", "ffmpeg", "python", "docker", "node"]) {
      expect(screen.queryByText(name)).toBeNull();
    }
  });

  it("能力页拨轮上方的 kicker 与外壳共用同一套样式，不写行内字距", async () => {
    render(<PageIntro activeTab="skills" />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const kicker = screen.getByText("pageIntro.ability.kicker");
    expect(kicker).toHaveClass("tracking-kicker");
    expect(kicker.style.letterSpacing).toBe("");
  });
});

describe("IntroKicker", () => {
  it("字距走语义 token tracking-kicker，不写行内字距", () => {
    render(<IntroKicker text="自动化" centered />);
    const kicker = screen.getByText("自动化");
    expect(kicker).toHaveClass("tracking-kicker", "uppercase");
    expect(kicker.className).toContain(INTRO_KICKER_CLASS);
    expect(kicker.style.letterSpacing).toBe("");
  });

  it("index.css：默认放宽字距，中文界面（:lang(zh)）不加字距", () => {
    const css = readFileSync(join(__dirname, "../../index.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toMatch(/--tracking-kicker: 0\.22em;/);
    expect(css).toMatch(/:root:lang\(zh\) \{ --tracking-kicker: normal; \}/);
    expect(css).toMatch(/:root:lang\(ja\) \{ --tracking-kicker: normal; \}/);
    expect(css).toMatch(/:root:lang\(ko\) \{ --tracking-kicker: normal; \}/);
    expect(css).toMatch(/:root:lang\(ar\) \{ --tracking-kicker: normal; \}/);
    expect(css).toMatch(/:root:lang\(th\) \{ --tracking-kicker: normal; \}/);
    expect(css).toMatch(/:root:lang\(bn\) \{ --tracking-kicker: normal; \}/);
  });
});
