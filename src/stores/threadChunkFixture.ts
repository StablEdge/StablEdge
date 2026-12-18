/** 测试宿主：生成一批或完整的读回结果，不在生产代码里模拟桥契约。 */
import type { CMD, ContractResult } from "../platform/commands";

type Chunk = ContractResult<typeof CMD.THREAD_MESSAGES_LOAD_CHUNK>;

export function singleChunk(rows: readonly unknown[], revision: number): Chunk {
  return { segmentsJson: JSON.stringify(rows), nextOrd: null, revision, totalCount: rows.length };
}

/** 第一批返回后才在内存库里插入改动，下一批必须从更新过的库里读。 */
export function readFixtureChunk(
  data: string,
  revision: number,
  args: unknown,
  hooks: { onLoad: (() => void) | null },
): Chunk {
  const rows: unknown[] = JSON.parse(data);
  const cursor = (args as { afterOrd: number | null }).afterOrd;
  const effect = hooks.onLoad;
  hooks.onLoad = null;
  effect?.();
  if (cursor !== null) {
    return { ...singleChunk(rows.slice(cursor + 1), revision), totalCount: null };
  }
  if (effect && rows.length > 1) {
    return { ...singleChunk(rows.slice(0, 1), revision), totalCount: rows.length, nextOrd: 0 };
  }
  return singleChunk(rows, revision);
}
