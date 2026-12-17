import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../../platform/commands";

const invokeCmd = vi.hoisted(() => vi.fn());
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd,
}));

import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { ROLE_CAPABILITY } from "./constants";
import { saveTeamRole } from "./teamLibraryPersistence";
import { useTeamLibraryStore } from "./teamLibraryStore";
import { seedLibrary, TEST_POLICY, testRole, testTeam } from "./teamTestHost";
import {
  buildRoleExport,
  buildTeamExport,
  TeamTransferError,
  TRANSFER_ERROR_KEY,
  type TeamTransferFile,
} from "./teamTransferFormat";
import {
  planTeamImport,
  runTeamImport,
  uniqueName,
  type ImportContext,
} from "./teamTransferImport";
import type { TeamRole } from "./types";

const initial = useTeamLibraryStore.getState();
let nextId = 0;

/** 宿主替身：保存时分配 id 并原样返回。 */
function acceptSaves() {
  invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    if (cmd === CMD.TEAM_ROLE_SAVE || cmd === CMD.TEAM_SAVE) {
      const input = (args.role ?? args.team) as Record<string, unknown>;
      nextId += 1;
      return Promise.resolve({ ...input, id: input.id ?? `new-${nextId}` });
    }
    return Promise.reject(new Error(cmd));
  });
}

function context(roles: TeamRole[] = [], modelKeys = ["model-a"]): ImportContext {
  const state = useTeamLibraryStore.getState();
  return { policy: TEST_POLICY, roles, teams: state.teams, modelKeys };
}

function teamFile(): TeamTransferFile {
  const lead = { ...testRole("l", "负责人"), model: "model-a" };
  const member = testRole("m", "甲");
  return buildTeamExport(testTeam("t", "l", ["m"]), new Map([lead, member].map((r) => [r.id, r])));
}

async function importFile(file: TeamTransferFile, modelKeys?: string[]) {
  const roles = useTeamLibraryStore.getState().roles;
  return runTeamImport(planTeamImport(file, context(roles, modelKeys)));
}

beforeEach(() => {
  invokeCmd.mockReset();
  nextId = 0;
  useTeamLibraryStore.setState(initial, true);
  seedLibrary([], []);
  acceptSaves();
});

describe("teamTransferImport", () => {
  it("导入单个角色：不带原 id 交给宿主新建，进角色库", async () => {
    const outcome = await importFile(buildRoleExport(testRole("foreign-id", "程序员")));
    const [, args] = invokeCmd.mock.calls[0];
    expect(args.role).toMatchObject({ id: null, name: "程序员" });
    expect(outcome).toMatchObject({ roles: [{ name: "程序员" }], team: null, failure: null });
    expect(useTeamLibraryStore.getState().roles.map((role) => role.id)).toEqual(["new-1"]);
  });

  it("导入团队：先建角色，再按新 id 建团队", async () => {
    const outcome = await importFile(teamFile());
    const teamCall = invokeCmd.mock.calls.find(([cmd]) => cmd === CMD.TEAM_SAVE);
    expect(teamCall?.[1].team).toMatchObject({
      id: null,
      leadRoleId: "new-1",
      memberRoleIds: ["new-2"],
      limits: { budgetTokens: 200_000 },
    });
    expect(outcome.team?.name).toBe("团队t");
    expect(useTeamLibraryStore.getState().teams).toHaveLength(1);
  });

  it("重名时改名为「名字 (2)」「名字 (3)」，团队名同理", async () => {
    seedLibrary([testRole("x1", "甲"), testRole("x2", "甲 (2)")], [testTeam("t0", "x1", ["x2"])]);
    useTeamLibraryStore.setState((state) => ({
      teams: state.teams.map((team) => ({ ...team, name: "团队t" })),
    }));
    const outcome = await importFile(teamFile());
    expect(outcome.roles.map((role) => [role.originalName, role.name])).toEqual([
      ["负责人", "负责人"],
      ["甲", "甲 (3)"],
    ]);
    expect(outcome.team).toEqual({ name: "团队t (2)", originalName: "团队t" });
  });

  it("改名后仍不超过名称上限", () => {
    const long = "长".repeat(40);
    const renamed = uniqueName(long, new Set([long]), 40);
    expect(Array.from(renamed)).toHaveLength(40);
    expect(renamed.endsWith(" (2)")).toBe(true);
  });

  it("本机没有的工具和模型：先去掉再导入，标出缺失能力，不中断", async () => {
    const role = {
      ...testRole("r", "画师"),
      capability: ROLE_CAPABILITY.READONLY,
      tools: ["text_file", "terminal", "plugin_only_tool"],
      model: "model-gone",
    };
    const outcome = await importFile(buildRoleExport(role));
    const [, args] = invokeCmd.mock.calls[0];
    expect(args.role).toMatchObject({ tools: ["text_file"], model: null });
    const missing = { tools: ["terminal", "plugin_only_tool"], model: "model-gone" };
    expect(outcome.roles[0].missing).toEqual(missing);
    expect(useTeamLibraryStore.getState().importMissing).toEqual({ "new-1": missing });

    // 在编辑器里保存过就算看过了，标记消失。
    const saved = useTeamLibraryStore.getState().roles[0];
    await saveTeamRole(saved, false);
    expect(useTeamLibraryStore.getState().importMissing).toEqual({});
  });

  it("模型目录还没读到时不判模型缺失，原样保留", async () => {
    const role = { ...testRole("r", "甲"), model: "model-z" };
    const outcome = await importFile(buildRoleExport(role), []);
    expect(outcome.roles[0].missing).toEqual({ tools: [], model: null });
    expect(invokeCmd.mock.calls[0][1].role.model).toBe("model-z");
  });

  it("不合宿主策略的文件整体拒绝，一个都不写", () => {
    const longName = buildRoleExport(testRole("r", "名".repeat(41)));
    const tooLong = (() => {
      try {
        planTeamImport(longName, context());
      } catch (error) {
        return error;
      }
    })();
    expect(tooLong).toBeInstanceOf(TeamTransferError);
    expect((tooLong as TeamTransferError).params.field).toBe("roles[0].name");

    const crowd = teamFile();
    crowd.team!.memberRefs = Array.from({ length: 12 }, (_, i) => `m${i}`);
    crowd.roles.push(...crowd.team!.memberRefs.map((ref) => ({ ...crowd.roles[1], ref })));
    expect(() => planTeamImport(crowd, context())).toThrow(TRANSFER_ERROR_KEY.TEAM_TOO_LARGE);

    const budget = teamFile();
    budget.team!.limits.budgetTokens = 10;
    expect(() => planTeamImport(budget, context())).toThrow(TRANSFER_ERROR_KEY.BUDGET);
    expect(invokeCmd).not.toHaveBeenCalled();
  });

  it("宿主中途拒绝时停下，交回已导入的角色和原因", async () => {
    const refusal = new CommandError({
      code: ERROR_CODE.TEAM_TOO_SMALL,
      message: "too small",
      retryable: false,
    });
    invokeCmd.mockImplementation((cmd: string, args: Record<string, unknown>) =>
      cmd === CMD.TEAM_SAVE
        ? Promise.reject(refusal)
        : Promise.resolve({ ...(args.role as object), id: `r-${invokeCmd.mock.calls.length}` }),
    );
    const outcome = await importFile(teamFile());
    expect(outcome.roles).toHaveLength(2);
    expect(outcome.team).toBeNull();
    expect(outcome.failure).toBe(refusal);
  });
});
