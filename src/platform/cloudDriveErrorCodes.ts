/**
 * cloud_drive 域（云盘下载 / 另存为、上传 / 替换）错误码，由 `errorCodes.ts` 展开进 `ERROR_CODE`。
 * 与宿主 `src-tauri/src/commands/file_manager/cloud_drive/mod.rs` 的 `codes` 一一对齐；
 * 登记见 `docs/error-codes.md` §12.2（下载）与 §12.3（上传）。
 */
export const CLOUD_DRIVE_ERROR = {
  /** 取元数据 / 下载 / 写盘失败，或没有可用的系统下载目录。 */
  CLOUD_DRIVE_DOWNLOAD_FAILED: "CLOUD_DRIVE_DOWNLOAD_FAILED",
  /** 307 跳转目标不在对象存储白名单里。 */
  CLOUD_DRIVE_REDIRECT_BLOCKED: "CLOUD_DRIVE_REDIRECT_BLOCKED",
  /** 307 跳转目标不是 https。 */
  CLOUD_DRIVE_REDIRECT_INSECURE: "CLOUD_DRIVE_REDIRECT_INSECURE",
  /** 文件超过下载上限。 */
  CLOUD_DRIVE_TOO_LARGE: "CLOUD_DRIVE_TOO_LARGE",
  /** 用户取消了下载（不是失败，不提示）。 */
  CLOUD_DRIVE_CANCELLED: "CLOUD_DRIVE_CANCELLED",
  /** 云盘上传 / 替换：失败（可重试）/ 超 5 GiB / 服务端拒绝。 */
  CLOUD_DRIVE_UPLOAD_FAILED: "CLOUD_DRIVE_UPLOAD_FAILED",
  CLOUD_DRIVE_UPLOAD_TOO_LARGE: "CLOUD_DRIVE_UPLOAD_TOO_LARGE",
  CLOUD_DRIVE_UPLOAD_REJECTED: "CLOUD_DRIVE_UPLOAD_REJECTED",
} as const;
