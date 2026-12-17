/**
 * 对话产物（docs/手机随行配对方案.md §6.15）：`artifact.list` 与对话摘要里的 `artifacts`。
 *
 * 列表直接查 `agent_output_list`（`user.db.output` 是真源），不发本机路径；文件本身由宿主按
 * `file.download.*` 分块下发（src-tauri/src/mobile/download.rs）。
 */
import type { MobileAck } from "../../api/mobile";
import { useChatStore } from "../../stores/chatStore";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { ACK, fail, str, type Body } from "./bridgeAck";

export const ARTIFACT_PAGE_LIMIT = 50;
const ARTIFACT_DEFAULT_LIMIT = 20;

export type MobileArtifact = {
  id: string;
  conversation_id: string;
  name: string;
  title: string;
  mime: string;
  size: number;
  source: string;
  /** Unix 秒。 */
  created_at: number;
};

export type ArtifactsSummary = { count: number; latest_at: number };

/** 整数秒；个别来源给的是毫秒或带小数的秒（手机按整数严格解码，出小数整条摘要会被丢掉）。 */
const toSeconds = (value: unknown): number => {
  const n = typeof value === "number" && Number.isFinite(value) ? value : 0;
  return Math.floor(n > 1e12 ? n / 1000 : n);
};

/** 摘要里的产物计数：只对打开过（已加载产物）的对话有；没有产物时为 undefined。 */
export function artifactsSummary(threadId: string): ArtifactsSummary | undefined {
  const outputs = useChatStore.getState().fileOutputsByThread[threadId];
  if (!outputs?.length) return undefined;
  const latest = outputs.reduce((max, item) => Math.max(max, toSeconds(item.created_at)), 0);
  return { count: outputs.length, latest_at: latest };
}

/** `artifact.list {conversation_id, cursor?, limit?}`：新到旧分页；`cursor` 是上一页给的 `next_cursor`。 */
export async function handleArtifactList(body: Body): Promise<MobileAck> {
  const threadId = str(body.conversation_id);
  if (!useChatStore.getState().threads.some((thread) => thread.id === threadId)) {
    return fail(ACK.NOT_FOUND);
  }
  const raw = typeof body.limit === "number" ? Math.floor(body.limit) : ARTIFACT_DEFAULT_LIMIT;
  const limit = Math.min(ARTIFACT_PAGE_LIMIT, Math.max(1, raw));
  const offset = Number.parseInt(str(body.cursor) || "0", 10);
  if (!Number.isInteger(offset) || offset < 0) return fail(ACK.BAD_REQUEST, "bad cursor");
  let rows;
  try {
    rows = await invokeCmd(CMD.AGENT_OUTPUT_LIST, { threadId });
  } catch {
    return fail(ACK.INTERNAL, "could not read the artifact list");
  }
  const sorted = [...rows].sort((a, b) => b.created_at - a.created_at || b.id.localeCompare(a.id));
  const items: MobileArtifact[] = sorted.slice(offset, offset + limit).map((row) => ({
    id: row.id,
    conversation_id: row.thread_id,
    name: row.file_name,
    title: row.title,
    mime: row.mime_type,
    size: row.file_size,
    source: row.source,
    created_at: toSeconds(row.created_at),
  }));
  const next = offset + limit < sorted.length ? String(offset + limit) : undefined;
  return { ok: true, body: { items, ...(next ? { next_cursor: next } : {}) } };
}
