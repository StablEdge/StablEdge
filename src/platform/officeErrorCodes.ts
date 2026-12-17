/**
 * office 域（office-worker 读写 + Office 版本）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与宿主 `src-tauri/src/office_worker/types.rs::codes`、`commands/office_version.rs::codes`
 * 一一对齐；调用方一律经 `ERROR_CODE.OFFICE_*` 引用。登记见 `docs/error-codes.md`「Office 保存与版本」一节。
 */
export const OFFICE_ERROR = {
  /** office-worker 进程拉不起来或已退出（运行时缺失 / 启动失败）。 */
  OFFICE_WORKER_UNAVAILABLE: "OFFICE_WORKER_UNAVAILABLE",
  /** office-worker 处理请求失败（解析 / 应用 ChangeSet 出错、超时）。 */
  OFFICE_WORKER_REQUEST_FAILED: "OFFICE_WORKER_REQUEST_FAILED",
  /** 请求体不合法：data URL 解不开、ChangeSet 与文档类型不符等。 */
  OFFICE_INVALID_PAYLOAD: "OFFICE_INVALID_PAYLOAD",
  /** 读写原文件失败（被其他程序占用、无权限、磁盘满）。 */
  OFFICE_IO_FAILED: "OFFICE_IO_FAILED",
  /**
   * xlsx 会话打开时路径被文件安全网关拒绝，且只因「受限模式下不在允许范围内」；私有目录等其余拒绝仍是
   * OFFICE_IO_FAILED。前端据此静默改用旧编辑器（office-xlsx/XlsxEditorBody.tsx）。
   */
  OFFICE_PATH_DENIED: "OFFICE_PATH_DENIED",
  /** 版本列表 / 恢复失败（版本缓存损坏、目标版本不存在、恢复前快照失败）。 */
  OFFICE_VERSION_FAILED: "OFFICE_VERSION_FAILED",
  /** Agent 写前备份原文件（`pre_write` 基线）失败，本次未写入；宿主 `office_version/codes.rs`。 */
  OFFICE_PRE_WRITE_BASELINE_FAILED: "OFFICE_PRE_WRITE_BASELINE_FAILED",
  // ---- worker 结构化错误码（`{error, code}` 协议），宿主 `office_worker/worker_codes.rs` 透传 ----
  /** ChangeSet 定位目标（形状、段落、run 等）不存在。 */
  OFFICE_TARGET_NOT_FOUND: "OFFICE_TARGET_NOT_FOUND",
  /** op.kind 不属于该文档类型或尚未实现。 */
  OFFICE_OP_UNSUPPORTED: "OFFICE_OP_UNSUPPORTED",
  /** xlsx：工作表不存在。 */
  OFFICE_SHEET_NOT_FOUND: "OFFICE_SHEET_NOT_FOUND",
  /** xlsx：单元格地址不合法。 */
  OFFICE_CELL_REF_INVALID: "OFFICE_CELL_REF_INVALID",
  /** xlsx：新工作表名不合法或重名。 */
  OFFICE_SHEET_NAME_INVALID: "OFFICE_SHEET_NAME_INVALID",
  /** xlsx：不能删除唯一的工作表。 */
  OFFICE_SHEET_DELETE_LAST: "OFFICE_SHEET_DELETE_LAST",
  /** op 参数不合法（缺必填字段、空公式等）。 */
  OFFICE_OP_INVALID: "OFFICE_OP_INVALID",
  /** docx：逐条接受 / 拒绝的修订与重新扫描结果对不上，需重新 inspect。 */
  OFFICE_REVISION_MISMATCH: "OFFICE_REVISION_MISMATCH",
  /** docx：批注 / 修订写入后自检不通过，整批不落盘。 */
  OFFICE_WRITE_VALIDATION_FAILED: "OFFICE_WRITE_VALIDATION_FAILED",
  /** xlsx 会话不存在（空闲超时被关、worker 重启）；前端自动重开并重放草稿。 */
  OFFICE_XLSX_SESSION_GONE: "OFFICE_XLSX_SESSION_GONE",
  /** xlsx：工作表大到落盘也放不下（超过 1 GB 的先落盘），提示用外部程序打开。 */
  OFFICE_XLSX_TOO_LARGE: "OFFICE_XLSX_TOO_LARGE",
  /** xlsx 会话：query kind 或会话能力还没有登记处理器。 */
  OFFICE_XLSX_NOT_IMPLEMENTED: "OFFICE_XLSX_NOT_IMPLEMENTED",
  /** xlsx：zip 结构损坏，或条目解压后 CRC / 长度不符；提示文件已损坏。 */
  OFFICE_XLSX_ZIP_CORRUPT: "OFFICE_XLSX_ZIP_CORRUPT",
  /** docx：文档开了强制编辑保护，本次写入不在保护允许的范围内，整批不落盘。 */
  OFFICE_DOC_PROTECTED: "OFFICE_DOC_PROTECTED",
  /** docx：Agent 入口拦下需要用户单独审批的 op（全部接受/拒绝修订、删批注），整批未写；宿主自产，不经 worker。 */
  OFFICE_OP_REQUIRES_APPROVAL: "OFFICE_OP_REQUIRES_APPROVAL",
  /** xlsx：保存时底稿指纹（base_hash）和磁盘不一致，文件打开后被改过，整批未写；宿主自产，不经 worker。 */
  OFFICE_XLSX_BASE_CHANGED: "OFFICE_XLSX_BASE_CHANGED",
} as const;
