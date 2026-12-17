import { describe, expect, it } from "vitest";
import { ROLE_CAPABILITY } from "./constants";
import { testRole, testTeam } from "./teamTestHost";
import {
  buildRoleExport,
  buildTeamExport,
  parseTeamTransfer,
  parseTransferText,
  serializeTransfer,
  TEAM_TRANSFER_FORMAT,
  TEAM_TRANSFER_SCHEMA_VERSION,
  TeamTransferError,
  TRANSFER_ERROR_KEY,
} from "./teamTransferFormat";
import type { TeamRole } from "./types";

const NOW = new Date("2026-11-11T08:00:00.000Z");
const ROLE_KEYS = [
  "appearance",
  "capability",
  "description",
  "model",
  "name",
  "ref",
  "rolePrompt",
  "tools",
];

/** 宿主返回的角色带着时间戳；再塞几个不该出现在文件里的字段，确认只按白名单写出。 */
function storedRole(id: string, name: string): TeamRole {
  return Object.assign(testRole(id, name), {
    createdAt: 1,
    updatedAt: 2,
    apiKey: "sk-secret",
    token: "bearer-secret",
    knowledgeDir: "C:\\Users\\me\\AppData\\Roaming\\StablEdge\\team\\roles\\x",
  });
}

function errorOf(action: () => unknown): TeamTransferError {
  try {
    action();
  } catch (error) {
    if (error instanceof TeamTransferError) return error;
    throw error;
  }
  throw new Error("expected TeamTransferError");
}

describe("teamTransferFormat 导出", () => {
  it("单个角色：带格式与版本号，只写白名单字段，不带本机 id、凭据与路径", () => {
    const role = { ...storedRole("r-local-1", " 程序员 "), model: "gpt-x", rolePrompt: "写代码" };
    const file = buildRoleExport(role, NOW);
    expect(file).toMatchObject({
      format: TEAM_TRANSFER_FORMAT,
      schemaVersion: TEAM_TRANSFER_SCHEMA_VERSION,
      kind: "role",
      exportedAt: NOW.toISOString(),
    });
    expect(file.team).toBeUndefined();
    expect(Object.keys(file.roles[0]).sort()).toEqual(ROLE_KEYS);
    expect(file.roles[0]).toMatchObject({ name: "程序员", model: "gpt-x", rolePrompt: "写代码" });
    const text = serializeTransfer(file);
    for (const secret of ["r-local-1", "sk-secret", "bearer-secret", "AppData", "createdAt"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("整个团队：负责人与成员用文件内引用，团队字段同样不带本机 id", () => {
    const roles = [
      storedRole("lead-id", "负责人"),
      storedRole("m1-id", "甲"),
      storedRole("m2-id", "乙"),
    ];
    const team = Object.assign(testTeam("team-id", "lead-id", ["m1-id", "m2-id"]), {
      name: "研发组",
      createdAt: 9,
    });
    const file = buildTeamExport(team, new Map(roles.map((role) => [role.id, role])), NOW);
    expect(file.kind).toBe("team");
    expect(file.roles.map((role) => [role.ref, role.name])).toEqual([
      ["role-1", "负责人"],
      ["role-2", "甲"],
      ["role-3", "乙"],
    ]);
    expect(file.team).toEqual({
      name: "研发组",
      description: "",
      leadRef: "role-1",
      memberRefs: ["role-2", "role-3"],
      limits: { budgetTokens: 200_000 },
      allowRecruit: false,
    });
    const text = serializeTransfer(file);
    for (const local of ["lead-id", "m1-id", "team-id", "createdAt", "sk-secret"]) {
      expect(text).not.toContain(local);
    }
  });

  it("团队里有角色已不在角色库时不导出半截团队", () => {
    const team = testTeam("t1", "lead", ["gone"]);
    const lead = testRole("lead", "负责人");
    expect(errorOf(() => buildTeamExport(team, new Map([["lead", lead]]))).i18nKey).toBe(
      TRANSFER_ERROR_KEY.ROLE_MISSING,
    );
  });
});

describe("teamTransferFormat 读入", () => {
  const roleFile = () => JSON.parse(serializeTransfer(buildRoleExport(testRole("r", "甲"), NOW)));

  it("导出的文件原样读回；带 BOM 也认，多余字段忽略", () => {
    const raw = { ...roleFile(), extra: true };
    const file = parseTransferText(`\uFEFF${JSON.stringify(raw)}`);
    expect(file.roles[0]).toMatchObject({ name: "甲", capability: ROLE_CAPABILITY.READONLY });
    expect(file).not.toHaveProperty("extra");
  });

  it("缺外观时按名字给一个预设，缺描述和提示词时为空", () => {
    const raw = roleFile();
    delete raw.roles[0].appearance;
    delete raw.roles[0].description;
    delete raw.roles[0].rolePrompt;
    const [role] = parseTeamTransfer(raw).roles;
    expect(role.appearance.shape).toBeTruthy();
    expect(role).toMatchObject({ description: "", rolePrompt: "" });
  });

  it("不是 JSON、不是本格式、版本不符，各自给出明确提示", () => {
    expect(errorOf(() => parseTransferText("{oops")).i18nKey).toBe(TRANSFER_ERROR_KEY.JSON);
    expect(errorOf(() => parseTeamTransfer([1, 2])).i18nKey).toBe(TRANSFER_ERROR_KEY.FORMAT);
    expect(errorOf(() => parseTeamTransfer({ format: "other" })).i18nKey).toBe(
      TRANSFER_ERROR_KEY.FORMAT,
    );
    const future = errorOf(() => parseTeamTransfer({ ...roleFile(), schemaVersion: 2 }));
    expect(future.i18nKey).toBe(TRANSFER_ERROR_KEY.VERSION);
    expect(future.params).toEqual({ version: "2", supported: TEAM_TRANSFER_SCHEMA_VERSION });
    const missing = { ...roleFile() };
    delete missing.schemaVersion;
    expect(errorOf(() => parseTeamTransfer(missing)).i18nKey).toBe(TRANSFER_ERROR_KEY.VERSION);
  });

  type RawFile = { kind: unknown; roles: Record<string, unknown>[] };
  const cases: [string, (raw: RawFile) => void, string][] = [
    ["kind", (raw) => (raw.kind = "office"), "kind"],
    ["空角色", (raw) => (raw.roles = []), "roles"],
    ["能力档位", (raw) => (raw.roles[0].capability = "root"), "roles[0].capability"],
    ["工具不是字符串", (raw) => (raw.roles[0].tools = ["ok", 3]), "roles[0].tools[1]"],
    ["名称为空", (raw) => (raw.roles[0].name = "  "), "roles[0].name"],
    ["模型类型", (raw) => (raw.roles[0].model = 42), "roles[0].model"],
    ["外观部件", (raw) => (raw.roles[0].appearance = { shape: "x" }), "roles[0].appearance.color"],
  ];
  it.each(cases)("字段非法（%s）时指出是哪个字段", (_label, mutate, field) => {
    const raw = roleFile() as RawFile;
    mutate(raw);
    const error = errorOf(() => parseTeamTransfer(raw));
    expect(error.i18nKey).toBe(TRANSFER_ERROR_KEY.FIELD);
    expect(error.params.field).toBe(field);
  });

  it("团队文件：引用必须指向文件里的角色，负责人不能兼成员", () => {
    const roles = [testRole("a", "负责人"), testRole("b", "甲")];
    const base = () =>
      JSON.parse(
        serializeTransfer(
          buildTeamExport(testTeam("t", "a", ["b"]), new Map(roles.map((role) => [role.id, role]))),
        ),
      );
    expect(parseTeamTransfer(base()).team?.memberRefs).toEqual(["role-2"]);
    const unknownRef = base();
    unknownRef.team.memberRefs = ["role-9"];
    expect(errorOf(() => parseTeamTransfer(unknownRef)).params.field).toBe("team.memberRefs[0]");
    const leadAsMember = base();
    leadAsMember.team.memberRefs = ["role-1"];
    expect(errorOf(() => parseTeamTransfer(leadAsMember)).params.field).toBe("team.memberRefs");
    const noTeam = base();
    delete noTeam.team;
    expect(errorOf(() => parseTeamTransfer(noTeam)).params.field).toBe("team");
    const badBudget = base();
    badBudget.team.limits.budgetTokens = -1;
    expect(errorOf(() => parseTeamTransfer(badBudget)).params.field).toBe(
      "team.limits.budgetTokens",
    );
  });
});
