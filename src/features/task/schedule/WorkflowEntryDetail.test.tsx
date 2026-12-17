/**
 * 工作流条目的右侧详情：run 条写结果和用时，day 条每次运行一段；两个按钮各走各的动作。
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({ ackWorkflowItem: vi.fn(), openWorkflowItem: vi.fn() }));
vi.mock("./workflowCenterActions", () => actions);
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { NOW } from "./__fixtures__/workflowFixtures";
import {
  workflowCenterRun,
  workflowDayItem,
  workflowRunItem,
} from "./__fixtures__/workflowCenterFixtures";
import { WORKFLOW_CENTER_ACTION, WORKFLOW_CENTER_I18N_PREFIX } from "./constants";
import { WorkflowEntryDetail } from "./WorkflowEntryDetail";

const W = WORKFLOW_CENTER_I18N_PREFIX;

function button(action: string): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-entry-action="${action}"]`);
  if (!el) throw new Error(`没有按钮 ${action}`);
  return el;
}

describe("WorkflowEntryDetail", () => {
  beforeEach(() => {
    actions.ackWorkflowItem.mockClear();
    actions.openWorkflowItem.mockClear();
  });

  it("run 条：抬头是工作流名，卡里有结果和用时", () => {
    render(<WorkflowEntryDetail item={workflowRunItem()} now={NOW} />);
    expect(screen.getByText("日报")).toBeTruthy();
    expect(screen.getByText(`${W}.field.result`)).toBeTruthy();
    expect(screen.getByText(`${W}.field.duration`)).toBeTruthy();
    expect(document.querySelector(`[data-workflow-item-id="run:r1"]`)).not.toBeNull();
  });

  it("day 条：每次运行一段，小标题带状态", () => {
    const runs = [workflowCenterRun({ runId: "r2" }), workflowCenterRun()];
    render(<WorkflowEntryDetail item={workflowDayItem({ runs })} now={NOW} />);
    expect(screen.getAllByText(/status\.succeeded$/)).toHaveLength(2);
    expect(screen.queryByText(`${W}.field.result`)).toBeNull();
  });

  it("「打开运行记录」是主按钮，走 openWorkflowItem；「知道了」走 ackWorkflowItem", () => {
    const item = workflowRunItem();
    render(<WorkflowEntryDetail item={item} now={NOW} />);
    fireEvent.click(button(WORKFLOW_CENTER_ACTION.OPEN_RUNS));
    expect(actions.openWorkflowItem).toHaveBeenCalledWith(item);
    fireEvent.click(button(WORKFLOW_CENTER_ACTION.ACK));
    expect(actions.ackWorkflowItem).toHaveBeenCalledWith(item);
  });

  it("onOpen 只在「打开运行记录」之后调，「知道了」不调", () => {
    const onOpen = vi.fn();
    render(<WorkflowEntryDetail item={workflowRunItem()} now={NOW} onOpen={onOpen} />);
    fireEvent.click(button(WORKFLOW_CENTER_ACTION.ACK));
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(button(WORKFLOW_CENTER_ACTION.OPEN_RUNS));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(actions.openWorkflowItem.mock.invocationCallOrder[0]).toBeLessThan(
      onOpen.mock.invocationCallOrder[0],
    );
  });
});
