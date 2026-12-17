/**
 * CI/CD 前端入口（方案 `docs/ability/云端构建方案.md`）：状态栏徽标、运行弹窗、运行详情标签、事件订阅。
 * 左边栏的「CI/CD 对话」抽屉在 `conversations/`，由聊天侧栏直接引用。
 */
export { CicdBadge } from "./CicdBadge";
export { CicdRunDialog } from "./CicdRunDialog";
export { CicdRunTabBody } from "./CicdRunTabBody";
export { isCicdRunTab } from "../../stores/editorTabs";
export { useCicdEvents } from "./cicdEvents";
export { useCicdStore } from "./cicdStore";
