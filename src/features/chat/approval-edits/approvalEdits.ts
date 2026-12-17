/**
 * 确认卡上用户改过的参数（审批协议的 `edits`），按 approvalId 暂存到提交那一刻。
 *
 * 卡片正文（如新建对话的模型下拉）与「允许 / 拒绝」按钮分属不同组件，提交走 chat store 的
 * `submitToolApproval`；放在这里免得为一个可选字段把状态一路穿过通用确认卡。只存用户真改过的
 * 值：改回默认值就删掉，没改过时提交不带 `edits`。sidecar 按工具白名单过滤并重新校验，这里
 * 不做判断。
 */
const pending = new Map<string, Record<string, string>>();

/** 记下（`value` 为 null 时撤销）某张卡上一个参数的改动。 */
export function setApprovalEdit(approvalId: string, key: string, value: string | null): void {
  const current = { ...(pending.get(approvalId) ?? {}) };
  if (value === null) delete current[key];
  else current[key] = value;
  if (Object.keys(current).length === 0) pending.delete(approvalId);
  else pending.set(approvalId, current);
}

/** 取走某张卡的改动（提交时调用，无论批准与否都清掉）；没有改动返回 undefined。 */
export function takeApprovalEdits(approvalId: string): Record<string, string> | undefined {
  const edits = pending.get(approvalId);
  pending.delete(approvalId);
  return edits;
}
