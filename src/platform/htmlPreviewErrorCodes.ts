/**
 * html_preview 域错误码，与宿主 `src-tauri/src/html_preview/constants.rs` 一一对齐。
 * 登记见 `docs/error-codes.md`「HTML 脚本预览」一节。
 *
 * 不并入 `errorCodes.ts`：开不了脚本预览时前端只是退回静态预览并给出重试，不走通用错误提示。
 */
export const HTML_PREVIEW_ERROR = {
  /** 预览端口还没绑好（宿主刚启动）；可重试。 */
  HTML_PREVIEW_UNAVAILABLE: "HTML_PREVIEW_UNAVAILABLE",
  /** 不是 `.html` / `.htm` 文件。 */
  HTML_PREVIEW_NOT_HTML: "HTML_PREVIEW_NOT_HTML",
  /** 受保护目录，或文件直接放在盘符根下；只能静态预览。 */
  HTML_PREVIEW_PATH_DENIED: "HTML_PREVIEW_PATH_DENIED",
} as const;

export type HtmlPreviewErrorCode = (typeof HTML_PREVIEW_ERROR)[keyof typeof HTML_PREVIEW_ERROR];
