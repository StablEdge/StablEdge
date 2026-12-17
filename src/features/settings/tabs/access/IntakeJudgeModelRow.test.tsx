import { fireEvent, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../../i18n";
import { EVENT } from "../../../../platform/events";
import { useModelStore } from "../../../../stores/modelStore";

const emitUiEvent = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../../platform/emit", () => ({ emitUiEvent }));

import { IntakeJudgeModelRow } from "./IntakeJudgeModelRow";

type ModelList = ReturnType<typeof useModelStore.getState>["models"];
const MODELS = [
  { key: "m-fast", displayName: "Fast" },
  { key: "m-agent", displayName: "Agent Pro" },
] as unknown as ModelList;

function seed(models: ModelList, status: "ready" | "empty" | "idle" = "ready") {
  const state = useModelStore.getState();
  useModelStore.setState({
    models,
    catalogStatus: status,
    assignments: { ...state.assignments, agent: "m-agent" },
    loadModels: vi.fn(async () => {}),
  });
}

describe("IntakeJudgeModelRow", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });
  beforeEach(() => emitUiEvent.mockClear());

  it("defaults to following the Agent slot and names the current model", () => {
    seed(MODELS);
    render(<IntakeJudgeModelRow value="" onChange={() => {}} />);
    expect(screen.getByText("跟随 Agent（当前：Agent Pro）")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("marks red and opens the model tab when no model is available", () => {
    seed([], "empty");
    render(<IntakeJudgeModelRow value="" onChange={() => {}} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "选模型" }));
    expect(emitUiEvent).toHaveBeenCalledWith(EVENT.UI.OPEN_SETTINGS, { tab: "agent.model" });
  });

  it("flags a removed model as stale and keeps it selectable", () => {
    seed(MODELS);
    render(<IntakeJudgeModelRow value="m-gone" onChange={() => {}} />);
    expect(screen.getByText(/回落到 Agent/)).toBeTruthy();
    expect(screen.getByText("m-gone")).toBeTruthy();
  });

  it("does not judge while the catalog is still loading", () => {
    seed([], "idle");
    render(<IntakeJudgeModelRow value="" onChange={() => {}} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(useModelStore.getState().loadModels).toHaveBeenCalled();
  });

  it("reports the picked model key", () => {
    seed(MODELS);
    const onChange = vi.fn();
    render(<IntakeJudgeModelRow value="" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "研判模型" }));
    fireEvent.click(screen.getByRole("option", { name: "Fast" }));
    expect(onChange).toHaveBeenCalledWith("m-fast");
  });
});
