/**
 * 统一列表「类型」「负责」两列与每行一句提示的常量（Q175 D1b 返工，设计稿 v3 第二节）。
 * 统一列表各列的顺序与列宽在 `tableColumns`。
 */
import type { IssueType } from "../../../generated/commands";
import type { ToneTagTone } from "../../../shared/ui/ToneTag";
import type { SettingsTab } from "../../settings/navigation";

/**
 * 类型标签的语义色（不用设计稿里的十六进制色）。键是宿主 `IssueType` 经 codegen 生成的五个值
 *（办公文档 / 会议 / 资料调研 / 代码 / 财务），`Record` 保证一个不漏。
 */
export const ISSUE_TYPE_TONE: Readonly<Record<IssueType, ToneTagTone>> = {
  office: "info",
  meeting: "warning",
  research: "neutral",
  code: "success",
  finance: "warning",
};

/** 下拉里的类型顺序（与宿主枚举同序），由上面的表推出，不另抄一份。 */
export const ISSUE_TYPE_OPTIONS = Object.keys(ISSUE_TYPE_TONE) as readonly IssueType[];

/** 类型文案的 i18n 前缀：`issues.list.type.<key>`。 */
export const ISSUE_TYPE_I18N_PREFIX = "issues.list.type";
/** 「类型」字段名：列表列头、新建对话框、详情属性栏、待接入详情共用一条文案。 */
export const ISSUE_TYPE_LABEL_KEY = "issues.list.column.type";

/** 取不到类型时单元格里显示的占位。 */
export const ISSUE_TYPE_EMPTY = "—";

/** 「接入与研判设置」入口去设置的哪一页（连接与账号 › 派任务进来：收进待办规则与研判模型）。 */
export const INTAKE_SETTINGS_TAB: SettingsTab = "connect.intake";
