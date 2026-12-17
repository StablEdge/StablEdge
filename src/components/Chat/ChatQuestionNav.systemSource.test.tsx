// @vitest-environment jsdom
/**
 * 问题导航里的其它系统轮（定时、问题已回答、插件继续等）：画实心菱形的来源行，连着的合组；
 * 全是定时的组叫「◆ 定时 ×N」，混着其它来源的叫「外来消息」。
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ChatQuestionNav } from "./ChatQuestionNav";
import type { UserQuestionAnchor } from "./useQuestionNav";

const DICT: Record<string, string> = {
  "message.questionNav": "问题提纲",
  "questionNav.systemChip": "◆ {{label}}",
  "questionNav.groupSchedule": "◆ 定时 ×{{n}}",
  "questionNav.groupMixed": "↘ 外来消息 ×{{n}}",
  "questionNav.menu.jump": "跳到这一轮",
  "systemTurn.schedule": "定时",
  "systemTurn.question": "问题已回答",
  "systemTurn.plugin": "插件继续",
};

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, string>) =>
      (DICT[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, name: string) => vars?.[name] ?? ""),
  }),
}));

function renderNav(questions: UserQuestionAnchor[], scrollToQuestion = vi.fn()) {
  render(
    <div className="sd-anchorWrap">
      <ChatQuestionNav
        questions={questions}
        activeIdx={0}
        navRef={{ current: null }}
        scrollToQuestion={scrollToQuestion}
        scrollContainerRef={{ current: null }}
      />
    </div>,
  );
}

describe("ChatQuestionNav 其它系统轮", () => {
  it("定时轮连着合成「◆ 定时 ×N」，混着问题已回答的合成「外来消息」，组行画实心菱形", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      { turnId: "u2", content: "早报", source: "scheduled_task" },
      { turnId: "u3", content: "周报", source: "scheduled_task" },
      { turnId: "u4", content: "b" },
      { turnId: "u5", content: "Q-3：答", source: "question_answer" },
      { turnId: "u6", content: "晚报", source: "scheduled_task" },
    ]);
    const groups = screen.getAllByTestId("question-nav-group");
    expect(groups.map((group) => group.textContent)).toEqual(["◆ 定时 ×2", "↘ 外来消息 ×2"]);
    expect(groups[0]).toHaveClass("is-subagent");
    expect(groups[0]).toHaveAttribute("data-source", "schedule");
    expect(groups[1]).toHaveAttribute("data-source", "mixed");
  });

  it("展开后是实心菱形的系统行，胶囊写来源标签", () => {
    renderNav([
      { turnId: "u1", content: "a" },
      { turnId: "u2", content: "早报", source: "scheduled_task" },
      { turnId: "u3", content: "Q-3：答", source: "question_answer" },
      { turnId: "u4", content: "b" },
      { turnId: "u5", content: "继续", source: "plugin_resume" },
    ]);
    fireEvent.click(screen.getByTestId("question-nav-group"));
    const rows = screen.getAllByTestId("question-nav-item");
    for (const row of [rows[1], rows[2], rows[4]]) {
      expect(row).toHaveAttribute("data-source", "system");
      expect(row).toHaveClass("is-subagent");
    }
    expect(rows[3]).not.toHaveAttribute("data-source");
    const chips = screen.getAllByTestId("question-nav-chip").map((chip) => chip.textContent);
    expect(chips).toEqual(["◆ 定时", "◆ 问题已回答", "◆ 插件继续"]);
  });

  it("系统行右键只有说明与「跳到这一轮」", () => {
    const scrollToQuestion = vi.fn();
    renderNav(
      [
        { turnId: "u1", content: "a" },
        { turnId: "u2", content: "早报", source: "scheduled_task" },
      ],
      scrollToQuestion,
    );
    const row = screen.getAllByTestId("question-nav-item")[1];
    fireEvent.contextMenu(row, { clientX: 1, clientY: 1 });
    const menu = within(screen.getByTestId("question-nav-menu"));
    expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "定时",
      "跳到这一轮",
    ]);
    fireEvent.click(menu.getByRole("menuitem", { name: "跳到这一轮" }));
    expect(scrollToQuestion).toHaveBeenCalledWith(1);
  });
});
