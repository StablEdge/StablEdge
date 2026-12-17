import { beforeEach, describe, expect, it } from "vitest";
import { PERSIST_KEY } from "../../../platform/storage";
import { useCompositeMembersShownStore } from "./compositeMembersShownStore";

const GROUP_A = "group-a";
const GROUP_B = "group-b";

function shown(): string[] {
  return useCompositeMembersShownStore.getState().shown;
}

describe("compositeMembersShownStore", () => {
  beforeEach(() => {
    useCompositeMembersShownStore.setState({ shown: [] });
  });

  it("默认闭眼：没有任何组被记为睁开", () => {
    expect(shown()).toEqual([]);
  });

  it("toggle 两次回到原状", () => {
    const { toggle } = useCompositeMembersShownStore.getState();
    toggle(GROUP_A);
    expect(shown()).toEqual([GROUP_A]);
    toggle(GROUP_A);
    expect(shown()).toEqual([]);
  });

  it("持久化键等于 PERSIST_KEY.SIDEBAR_COMPOSITE_MEMBERS_V1", () => {
    expect(useCompositeMembersShownStore.persist.getOptions().name).toBe(
      PERSIST_KEY.SIDEBAR_COMPOSITE_MEMBERS_V1,
    );
  });

  it("读回时过滤脏值：非字符串、空串、重复项、非数组", () => {
    const merge = useCompositeMembersShownStore.persist.getOptions().merge!;
    const current = useCompositeMembersShownStore.getState();
    const dirty = [GROUP_A, 1, null, "", GROUP_A, { x: 1 }, GROUP_B];
    expect(merge({ shown: dirty }, current).shown).toEqual([GROUP_A, GROUP_B]);
    expect(merge({ shown: "group-a" }, current).shown).toEqual([]);
    expect(merge(undefined, current).shown).toEqual([]);
  });

  it("prune 删掉已不存在的组", () => {
    useCompositeMembersShownStore.setState({ shown: [GROUP_A, GROUP_B] });
    useCompositeMembersShownStore.getState().prune(new Set([GROUP_B, "other"]));
    expect(shown()).toEqual([GROUP_B]);
  });

  it("prune 传空集合时不清理", () => {
    useCompositeMembersShownStore.setState({ shown: [GROUP_A] });
    useCompositeMembersShownStore.getState().prune(new Set());
    expect(shown()).toEqual([GROUP_A]);
  });
});
