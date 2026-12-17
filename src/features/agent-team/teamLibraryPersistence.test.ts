import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { LIBRARY_STATUS } from "./constants";
import { teamErrorKey } from "./teamErrors";
import {
  deleteTeamDefinition,
  deleteTeamRole,
  hydrateTeamLibrary,
  saveTeamDefinition,
  saveTeamRole,
  toTeamInput,
} from "./teamLibraryPersistence";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { seedLibrary, TEST_POLICY, testRole, testTeam } from "./teamTestHost";

const initial = useTeamLibraryStore.getState();

beforeEach(() => {
  invokeCmd.mockReset();
  useTeamLibraryStore.setState(initial, true);
});

describe("teamLibraryPersistence", () => {
  it("从宿主读规则、角色库与团队", async () => {
    const role = testRole("r1", "甲");
    const team = testTeam("t1", "r1", ["r2"]);
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.TEAM_POLICY_GET) return Promise.resolve(TEST_POLICY);
      if (cmd === CMD.TEAM_ROLE_LIST) return Promise.resolve([role]);
      if (cmd === CMD.TEAM_LIST) return Promise.resolve([team]);
      return Promise.reject(new Error(cmd));
    });
    await hydrateTeamLibrary();
    expect(useTeamLibraryStore.getState()).toMatchObject({
      status: LIBRARY_STATUS.READY,
      policy: TEST_POLICY,
      roles: [role],
      teams: [team],
    });
  });

  it("新库第一次加载时认领成功就写入预设团队，再标记就绪；未认领到不写", async () => {
    let next = 0;
    invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      if (cmd === CMD.TEAM_POLICY_GET) return Promise.resolve(TEST_POLICY);
      if (cmd === CMD.TEAM_ROLE_LIST || cmd === CMD.TEAM_LIST) return Promise.resolve([]);
      if (cmd === CMD.TEAM_PRESET_SEED_CLAIM) return Promise.resolve(true);
      if (cmd === CMD.TEAM_ROLE_SAVE || cmd === CMD.TEAM_SAVE) {
        const input = (args.role ?? args.team) as Record<string, unknown>;
        next += 1;
        return Promise.resolve({ ...input, id: `id-${next}`, createdAt: 1, updatedAt: 1 });
      }
      return Promise.reject(new Error(cmd));
    });
    await hydrateTeamLibrary();
    const seeded = useTeamLibraryStore.getState();
    expect(seeded.status).toBe(LIBRARY_STATUS.READY);
    expect(seeded.teams.map((team) => team.name)).toEqual([
      "代码团队",
      "产品设计团队",
      "平面设计团队",
    ]);
    expect(seeded.roles).toHaveLength(13);

    invokeCmd.mockClear();
    invokeCmd.mockImplementation((cmd: string) => {
      if (cmd === CMD.TEAM_POLICY_GET) return Promise.resolve(TEST_POLICY);
      if (cmd === CMD.TEAM_ROLE_LIST || cmd === CMD.TEAM_LIST) return Promise.resolve([]);
      if (cmd === CMD.TEAM_PRESET_SEED_CLAIM) return Promise.resolve(false);
      return Promise.reject(new Error(cmd));
    });
    await hydrateTeamLibrary();
    expect(invokeCmd).not.toHaveBeenCalledWith(CMD.TEAM_ROLE_SAVE, expect.anything());
    expect(useTeamLibraryStore.getState()).toMatchObject({
      status: LIBRARY_STATUS.READY,
      roles: [],
      teams: [],
    });
  });

  it("读失败时标记失败，不留半截数据", async () => {
    invokeCmd.mockRejectedValue(new Error("down"));
    await hydrateTeamLibrary();
    expect(useTeamLibraryStore.getState().status).toBe(LIBRARY_STATUS.FAILED);
    expect(useTeamLibraryStore.getState().roles).toEqual([]);
  });

  it("新建角色不带 id，宿主分配后放进角色库", async () => {
    seedLibrary([], []);
    const draft = testRole("", "新角色");
    invokeCmd.mockResolvedValue({ ...draft, id: "host-id", createdAt: 1, updatedAt: 1 });
    await saveTeamRole(draft, true);
    const [, args] = invokeCmd.mock.calls[0];
    expect(args.role.id).toBeNull();
    expect(useTeamLibraryStore.getState().roles.map((role) => role.id)).toEqual(["host-id"]);
  });

  it("还有团队在用的角色不从本地删掉", async () => {
    seedLibrary([testRole("r1", "甲")], []);
    invokeCmd.mockResolvedValue({ deleted: false, blockingTeams: ["研发组"] });
    expect(await deleteTeamRole("r1")).toEqual(["研发组"]);
    expect(useTeamLibraryStore.getState().roles).toHaveLength(1);

    invokeCmd.mockResolvedValue({ deleted: true, blockingTeams: [] });
    expect(await deleteTeamRole("r1")).toEqual([]);
    expect(useTeamLibraryStore.getState().roles).toHaveLength(0);
  });

  it("团队保存与删除以宿主结果为准；宿主拒绝时本地不变", async () => {
    const team = testTeam("t1", "r1", ["r2"]);
    seedLibrary([], [team]);
    invokeCmd.mockResolvedValue({ ...team, allowRecruit: true });
    await saveTeamDefinition({ ...toTeamInput(team), allowRecruit: true });
    expect(useTeamLibraryStore.getState().teams[0].allowRecruit).toBe(true);

    const refusal = new CommandError({
      code: ERROR_CODE.TEAM_TOO_LARGE,
      message: "too large",
      retryable: false,
    });
    invokeCmd.mockRejectedValue(refusal);
    await expect(saveTeamDefinition(toTeamInput(team))).rejects.toBe(refusal);
    expect(teamErrorKey(refusal)).toBe("agentTeam.error.tooLarge");
    expect(useTeamLibraryStore.getState().teams[0].allowRecruit).toBe(true);

    invokeCmd.mockResolvedValue(true);
    await deleteTeamDefinition("t1");
    expect(useTeamLibraryStore.getState().teams).toEqual([]);
  });

  it("发给宿主的团队输入不带时间戳", () => {
    const stored = { ...testTeam("t1", "r1", ["r2"]), createdAt: 1, updatedAt: 2 };
    expect(Object.keys(toTeamInput(stored))).not.toContain("createdAt");
    expect(teamErrorKey(new Error("x"))).toBe("agentTeam.error.generic");
  });
});
