import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { RecoverableModelFailureCard } from "./CompactCard";

const CARD_TESTID = "recoverable-model-failure-card";

beforeAll(async () => {
  await initI18n("zh-CN");
});

/** 统一卡片 S6：模型失败卡借 DecisionCard 外壳，正文和两个按钮的回调不变。 */
describe("RecoverableModelFailureCard", () => {
  it("走外壳：卡头状态为失败，两个按钮分别带原模型和当前选中模型", () => {
    const onResume = vi.fn();
    render(
      <RecoverableModelFailureCard
        modelKey="model-a"
        safeMessage="上游超时"
        selectedModelKey="model-b"
        onResume={onResume}
      />,
    );
    const card = screen.getByTestId(CARD_TESTID);
    expect(card.dataset.decisionStatus).toBe("failed");
    expect(screen.getByTestId("decision-card-header")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /原模型重试/ }));
    expect(onResume).toHaveBeenLastCalledWith("model-a");
    fireEvent.click(screen.getByRole("button", { name: /用当前选择模型继续/ }));
    expect(onResume).toHaveBeenLastCalledWith("model-b");
  });

  it("没有回调或模型是 auto 时不出底栏", () => {
    render(<RecoverableModelFailureCard modelKey="auto" safeMessage="x" selectedModelKey="auto" />);
    expect(screen.getByTestId(CARD_TESTID)).toBeInTheDocument();
    expect(screen.queryByTestId("decision-card-footer")).toBeNull();
  });
});
