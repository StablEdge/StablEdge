/**
 * Q315 外部任务执行封顶：接入卡片复选框（默认不放开、逐字风险提示）。
 * 任务详情那一行已改成下拉，原来这里的三个详情行用例改写后挪到 ExecCapRow.test.tsx
 * （不适用不渲染、选「允许」直接调宿主且没有确认框、已允许时的显示）。
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { initI18n } from "../../../i18n";
import { EXEC_CAP_TEST_ID } from "./execCapConstants";
import { IntakeAllowExecField } from "./ExecCapControls";
import { useIntakeStore } from "./intakeStore";

const RISK = "放开后这条任务可以执行命令和联网，请只对信得过的来源放开";
const FORBIDDEN_PROMISE = "数据不会外发";

describe("exec cap controls", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => {
    useIntakeStore.setState(useIntakeStore.getInitialState(), true);
  });

  it("allow-exec checkbox is off by default and shows the verbatim risk only when checked", () => {
    const onChange = vi.fn();
    const { rerender } = render(<IntakeAllowExecField checked={false} onChange={onChange} />);
    const box = screen.getByTestId(EXEC_CAP_TEST_ID.allowExec) as HTMLInputElement;
    expect(box.checked).toBe(false);
    expect(screen.queryByText(RISK)).toBeNull();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
    rerender(<IntakeAllowExecField checked onChange={onChange} />);
    expect(screen.getByText(RISK)).toBeTruthy();
    expect(document.body.textContent).not.toContain(FORBIDDEN_PROMISE);
  });
});
