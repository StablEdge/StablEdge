import { BUILD_CAPS } from "../../platform/buildFlavor";

/**
 * 首次配置的步骤顺序；Me 在「访问范围」和「确认」之间多一步「接入模型」（可跳过，用户 12-12 定）。
 * mac 分支在「访问范围」之后多一步「系统通知授权」（保护清单 §36），两个形态都有。
 */
export const ONBOARDING_STEPS = BUILD_CAPS.LOCAL_MODEL_CORE
  ? (["paths", "scope", "notification", "model", "confirm"] as const)
  : (["paths", "scope", "notification", "confirm"] as const);
