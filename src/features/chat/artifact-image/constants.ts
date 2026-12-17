/** 登记产出物的隐藏工具名，与 sidecar `artifact_constants.ARTIFACT_REPORT_TOOL_NAME` 一致。 */
export const TOOL_NAME_ARTIFACT_REPORT = "artifact_report";

/**
 * Windows 扩展长度路径前缀（`\\?\`）。宿主规范化后的路径可能带它，工具结果文本里的路径
 * 可能不带；比较是否同一张图时先去掉。
 */
export const WINDOWS_VERBATIM_PATH_PREFIX = "\\\\?\\";
