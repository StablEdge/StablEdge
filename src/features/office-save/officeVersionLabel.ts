import {
  OFFICE_MANUAL_SAVE_ACTION,
  OFFICE_PRE_RESTORE_ACTION,
  OFFICE_PRE_WRITE_ACTION,
} from "./constants";

/** 版本记录里决定展示名的两个字段（宿主 `OfficeVersionRecord` 的子集）。 */
export interface OfficeVersionLabelSource {
  actionName: string;
  toolName: string;
}

const FIXED_LABEL_KEYS: Readonly<Record<string, string>> = {
  [OFFICE_MANUAL_SAVE_ACTION]: "office.version.action.manualSave",
  [OFFICE_PRE_RESTORE_ACTION]: "office.version.action.preRestore",
  [OFFICE_PRE_WRITE_ACTION]: "office.version.action.preWrite",
};

/** 版本来源的可读文案：人工保存、恢复前快照、Agent 写前基线给固定叫法，其余沿用动作 / 工具名。 */
export function officeVersionLabel(
  record: OfficeVersionLabelSource,
  t: (key: string) => string,
): string {
  const key = FIXED_LABEL_KEYS[record.actionName];
  if (key) return t(key);
  return record.actionName || record.toolName;
}
