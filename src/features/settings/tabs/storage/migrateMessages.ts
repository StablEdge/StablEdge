import type { TFunction } from "i18next";
import type { MigrateResult } from "../../../../generated/commands";
import { ERROR_CODE, type ErrorCode } from "../../../../platform/errorCodes";
import { isErrorCode } from "../../../../platform/invoke";
import { transientSuccess, type TransientInput } from "../../ui/useTransientMessage";

/**
 * 宿主 `storage_migrate` 的可预期失败码 → `settings` 命名空间文案键（码见
 * `commands::storage::admin_core::codes`，`docs/error-codes.md` §91.2）。没列到的码
 * （`STORAGE_OP_FAILED` 等 I/O 兜底）走 `storage.migrate.failed` 带原因。
 */
const MIGRATE_ERROR_KEYS: ReadonlyArray<readonly [ErrorCode, string]> = [
  [ERROR_CODE.STORAGE_MIGRATE_TARGET_NESTED, "storage.migrate.aliasNested"],
  [ERROR_CODE.STORAGE_MIGRATE_TARGET_NOT_EMPTY, "storage.migrate.targetNotEmpty"],
  [ERROR_CODE.STORAGE_MIGRATE_BUSY, "storage.migrate.busy"],
  [ERROR_CODE.STORAGE_MIGRATE_IN_PROGRESS, "storage.migrate.inProgress"],
  [ERROR_CODE.STORAGE_MIGRATE_VERIFY_FAILED, "storage.migrate.verifyFailed"],
  [ERROR_CODE.STORAGE_MIGRATE_KIND_UNSUPPORTED, "storage.migrate.kindUnsupported"],
];

/** 迁移失败的提示文案（红字）。`t` 须是 `settings` 命名空间。 */
export function migrateErrorMessage(t: TFunction, error: unknown): string {
  const hit = MIGRATE_ERROR_KEYS.find(([code]) => isErrorCode(error, code));
  return hit ? t(hit[1]) : t("storage.migrate.failed", { error: String(error) });
}

/**
 * 迁移成功的提示：`doneText` 打头，按结果字段补说明。
 *
 * - `unchanged`：新旧位置相同，宿主什么都没做；
 * - `backup_path`：知识库旧目录改名成的备份，确认无误后可自行删除；
 * - `old_dir_left` / `plugins_not_restarted`：数据已在新位置，但有收尾没做成，按红字提示
 *   让用户手动处理，不闪成功灰字。
 *
 * `t` 须是 `settings` 命名空间。
 */
export function migrateResultMessage(
  t: TFunction,
  result: MigrateResult | null,
  doneText: string,
): TransientInput {
  if (!result) return transientSuccess(doneText);
  if (result.unchanged) return transientSuccess(t("storage.migrate.unchanged"));
  const notes = [doneText];
  if (result.backup_path) notes.push(t("storage.migrate.backupKept", { path: result.backup_path }));
  const warnings: string[] = [];
  if (result.old_dir_left) {
    warnings.push(t("storage.migrate.oldDirLeft", { path: result.old_dir_left }));
  }
  if (result.plugins_not_restarted.length > 0) {
    warnings.push(
      t("storage.migrate.pluginsNotRestarted", { ids: result.plugins_not_restarted.join(", ") }),
    );
  }
  const text = [...notes, ...warnings].join(" ");
  return warnings.length > 0 ? text : transientSuccess(text);
}
