/** 批量操作结果：成功的 id 与失败的 id（附错误信息）。 */
export interface BatchResult {
  done: string[];
  failed: { id: string; error: string }[];
}

/**
 * 按顺序对每个 id 调用一次 `action`；一项失败不影响其余。
 * 顺序执行而不是并发：很多单项接口会改共享状态（当前项、标签页等），并发会互相覆盖。
 */
export async function runBatch(
  ids: readonly string[],
  action: (id: string) => Promise<unknown>,
): Promise<BatchResult> {
  const result: BatchResult = { done: [], failed: [] };
  for (const id of ids) {
    try {
      await action(id);
      result.done.push(id);
    } catch (e) {
      result.failed.push({ id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}
