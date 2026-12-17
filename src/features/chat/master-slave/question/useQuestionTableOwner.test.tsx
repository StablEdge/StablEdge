import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadLinkGroup } from "../threadLinkApi";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { useThreadLinkStore } = await import("../threadLinkStore");
const { useQuestionStore } = await import("./questionStore");
const { hasQuestionTable, useQuestionTableOwner } = await import("./useQuestionTableOwner");
const { makeQuestion } = await import("./questionTestFixtures");

const SUBAGENT_ID = "subagent-w1";
const load = vi.fn((_masterId: string) => Promise.resolve());

function linkGroup(master: string, slaves: string[]): ThreadLinkGroup {
  return {
    master_thread_id: master,
    master_workspace_uuid: null,
    cross_workspace: false,
    slaves: slaves.map((id, i) => ({
      thread_id: id,
      workspace_uuid: null,
      sort_order: i,
      created_at_ms: 1,
      cross_workspace: false,
      report_state: null,
      report_seq: 0,
      report_at_ms: null,
    })),
  };
}

/** 名下已有记录（历史上自成一组，或成为从对话前留下的旧问题）。 */
function owned(threadId: string) {
  return {
    questions: [makeQuestion({ master_thread_id: threadId, source_thread_id: threadId })],
    pendingCount: 2,
    loaded: true,
  };
}

beforeEach(() => {
  load.mockClear();
  useQuestionStore.setState({ byMaster: {}, load });
  useThreadLinkStore.setState({
    groups: { m: linkGroup("m", ["s"]), [SUBAGENT_ID]: linkGroup(SUBAGENT_ID, ["s9"]) },
    loaded: true,
    notice: null,
  });
});

describe("hasQuestionTable", () => {
  it("主对话为真", () => {
    expect(hasQuestionTable("m", true)).toBe(true);
  });

  it("不是主对话、没有对话或子代理线程时为假（子代理即使被标成主对话也不算）", () => {
    expect(hasQuestionTable("plain", false)).toBe(false);
    expect(hasQuestionTable(null, true)).toBe(false);
    expect(hasQuestionTable(SUBAGENT_ID, true)).toBe(false);
  });
});

describe("useQuestionTableOwner", () => {
  it("主对话返回自己的 id，没读过时读一次它名下的列表", () => {
    const { result } = renderHook(() => useQuestionTableOwner("m"));
    expect(result.current).toBe("m");
    expect(load).toHaveBeenCalledWith("m");
  });

  it("普通对话名下已有记录也没有表（不出横条、入口、角标），也不去读列表", () => {
    useQuestionStore.setState({ byMaster: { solo: owned("solo") } });
    const { result } = renderHook(() => useQuestionTableOwner("solo"));
    expect(result.current).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it("从对话没有自己的表：它的问题记在主对话组里", () => {
    useQuestionStore.setState({ byMaster: { s: owned("s") } });
    const { result } = renderHook(() => useQuestionTableOwner("s"));
    expect(result.current).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it("子代理线程不显示面板", () => {
    useQuestionStore.setState({ byMaster: { [SUBAGENT_ID]: owned(SUBAGENT_ID) } });
    const { result } = renderHook(() => useQuestionTableOwner(SUBAGENT_ID));
    expect(result.current).toBeNull();
  });

  it("没有对话时返回 null", () => {
    const { result } = renderHook(() => useQuestionTableOwner(null));
    expect(result.current).toBeNull();
  });
});
