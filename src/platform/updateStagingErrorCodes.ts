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

/**
 * Linux 上由更新安装小程序（经 pkexec 提权）安装时的错误码，和宿主 `codes::linux` 一一对齐。
 * 小程序的每一种结果对一个码；码和小程序退出码的对照见 `docs/error-codes.md` §7.2。
 */
export const UPDATE_LINUX_ERROR = {
  /** 这个构建没带更新安装小程序：不支持应用内安装。 */
  UPDATE_LINUX_HELPER_MISSING: "UPDATE_LINUX_HELPER_MISSING",
  /** 系统里没有 pkexec。 */
  UPDATE_LINUX_ELEVATOR_MISSING: "UPDATE_LINUX_ELEVATOR_MISSING",
  /** 小程序 10：调用不对（参数、文件属主、大小）。 */
  UPDATE_LINUX_BAD_REQUEST: "UPDATE_LINUX_BAD_REQUEST",
  /** 小程序 11：签名不对；宿主已丢掉这份安装包。 */
  UPDATE_LINUX_BAD_SIGNATURE: "UPDATE_LINUX_BAD_SIGNATURE",
  /** 小程序 12：包的类型、包名、架构、版本格式不对；宿主已丢掉这份安装包。 */
  UPDATE_LINUX_BAD_PACKAGE: "UPDATE_LINUX_BAD_PACKAGE",
  /** 小程序 13：包的版本不比已装的高；宿主已丢掉这份安装包。 */
  UPDATE_LINUX_NOT_NEWER: "UPDATE_LINUX_NOT_NEWER",
  /** 小程序 14：系统状态不对（查不到已装的包、没有包管理器）。 */
  UPDATE_LINUX_SYSTEM_STATE: "UPDATE_LINUX_SYSTEM_STATE",
  /** 小程序 15：签名用的密钥这个版本不认识。 */
  UPDATE_LINUX_UNKNOWN_KEY: "UPDATE_LINUX_UNKNOWN_KEY",
  /** 小程序 16：用户把包锁住不升。 */
  UPDATE_LINUX_PACKAGE_HELD: "UPDATE_LINUX_PACKAGE_HELD",
  /** 小程序 20：包管理器一直被占用；稍后可以重试，界面不自动重试。 */
  UPDATE_LINUX_PKG_MANAGER_BUSY: "UPDATE_LINUX_PKG_MANAGER_BUSY",
  /** 小程序 21：没装上，旧版还在；`message` 带包管理器输出的最后一段。 */
  UPDATE_LINUX_INSTALL_FAILED: "UPDATE_LINUX_INSTALL_FAILED",
  /** 小程序 22：磁盘空间不够。 */
  UPDATE_LINUX_NO_SPACE: "UPDATE_LINUX_NO_SPACE",
  /** 小程序 23：装到一半，要手动安装；`message` 带包管理器输出的最后一段。 */
  UPDATE_LINUX_INSTALL_INCOMPLETE: "UPDATE_LINUX_INSTALL_INCOMPLETE",
  /** 小程序 30：已有一个小程序在跑。 */
  UPDATE_LINUX_HELPER_BUSY: "UPDATE_LINUX_HELPER_BUSY",
  /** pkexec 126：用户在授权框点了取消。 */
  UPDATE_LINUX_AUTH_CANCELLED: "UPDATE_LINUX_AUTH_CANCELLED",
  /** pkexec 127：没有权限、授权出错或系统里没有授权代理。 */
  UPDATE_LINUX_AUTH_FAILED: "UPDATE_LINUX_AUTH_FAILED",
  /** 小程序没写出看得懂的结果，或给了这个版本不认识的码。 */
  UPDATE_LINUX_UNKNOWN_RESULT: "UPDATE_LINUX_UNKNOWN_RESULT",
} as const;

export type UpdateLinuxErrorCode = (typeof UPDATE_LINUX_ERROR)[keyof typeof UPDATE_LINUX_ERROR];
