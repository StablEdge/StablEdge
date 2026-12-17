// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS } from "../../../components/Layout/layoutPrefs";
import { TurnProcessFold } from "./TurnProcessFold";

const FRAME_MS = 32;

function setExpandAll(value: string | undefined) {
  act(() => {
    useUiPreferences.setState((s) => {
      const values = { ...s.values };
      if (value === undefined) delete values[PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS];
      else values[PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS] = value;
      return { values };
    });
  });
}

function renderFold(collapseOnMount: boolean) {
  render(
    <TurnProcessFold
      toolCount={2}
      collapseOnMount={collapseOnMount}
      renderBody={() => <div data-testid="fold-body" />}
    />,
  );
  return screen.getByRole("button");
}

async function nextFrame() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, FRAME_MS));
  });
}

describe("TurnProcessFold 展开所有执行过程", () => {
  beforeEach(() => setExpandAll(undefined));
  afterEach(() => setExpandAll(undefined));

  it("缺省关闭：历史轮收起，刚跑完的一轮下一帧收起", async () => {
    const { unmount } = render(
      <TurnProcessFold toolCount={2} collapseOnMount={false} renderBody={() => null} />,
    );
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("false");
    unmount();
    const fresh = renderFold(true);
    expect(fresh.getAttribute("aria-expanded")).toBe("true");
    await nextFrame();
    expect(fresh.getAttribute("aria-expanded")).toBe("false");
  });

  it("打开后历史轮默认展开，刚跑完的一轮也不收", async () => {
    setExpandAll("1");
    expect(renderFold(false).getAttribute("aria-expanded")).toBe("true");
    await nextFrame();
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
  });

  it("打开时刚跑完的一轮挂载后不收起", async () => {
    setExpandAll("1");
    renderFold(true);
    await nextFrame();
    expect(screen.getByRole("button").getAttribute("aria-expanded")).toBe("true");
  });

  it("手动收起只是临时的；切换开关时已挂着的折叠跟着变", () => {
    setExpandAll("1");
    const trigger = renderFold(false);
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(useUiPreferences.getState().values[PREF_KEY_CHAT_EXPAND_PROCESS_FOLDS]).toBe("1");
    setExpandAll("0");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    setExpandAll("1");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    setExpandAll("0");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  it('只有 "1" 算开', () => {
    setExpandAll("true");
    expect(renderFold(false).getAttribute("aria-expanded")).toBe("false");
  });
});
