/**
 * html_annotation 域错误码，与宿主 `src-tauri/src/html_annotation/mod.rs` 一一对齐。
 * 登记见 `docs/error-codes.md`「HTML 预览注释」一节。
 *
 * 不并入 `errorCodes.ts`：截图失败在前端只决定「带不带截图」，不走通用错误提示。
 */
export const HTML_ANNOTATION_ERROR = {
  /** 当前平台没有 WebView 原生快照（非 Windows）；静默跳过截图。 */
  HTML_ANNOTATION_CAPTURE_UNSUPPORTED: "HTML_ANNOTATION_CAPTURE_UNSUPPORTED",
  /** 快照 / 解码 / 编码 / 落盘失败；跳过截图。 */
  HTML_ANNOTATION_CAPTURE_FAILED: "HTML_ANNOTATION_CAPTURE_FAILED",
  /** 编码后超过单张上限；降质量重试一次。 */
  HTML_ANNOTATION_CAPTURE_TOO_LARGE: "HTML_ANNOTATION_CAPTURE_TOO_LARGE",
  /** 截图区域或 threadId 不合法。 */
  HTML_ANNOTATION_INVALID_REGION: "HTML_ANNOTATION_INVALID_REGION",
} as const;

export type HtmlAnnotationErrorCode =
  (typeof HTML_ANNOTATION_ERROR)[keyof typeof HTML_ANNOTATION_ERROR];
