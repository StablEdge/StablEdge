/**
 * update_staging 域（更新安装包后台下载与安装）错误码。
 * 与宿主 `src-tauri/src/update_staging/codes.rs` 一一对齐，登记见 `docs/error-codes.md` §7.2。
 * 没有展开进 `ERROR_CODE`：`errorCodes.ts` 已超行数上限，不再增加行数；调用方直接引用本文件。
 */
export const UPDATE_STAGING_ERROR = {
  /** 当前构建没有配置更新通道。 */
  UPDATE_STAGING_NOT_CONFIGURED: "UPDATE_STAGING_NOT_CONFIGURED",
  /** 已有一次后台下载在进行，或安装包已交给安装器、应用正在退出。 */
  UPDATE_STAGING_IN_PROGRESS: "UPDATE_STAGING_IN_PROGRESS",
  /** 界面要的版本现在不是更新服务器给出的版本；要先重新检查更新。 */
  UPDATE_STAGING_VERSION_UNAVAILABLE: "UPDATE_STAGING_VERSION_UNAVAILABLE",
  /** 查询更新、下载或验签失败。 */
  UPDATE_STAGING_DOWNLOAD_FAILED: "UPDATE_STAGING_DOWNLOAD_FAILED",
  /** 更新包不是单个可执行安装包，或当前平台不支持后台下载。 */
  UPDATE_STAGING_PACKAGE_UNSUPPORTED: "UPDATE_STAGING_PACKAGE_UNSUPPORTED",
  /** 取不到缓存目录，或安装包写不进去。 */
  UPDATE_STAGING_WRITE_FAILED: "UPDATE_STAGING_WRITE_FAILED",
  /** 要安装的版本没有下载好，或磁盘上的文件已经不是下载时那一份。 */
  UPDATE_STAGED_NOT_FOUND: "UPDATE_STAGED_NOT_FOUND",
  /** 安装包进程启动失败；应用不退出。 */
  UPDATE_STAGED_LAUNCH_FAILED: "UPDATE_STAGED_LAUNCH_FAILED",
} as const;

export type UpdateStagingErrorCode =
  (typeof UPDATE_STAGING_ERROR)[keyof typeof UPDATE_STAGING_ERROR];
