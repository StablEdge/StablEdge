/**
 * 项目重定位域（0.4.7）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`；调用方一律经 `ERROR_CODE.*`
 * 引用。与宿主 `workspace_relocate_preview` / `workspace_reconcile_confirm` 的 codes 对齐，登记见
 * `docs/error-codes.md` §64。details 字段经 `SerializableErrorDetails`（camelCase）读取。
 */
export const WORKSPACE_RELOCATE_ERROR = {
  /** 要重定位的项目 uuid 已不存在（多半在别的窗口删了）；提示后刷新项目清单。 */
  WORKSPACE_RELOCATE_TARGET_NOT_FOUND: "WORKSPACE_RELOCATE_TARGET_NOT_FOUND",
  /** 选的不是可访问的目录。 */
  WORKSPACE_RELOCATE_NOT_DIRECTORY: "WORKSPACE_RELOCATE_NOT_DIRECTORY",
  /** 只支持本地项目（SSH 与联调组不支持；联调组逐个重定位成员）。 */
  WORKSPACE_RELOCATE_KIND_UNSUPPORTED: "WORKSPACE_RELOCATE_KIND_UNSUPPORTED",
  /** 目录里的 `.sd` 属于另一个项目；`details.markerUuid`，本账号认得时另有 `details.markerWorkspaceName`。 */
  WORKSPACE_RELOCATE_MARKER_MISMATCH: "WORKSPACE_RELOCATE_MARKER_MISMATCH",
  /** 目录已登记为别的项目；`details.conflictUuids`。 */
  WORKSPACE_RELOCATE_PATH_CLAIMED: "WORKSPACE_RELOCATE_PATH_CLAIMED",
  /** 项目名下有对话在运行（两个入口的 move 都查）；`details.runningThreadIds`，结束后可重试。 */
  WORKSPACE_RELOCATE_THREAD_RUNNING: "WORKSPACE_RELOCATE_THREAD_RUNNING",
  /** 预览后目录或库状态变了，重新预览。 */
  WORKSPACE_RELOCATE_PLAN_STALE: "WORKSPACE_RELOCATE_PLAN_STALE",
} as const;
