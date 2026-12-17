import { describe, expect, it } from "vitest";
import type { CicdInput, CicdRun, CicdRunUpdate } from "../../generated/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import {
  checkInputs,
  cicdErrorNotice,
  accountLabel,
  formatBytes,
  initialInputValues,
  isTerminal,
  joinRepoPath,
  notifyDedupeKey,
  preflightVerdict,
  runMeta,
  shouldNotify,
  without,
} from "./cicdLogic";

const RUN: CicdRun = {
  id: "42",
  number: 7,
  name: "Build",
  configPath: ".github/workflows/build.yml",
  branch: "main",
  commit: "abc1234def",
  event: "push",
  state: "success",
  webUrl: null,
  createdAt: null,
  updatedAt: null,
  attempt: 1,
};

function update(previous: CicdRunUpdate["previous"], state: CicdRun["state"]): CicdRunUpdate {
  return {
    repoRoot: "D:\\proj",
    origin: "push",
    threadId: null,
    run: { ...RUN, state },
    commit: RUN.commit,
    previous,
  };
}

function input(patch: Partial<CicdInput> & Pick<CicdInput, "name" | "kind">): CicdInput {
  return { description: null, required: false, default: null, options: [], ...patch };
}

describe("运行状态与通知", () => {
  it("只有 success / failed / canceled / skipped 算终态", () => {
    expect(isTerminal("success")).toBe(true);
    expect(isTerminal("failed")).toBe(true);
    expect(isTerminal("running")).toBe(false);
    expect(isTerminal("manual")).toBe(false);
    expect(isTerminal(null)).toBe(false);
  });

  it("只在进入终态时通知一次", () => {
    expect(shouldNotify(update("running", "failed"))).toBe(true);
    expect(shouldNotify(update(null, "success"))).toBe(true);
    expect(shouldNotify(update("queued", "running"))).toBe(false);
    expect(shouldNotify(update("failed", "failed"))).toBe(false);
    expect(shouldNotify(update("success", "failed"))).toBe(false);
    expect(shouldNotify({ ...update("running", "failed"), run: null })).toBe(false);
  });

  it("去重键按运行与终态区分，多窗口共用", () => {
    expect(notifyDedupeKey(update("running", "failed"))).toBe("cicd:42:failed");
  });
});

describe("触发参数表单", () => {
  const inputs = [
    input({ name: "env", kind: "choice", options: ["staging", "prod"] }),
    input({ name: "dry", kind: "boolean" }),
    input({ name: "count", kind: "number", default: "2" }),
    input({ name: "tag", kind: "string", required: true }),
  ];

  it("初始值：默认值优先，布尔缺省 false，选项缺省第一项", () => {
    expect(initialInputValues(inputs)).toEqual({
      env: "staging",
      dry: "false",
      count: "2",
      tag: "",
    });
  });

  it("必填为空、数字不合法都会被标出；空值不发给平台", () => {
    const result = checkInputs(inputs, { env: "prod", dry: "true", count: "x", tag: " " });
    expect(result.missing).toEqual(["tag"]);
    expect(result.invalid).toEqual(["count"]);
    expect(result.values).toEqual({ env: "prod", dry: "true", count: "x" });
    expect(checkInputs(inputs, { tag: "v1", count: "3" })).toEqual({
      values: { tag: "v1", count: "3" },
      missing: [],
      invalid: [],
    });
  });

  it("运行前检查：block 不能运行，warn 需要确认", () => {
    expect(preflightVerdict(null)).toEqual({ blocked: false, needsAck: false });
    expect(
      preflightVerdict({
        branch: "main",
        checks: [
          { kind: "unpushed_commits", level: "warn", count: 2, runId: null },
          { kind: "dirty_worktree", level: "info", count: 1, runId: null },
        ],
      }),
    ).toEqual({ blocked: false, needsAck: true });
    expect(
      preflightVerdict({
        branch: "main",
        checks: [{ kind: "branch_unpublished", level: "block", count: null, runId: null }],
      }).blocked,
    ).toBe(true);
  });
});

describe("错误码映射与路径", () => {
  it("CICD_* 走 cicd.error.<码>，FORGE_* 沿用 Git 状态栏文案", () => {
    const cicd = new CommandError({
      code: ERROR_CODE.CICD_READ_ONLY,
      message: "m",
      retryable: false,
    });
    expect(cicdErrorNotice(cicd)).toMatchObject({
      key: `cicd.error.${ERROR_CODE.CICD_READ_ONLY}`,
      detail: "m",
    });
    const forge = new CommandError({
      code: ERROR_CODE.FORGE_ACCOUNT_REQUIRED,
      message: "m",
      retryable: false,
    });
    expect(cicdErrorNotice(forge).key).toBe(
      `gitActions.error.${ERROR_CODE.FORGE_ACCOUNT_REQUIRED}`,
    );
    expect(cicdErrorNotice(new Error("x")).key).toBe("gitActions.error.generic");
  });

  it("相对路径拼到仓库根，保留根的分隔符风格", () => {
    expect(joinRepoPath("D:\\proj\\", "src/a.ts")).toBe("D:\\proj\\src\\a.ts");
    expect(joinRepoPath("/home/u/proj", "/src/a.ts")).toBe("/home/u/proj/src/a.ts");
  });

  it("字节数显示", () => {
    expect(accountLabel("github|github.com|me")).toBe("me@github.com");
    expect(accountLabel("weird")).toBe("weird");
    expect(formatBytes(null)).toBe("");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });

  it("运行副标题：缺的项跳过，时间无法解析时不显示", () => {
    expect(runMeta({ ...RUN, createdAt: null }, "en-US")).toBe("#7 · main · push");
    expect(runMeta({ number: null, branch: null, event: null, createdAt: "bad" }, "en-US")).toBe(
      "",
    );
    const withTime = runMeta({ ...RUN, createdAt: "2026-10-26T04:00:00Z" }, "en-US");
    expect(withTime.startsWith("#7 · main · push · ")).toBe(true);
  });

  it("without：键不存在时返回原对象", () => {
    const record = { a: 1, b: 2 };
    expect(without(record, "c")).toBe(record);
    expect(without(record, "a")).toEqual({ b: 2 });
  });
});
