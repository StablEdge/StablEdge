/** 完整业务历史，不是渲染页。每块在宿主的同一个读事务里取 revision 与正文。 */
import { CMD, type ContractResult } from "../platform/commands";
import { isCurrentAccountScopeGeneration } from "../platform/accountScope";
import { invokeCmd } from "../platform/invoke";

const MAX_ATTEMPTS = 2;
const INCOMPLETE = "THREAD_HYDRATION_INCOMPLETE";
const CHANGED = "THREAD_HYDRATION_REVISION_CHANGED";

type Chunk = ContractResult<typeof CMD.THREAD_MESSAGES_LOAD_CHUNK>;
interface Snapshot {
  rows: unknown[];
  revision: number;
}

/** 不允许混合格式或残缺段被当成旧消息迁移，随后拿迁移结果覆盖原历史。 */
function rowFormat(value: unknown): "segment" | "legacy" {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(INCOMPLETE);
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || !row.id || typeof row.content !== "string") {
    throw new Error(INCOMPLETE);
  }
  if ("segType" in row || "seqNo" in row || "turnId" in row) {
    if (
      typeof row.threadId !== "string" ||
      typeof row.turnId !== "string" ||
      typeof row.segType !== "string" ||
      typeof row.role !== "string" ||
      !Number.isFinite(row.seqNo) ||
      !Number.isFinite(row.createdAt)
    ) {
      throw new Error(INCOMPLETE);
    }
    return "segment";
  }
  if ((row.role !== "user" && row.role !== "assistant") || !Number.isFinite(row.timestamp)) {
    throw new Error(INCOMPLETE);
  }
  return "legacy";
}

function appendChunk(rows: unknown[], chunk: Chunk, after: number | null, total: number) {
  if (typeof chunk.segmentsJson !== "string") throw new Error(INCOMPLETE);
  const batch: unknown = JSON.parse(chunk.segmentsJson);
  if (!Array.isArray(batch)) throw new Error(INCOMPLETE);
  const next = chunk.nextOrd;
  if (next !== null && (!Number.isSafeInteger(next) || next <= (after ?? -1) || !batch.length)) {
    throw new Error(INCOMPLETE);
  }
  const size = rows.length + batch.length;
  if (next === null ? size !== total : size >= total) return false;
  const format = size ? rowFormat(rows[0] ?? batch[0]) : null;
  for (const row of batch) {
    if (rowFormat(row) !== format) throw new Error(INCOMPLETE);
    rows.push(row);
  }
  return true;
}

/** 版本变化或数量不符时只返回失败原因，不让下一轮持有已读的段。 */
async function readAttempt(
  threadId: string,
  generation: number,
  active: () => boolean,
): Promise<Snapshot | typeof CHANGED | typeof INCOMPLETE | null> {
  const rows: unknown[] = [];
  let afterOrd: number | null = null;
  let total = 0;
  let revision = 0;
  do {
    if (!active() || !isCurrentAccountScopeGeneration(generation)) return null;
    const chunk: Chunk = await invokeCmd(CMD.THREAD_MESSAGES_LOAD_CHUNK, { threadId, afterOrd });
    if (!active() || !isCurrentAccountScopeGeneration(generation)) return null;
    if (!Number.isSafeInteger(chunk.revision) || chunk.revision < 0) throw new Error(INCOMPLETE);
    if (afterOrd === null) {
      const count = chunk.totalCount;
      if (count === null || !Number.isSafeInteger(count) || count < 0) throw new Error(INCOMPLETE);
      total = count;
      revision = chunk.revision;
    } else if (revision !== chunk.revision) {
      return CHANGED;
    }
    if (!appendChunk(rows, chunk, afterOrd, total)) return INCOMPLETE;
    afterOrd = chunk.nextOrd;
  } while (afterOrd !== null);
  return { rows, revision };
}

/** 只返回完整快照。保持 ord 拼接顺序，后续标准化按 seqNo、createdAt 稳定排序一次。 */
export async function readThreadChunks(threadId: string, generation: number, active = () => true) {
  let failure: typeof CHANGED | typeof INCOMPLETE = INCOMPLETE;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const snapshot = await readAttempt(threadId, generation, active);
    if (!isCurrentAccountScopeGeneration(generation)) return null;
    if (typeof snapshot !== "string") return snapshot;
    failure = snapshot;
  }
  throw new Error(failure);
}
