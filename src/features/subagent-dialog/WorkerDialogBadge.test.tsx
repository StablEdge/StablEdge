// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { WorkerInfo } from "../../entities/chat/types";
import { initI18n } from "../../i18n";
import { noteWorkerWaiting, resetSessionWaitingForTests } from "./sessionWaiting";
import { WorkerDialogBadge } from "./WorkerDialogBadge";

const waitingWorker: WorkerInfo = {
  id: "w1",
  title: "调研",
  status: "running",
  phase: "waiting",
  question: { questionId: "q1", question: "要不要包含测试目录？", options: [] },
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

afterEach(() => resetSessionWaitingForTests());

describe("WorkerDialogBadge 等待回答", () => {
  it("本次运行里收到过 waiting 时显示问题", () => {
    noteWorkerWaiting("w1", true);
    render(<WorkerDialogBadge worker={waitingWorker} />);
    expect(screen.getByTestId("subtask-waiting")).toHaveTextContent("要不要包含测试目录？");
    expect(screen.queryByTestId("subtask-interrupted")).toBeNull();
  });

  it("落库的 waiting 在重启后（本次运行没收到过）标已中断", () => {
    render(<WorkerDialogBadge worker={waitingWorker} />);
    expect(screen.getByTestId("subtask-interrupted")).toHaveTextContent("已中断");
    expect(screen.queryByTestId("subtask-waiting")).toBeNull();
  });

  it("问题有了下文后不再算在等", () => {
    noteWorkerWaiting("w1", true);
    noteWorkerWaiting("w1", false);
    render(<WorkerDialogBadge worker={waitingWorker} />);
    expect(screen.getByTestId("subtask-interrupted")).toBeInTheDocument();
  });
});
