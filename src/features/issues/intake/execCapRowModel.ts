/**
 * 任务详情「运行命令」一行要用的数据（宿主方案 v2 的 `IssueExecCapState`）。
 *
 * 生效值、默认值及其原因、手动值、这一条能否手动改，全部由宿主算好返回；这里只整理成界面要的形状，
 * 不自己推算，也不另存一份「能否手动改」的开关（宿主常量 `VERTICAL_SUPERIOR_MANUAL_DENY`）。
 * 字段不全（旧宿主、查询失败）时返回 null，整行不显示。
 */
import type { ExecChoice, ExecDefaultReason, IssueExecCapState } from "../../../generated/commands";

export interface ExecCapRowModel {
  /** 当前生效值。 */
  value: ExecChoice;
  /** 没有手动值时跟随的默认值。 */
  defaultValue: ExecChoice;
  /** 默认值的原因；宿主没给时为 null。 */
  defaultReason: ExecDefaultReason | null;
  /** 本人为这条任务选的值；null 表示跟随默认。界面上的来源说明按它判断，不拿生效值和默认值比。 */
  manual: ExecChoice | null;
  /** 这一条能否手动改；为假时这一行只读。 */
  editable: boolean;
  /** 有手动值时才给「恢复默认值」。 */
  resettable: boolean;
}

export function execCapRowModel(state: IssueExecCapState | null): ExecCapRowModel | null {
  if (!state || state.applicable !== true) return null;
  if (!state.effective || !state.defaultValue) return null;
  const manual = state.manual ?? null;
  return {
    value: state.effective,
    defaultValue: state.defaultValue,
    defaultReason: state.defaultReason ?? null,
    manual,
    editable: state.manualEditable === true,
    resettable: manual !== null,
  };
}
