// @vitest-environment jsdom
/**
 * 回归：候选列表变短后，对外暴露的选中项下标必须跟着收敛。
 *
 * 越界的下标有两个后果——菜单里没有任何一项高亮，以及回车时
 * `filteredSkills[idx].name` / `insertMention(undefined)` 直接抛异常。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listeners: Array<() => void> = [];

vi.mock("../../platform/listen", () => ({
  listenUiEvent: (_event: string, cb: () => void) => {
    listeners.push(cb);
    return Promise.resolve(() => {});
  },
}));

vi.mock("../../api/client", () => ({
  apiClient: {
    get: vi.fn().mockResolvedValue({ data: [] }),
    getEnterprise: vi.fn().mockResolvedValue({ items: [], truncated: false }),
  },
}));
// 同事候选会先读企业 token；不 mock 时真 authManager 构造期会走上面的 listen mock。
vi.mock("../../api/auth", () => ({ authManager: { getEnterpriseToken: () => null } }));

const fetchSkillList = vi.fn();
vi.mock("./chatHelpers", () => ({ fetchSkillList: () => fetchSkillList() }));

import { useChatAutocomplete } from "./useChatAutocomplete";

function skills(n: number) {
  return Array.from({ length: n }, (_, i) => ({ name: `skill-${i}`, description: "" }));
}

function setup() {
  const editableRef = createRef<HTMLDivElement>();
  return renderHook(() => useChatAutocomplete({ editableRef, syncFromDom: () => "" }));
}

describe("useChatAutocomplete 选中项下标", () => {
  beforeEach(() => {
    listeners.length = 0;
    fetchSkillList.mockReset();
  });

  it("技能列表被 SKILLS_CHANGED 换短后，下标夹到最后一项而不是越界", async () => {
    fetchSkillList.mockResolvedValue(skills(5));
    const { result } = setup();
    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(5));

    act(() => result.current.setSkillMenuIdx(4));
    expect(result.current.skillMenuIdx).toBe(4);

    fetchSkillList.mockResolvedValue(skills(2));
    await act(async () => {
      listeners.forEach((cb) => cb());
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(2));

    expect(result.current.skillMenuIdx).toBe(1);
    expect(result.current.filteredSkills[result.current.skillMenuIdx]).toBeDefined();
  });

  it("列表为空时下标归零，不会退化成负数", async () => {
    fetchSkillList.mockResolvedValue(skills(3));
    const { result } = setup();
    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(3));

    act(() => result.current.setSkillMenuIdx(2));
    fetchSkillList.mockResolvedValue([]);
    await act(async () => {
      listeners.forEach((cb) => cb());
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(0));

    expect(result.current.skillMenuIdx).toBe(0);
  });

  it("每次打开 # 菜单都会重读 Skill，补偿安装事件竞态", async () => {
    fetchSkillList.mockResolvedValueOnce(skills(1));
    const { result } = setup();
    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(1));

    fetchSkillList.mockResolvedValueOnce(skills(2));
    act(() => result.current.setShowSkillMenu(true));

    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(2));
    expect(fetchSkillList).toHaveBeenCalledTimes(2);
  });

  it("较早的慢响应不会覆盖安装后的新列表", async () => {
    let resolveFirst!: (value: ReturnType<typeof skills>) => void;
    fetchSkillList
      .mockImplementationOnce(
        () =>
          new Promise<ReturnType<typeof skills>>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(skills(2));
    const { result } = setup();

    act(() => result.current.setShowSkillMenu(true));
    await waitFor(() => expect(result.current.filteredSkills).toHaveLength(2));

    await act(async () => {
      resolveFirst(skills(1));
      await Promise.resolve();
    });
    expect(result.current.filteredSkills).toHaveLength(2);
  });
});
