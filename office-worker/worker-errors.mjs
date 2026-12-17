/**
 * office-worker 结构化错误协议。
 *
 * worker 失败响应形如 `{ id, ok: false, error, code? }`：`code` 只在抛出
 * `OfficeWorkerError` 时出现，宿主 `office_worker/worker_codes.rs` 只透传这里登记过的码，
 * 其余（含不带 code 的普通异常）一律归为 `OFFICE_WORKER_REQUEST_FAILED`。
 * 两侧码值必须一致，登记见 `docs/error-codes.md`「Office 保存与版本」一节。
 */

export const OFFICE_WORKER_ERROR = Object.freeze({
  /** ChangeSet 定位目标（形状、段落、run 等）不存在。 */
  TARGET_NOT_FOUND: "OFFICE_TARGET_NOT_FOUND",
  /** op.kind 不属于该文档类型或尚未实现。 */
  OP_UNSUPPORTED: "OFFICE_OP_UNSUPPORTED",
  /** xlsx：sheet_id / sheet_name 对应的工作表不存在。 */
  SHEET_NOT_FOUND: "OFFICE_SHEET_NOT_FOUND",
  /** xlsx：单元格地址不合法（应形如 B3）。 */
  CELL_REF_INVALID: "OFFICE_CELL_REF_INVALID",
  /** xlsx：新工作表名为空、超长、含非法字符或与现有工作表重名。 */
  SHEET_NAME_INVALID: "OFFICE_SHEET_NAME_INVALID",
  /** xlsx：不能删除工作簿里唯一的工作表。 */
  SHEET_DELETE_LAST: "OFFICE_SHEET_DELETE_LAST",
  /** op 参数不合法（缺必填字段、空公式等）。 */
  OP_INVALID: "OFFICE_OP_INVALID",
  /** docx：修订定位校验不一致（key 对应的修订类型 / 作者 / 日期 / 位置与请求不符），拒绝执行。 */
  REVISION_MISMATCH: "OFFICE_REVISION_MISMATCH",
  /** docx：写后校验不通过（XML 不良构、w:id 重复、批注锚点或 move 区间不成对），拒绝写盘。 */
  WRITE_VALIDATION_FAILED: "OFFICE_WRITE_VALIDATION_FAILED",
  /** xlsx 会话：sessionId 不在会话表里（空闲超时被关、worker 重启）。 */
  XLSX_SESSION_GONE: "OFFICE_XLSX_SESSION_GONE",
  /** xlsx：工作表大到落盘也放不下（超过行索引上限、没有临时目录、磁盘不够）。超过 1 GB 本身先落盘，不报这个码。 */
  XLSX_TOO_LARGE: "OFFICE_XLSX_TOO_LARGE",
  /** xlsx 会话：query kind 或会话能力还没有登记处理器。 */
  XLSX_NOT_IMPLEMENTED: "OFFICE_XLSX_NOT_IMPLEMENTED",
  /** xlsx：zip 结构损坏，或条目解压后 CRC / 长度和目录记录不符。只在 `zip-read.mjs` 抛。 */
  XLSX_ZIP_CORRUPT: "OFFICE_XLSX_ZIP_CORRUPT",
  /** docx：文档开了强制编辑保护（w:documentProtection），本次写入不在保护允许的范围内，拒绝写盘。 */
  DOC_PROTECTED: "OFFICE_DOC_PROTECTED",
});

export class OfficeWorkerError extends Error {
  constructor(code, message) {
    super(`${message}`);
    this.name = "OfficeWorkerError";
    this.code = code;
  }
}

/** 失败响应体：带登记码的错误附 `code` 字段，其余保持旧形状。 */
export function failurePayload(id, error) {
  const payload = { id, ok: false, error: String(error?.message ?? error) };
  if (error instanceof OfficeWorkerError && typeof error.code === "string") payload.code = error.code;
  return payload;
}
