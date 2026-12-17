import { LOCAL_ERROR_CODE } from "../../../entities/errors/localErrorCodes";

export interface ThreadMessagesPage {
  segmentsJson: string;
  hasMore: boolean;
  minSeqNo: number | null;
  maxSeqNo: number | null;
  totalCount: number;
  revision: number;
}

export const THREAD_HYDRATION_ERROR_CODE = LOCAL_ERROR_CODE.THREAD_HYDRATION_FAILED;
export const THREAD_SAVE_ERROR_CODE = LOCAL_ERROR_CODE.THREAD_SAVE_FAILED;

function isNullableFiniteNumber(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

export function parseThreadMessagesPage(value: unknown): ThreadMessagesPage {
  if (!value || typeof value !== "object") {
    throw new Error("THREAD_MESSAGES_PAGE_INVALID: response must be an object");
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row.segmentsJson !== "string" ||
    typeof row.hasMore !== "boolean" ||
    !isNullableFiniteNumber(row.minSeqNo) ||
    !isNullableFiniteNumber(row.maxSeqNo) ||
    typeof row.totalCount !== "number" ||
    !Number.isInteger(row.totalCount) ||
    row.totalCount < 0 ||
    typeof row.revision !== "number" ||
    !Number.isFinite(row.revision)
  ) {
    throw new Error("THREAD_MESSAGES_PAGE_INVALID: malformed response");
  }
  return {
    segmentsJson: row.segmentsJson,
    hasMore: row.hasMore,
    minSeqNo: row.minSeqNo,
    maxSeqNo: row.maxSeqNo,
    totalCount: row.totalCount,
    revision: row.revision,
  };
}
