/**
 * 已退役的流：本地已确认取消、这一轮已被撤回。Host 确认 cancelled 之后，事件队列里
 * 仍可能有这条流的迟到帧；分发入口见到退役的 stream_id 直接丢弃，否则它们会按
 * assistantTurnId 重建片段、触发节流落盘，把被撤回的一轮写回内存与数据库。
 */

/** stream_id 全局唯一、不复用；只需记住最近的若干条，防止长时间运行无限增长。 */
export const RETIRED_STREAM_CAPACITY = 256;

const _retired = new Set<string>();

export function retireStream(streamId: string): void {
  if (!streamId || _retired.has(streamId)) return;
  _retired.add(streamId);
  if (_retired.size > RETIRED_STREAM_CAPACITY) {
    const oldest = _retired.values().next().value;
    if (oldest !== undefined) _retired.delete(oldest);
  }
}

export function isStreamRetired(streamId: string | undefined): boolean {
  return !!streamId && _retired.has(streamId);
}
