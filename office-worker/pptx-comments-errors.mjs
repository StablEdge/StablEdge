/** PPT 批注写入的结构化错误（码值见 worker-errors.mjs）。 */
import { OFFICE_WORKER_ERROR, OfficeWorkerError } from "./worker-errors.mjs";

export function commentNotFound(commentId) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.TARGET_NOT_FOUND, `comment_id ${commentId} not found on slide`);
}

export function commentOpInvalid(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_INVALID, message);
}

export function commentOpUnsupported(message) {
  return new OfficeWorkerError(OFFICE_WORKER_ERROR.OP_UNSUPPORTED, message);
}
