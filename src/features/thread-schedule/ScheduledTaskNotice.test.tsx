import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../components/Chat/ChatMarkdown", () => ({
  ChatMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));

import type { RenderTurn } from "../../entities/chat/types";
import { SystemTurnNotice } from "../chat/system-turn/SystemTurnNotice";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../chat/system-turn/constants";
import { scheduledDisplayContent } from "./scheduledTurnText";

function turn(userText: string): RenderTurn {
  return {
    role: "user",
    userText,
    systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK,
    userSegmentId: "seg-1",
  } as RenderTurn;
}

// 定时轮提示条已并进 system-turn 的定时来源行（原 F1 ScheduledTaskNotice 组件删除），这里按原用例
// 锁住：聊天流里只有一条系统轮提示条，标题、「延迟执行」、点开看要做的事都在这一条里。
describe("定时轮提示条（system-turn 定时来源行）", () => {
  it("定时轮画成「定时」来源行，补跑的标延迟执行，点开看要做的事", () => {
    const text = scheduledDisplayContent("日报\n草稿", "汇总今天的提交", true);
    render(<SystemTurnNotice turn={turn(text)} peerMessages={[]} />);
    expect(screen.getAllByTestId("system-turn-notice")).toHaveLength(1);
    const row = screen.getByTestId("system-turn-schedule");
    expect(row.textContent).toContain("systemTurn.schedule");
    expect(screen.getByText("日报 草稿")).toBeTruthy();
    expect(screen.getByText("thread_schedule.delayed")).toBeTruthy();
    expect(row.textContent).not.toContain("⏰");
    expect(screen.queryByText("汇总今天的提交")).toBeNull();
    fireEvent.click(screen.getByTestId("notice-row-toggle"));
    expect(screen.getByText("汇总今天的提交")).toBeTruthy();
  });

  it("不是定时格式的旧正文：标题取正文首行、不标延迟；正文为空时回落为未命名", () => {
    const { unmount } = render(<SystemTurnNotice turn={turn("直接的要求")} peerMessages={[]} />);
    expect(screen.getByText("直接的要求")).toBeTruthy();
    expect(screen.queryByText("thread_schedule.delayed")).toBeNull();
    unmount();
    render(<SystemTurnNotice turn={turn("")} peerMessages={[]} />);
    expect(screen.getByText("thread_schedule.notice.untitled")).toBeTruthy();
    expect(screen.queryByTestId("notice-row-toggle")).toBeNull();
  });
});
