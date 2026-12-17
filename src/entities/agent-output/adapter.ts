import type { AgentOutputRow } from "../../generated/commands";

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberValue(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** 把宽类型 SSE payload 收窄为生成的 Host 产物契约；旧帧无 id 时不进入全局列表。 */
export function agentOutputRowFromEvent(
  event: Record<string, unknown>,
  fallbackThreadId: string,
  fallbackTurnId: string,
): AgentOutputRow | null {
  const id = stringValue(event.id);
  if (!id) return null;
  return {
    id,
    idempotency_key: stringValue(event.idempotency_key, id),
    workspace_uuid: nullableString(event.workspace_uuid),
    thread_id: stringValue(event.thread_id, fallbackThreadId),
    turn_id: stringValue(event.turn_id, fallbackTurnId),
    stream_id: nullableString(event.stream_id),
    tool_call_id: nullableString(event.tool_call_id),
    file_name: stringValue(event.file_name),
    stored_path: stringValue(event.stored_path),
    file_size: numberValue(event.file_size),
    mime_type: stringValue(event.mime_type),
    title: stringValue(event.title),
    description: stringValue(event.description),
    source: stringValue(event.source),
    primary: typeof event.primary === "boolean" ? event.primary : true,
    created_at: numberValue(event.created_at),
  };
}
