import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import type { MigrateResult } from "../../../../generated/commands";
import { ERROR_CODE } from "../../../../platform/errorCodes";
import { CommandError } from "../../../../platform/invoke";
import { migrateErrorMessage, migrateResultMessage } from "./migrateMessages";

/** 回显键名和参数，断言只看用到了哪条文案。 */
const t = ((key: string, options?: Record<string, unknown>) =>
  options ? `${key}${JSON.stringify(options)}` : key) as unknown as TFunction;

function result(fields: Partial<MigrateResult>): MigrateResult {
  return {
    success: true,
    files_moved: 1,
    unchanged: false,
    backup_path: null,
    old_dir_left: null,
    plugins_not_restarted: [],
    ...fields,
  };
}

function commandError(code: string): CommandError {
  return new CommandError({ code, message: code, retryable: false });
}

describe("migrateResultMessage", () => {
  it("没有结果时只给完成文案（成功灰字）", () => {
    expect(migrateResultMessage(t, null, "done")).toEqual({ kind: "success", text: "done" });
  });

  it("新旧位置相同给 unchanged", () => {
    expect(migrateResultMessage(t, result({ unchanged: true }), "done")).toEqual({
      kind: "success",
      text: "storage.migrate.unchanged",
    });
  });

  it("知识库旧目录改名备份时带上备份路径，仍是成功", () => {
    const message = migrateResultMessage(t, result({ backup_path: "D:/kb.bak" }), "done");
    expect(message).toEqual({
      kind: "success",
      text: expect.stringContaining("storage.migrate.backupKept"),
    });
    expect(JSON.stringify(message)).toContain("D:/kb.bak");
  });

  it("旧目录没收尾或插件没重启时按红字（纯字符串）给出", () => {
    const left = migrateResultMessage(t, result({ old_dir_left: "D:/old" }), "done");
    expect(typeof left).toBe("string");
    expect(left).toContain("storage.migrate.oldDirLeft");

    const plugins = migrateResultMessage(
      t,
      result({ plugins_not_restarted: ["a.plugin", "b.plugin"] }),
      "done",
    );
    expect(typeof plugins).toBe("string");
    expect(plugins).toContain("a.plugin, b.plugin");
  });
});

describe("migrateErrorMessage", () => {
  it("细分码各有文案", () => {
    const cases: Array<[string, string]> = [
      [ERROR_CODE.STORAGE_MIGRATE_TARGET_NESTED, "storage.migrate.aliasNested"],
      [ERROR_CODE.STORAGE_MIGRATE_TARGET_NOT_EMPTY, "storage.migrate.targetNotEmpty"],
      [ERROR_CODE.STORAGE_MIGRATE_BUSY, "storage.migrate.busy"],
      [ERROR_CODE.STORAGE_MIGRATE_IN_PROGRESS, "storage.migrate.inProgress"],
      [ERROR_CODE.STORAGE_MIGRATE_VERIFY_FAILED, "storage.migrate.verifyFailed"],
      [ERROR_CODE.STORAGE_MIGRATE_KIND_UNSUPPORTED, "storage.migrate.kindUnsupported"],
    ];
    for (const [code, key] of cases) {
      expect(migrateErrorMessage(t, commandError(code))).toBe(key);
    }
  });

  it("其它失败带原因走 failed", () => {
    expect(migrateErrorMessage(t, commandError(ERROR_CODE.STORAGE_OP_FAILED))).toContain(
      "storage.migrate.failed",
    );
    expect(migrateErrorMessage(t, new Error("boom"))).toContain("boom");
  });
});
