/**
 * 项目规则文件的名字和大小上限，与宿主 `src-tauri/src/security/rule_proposal/constants.rs`
 * 的 `TARGET_FILE_NAME` / `OVERRIDE_FILE_NAME` / `FORMAL_FILE_NAMES` / `MAX_CONTENT_BYTES` 一致；
 * 那边改了这里跟着改（超限宿主会拒写，这里只是提前提示）。
 */
export const RULE_TARGET_FILE_NAME = "AGENTS.md";
export const RULE_OVERRIDE_FILE_NAME = "AGENTS.override.md";

/** 能新建、能编辑的规范文件名（精确大小写）。 */
export const RULE_FORMAL_FILE_NAMES: readonly string[] = [
  RULE_OVERRIDE_FILE_NAME,
  RULE_TARGET_FILE_NAME,
];

/** 单个规则文件的字节上限（UTF-8）。 */
export const RULE_FILE_MAX_BYTES = 32 * 1024;
