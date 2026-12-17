import { act, renderHook } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { useRevealActiveDrawer } from "./useRevealActiveDrawer";

interface Props {
  activeThreadId: string | null;
  activeDrawerKey: string | null;
  threads: { id: string }[];
}

function useHarness(props: Props) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  useRevealActiveDrawer({ ...props, setExpanded });
  return { expanded, setExpanded };
}

const ALL = [{ id: "g1" }, { id: "a1" }, { id: "a2" }];
const START: Props = { activeThreadId: "a1", activeDrawerKey: "ws-a", threads: ALL };

const renderHarness = () =>
  renderHook((props: Props) => useHarness(props), { initialProps: START });

describe("useRevealActiveDrawer", () => {
  it("挂载时展开当前对话所在抽屉；切到别的抽屉的对话时展开那个抽屉", () => {
    const { result, rerender } = renderHarness();
    expect(result.current.expanded).toEqual({ "ws-a": true });

    rerender({ activeThreadId: "g1", activeDrawerKey: "global", threads: ALL });
    expect(result.current.expanded).toEqual({ "ws-a": true, global: true });
  });

  it("0090：删掉当前对话后回退选中到别的抽屉，不展开它，各抽屉保持原状", () => {
    const { result, rerender } = renderHarness();
    act(() => result.current.setExpanded({ "ws-a": true, "ws-b": false }));

    const afterDelete = ALL.filter((thread) => thread.id !== "a1");
    rerender({ activeThreadId: "g1", activeDrawerKey: "global", threads: afterDelete });
    expect(result.current.expanded).toEqual({ "ws-a": true, "ws-b": false });

    // 之后用户真的切到另一个抽屉的对话，照常展开。
    rerender({ activeThreadId: "a2", activeDrawerKey: "ws-b", threads: afterDelete });
    expect(result.current.expanded).toEqual({ "ws-a": true, "ws-b": true });
  });

  it("删到不选中后再选一条对话，照常展开它所在抽屉", () => {
    const { result, rerender } = renderHarness();
    rerender({ activeThreadId: null, activeDrawerKey: null, threads: [{ id: "g1" }] });
    rerender({ activeThreadId: "g1", activeDrawerKey: "global", threads: [{ id: "g1" }] });
    expect(result.current.expanded).toEqual({ "ws-a": true, global: true });
  });

  it("用户手动收起后，在同一抽屉里换当前对话不会被重新撑开", () => {
    const { result, rerender } = renderHarness();
    act(() => result.current.setExpanded({ "ws-a": false }));
    rerender({ activeThreadId: "a2", activeDrawerKey: "ws-a", threads: ALL });
    expect(result.current.expanded).toEqual({ "ws-a": false });
  });
});
