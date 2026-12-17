/** `ChatThreadViewProbe` 的挂载 / 卸载计数（按 threadId，空白视图记为 `draft`）。 */
export const threadViewCounts = {
  mounts: {} as Record<string, number>,
  unmounts: {} as Record<string, number>,
};

export function resetThreadViewCounts() {
  threadViewCounts.mounts = {};
  threadViewCounts.unmounts = {};
}

export const PROBE_DRAFT_ID = "draft";
