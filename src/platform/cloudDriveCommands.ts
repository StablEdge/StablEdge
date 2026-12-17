/**
 * 云盘下载（`cloud_drive_download`）与上传（`cloud_drive_upload`）命令的 args / result 契约。
 *
 * 与 `cicdCommands.ts` 同样从 `commands.ts` 拆出，经 `interface CommandContracts extends
 * CloudDriveCommandContracts` 合并；命令名常量登记在 `commands.ts` 的 `CMD` 字典。
 *
 * 宿主命令在 `src-tauri/src/commands/file_manager/cloud_drive/command.rs`。本切片未跑
 * `codegen:commands`，`src/generated/commands.ts` 里还没有 `cloudDriveDownload` 签名，所以这里先
 * 按 Rust 签名手写；跑过 codegen 后改为 `P<"cloudDriveDownload">` / `R<"cloudDriveDownload">`
 * 与 `CloudDriveDownloadResult` 生成类型（形状与下方一致，`u64` 按 Number 导出）。
 *
 * 本文件不得 import `commands.ts`（避免循环依赖）。
 */

/** 与 Rust `CloudDriveDownloadResult`（camelCase）同形。 */
export interface CloudDriveDownloadResult {
  /** 写入的本机路径。 */
  path: string;
  /** 服务端文件名（已做本机安全化）。 */
  fileName: string;
  sizeBytes: number;
}

/** 与 Rust `CloudDriveUploadResult`（camelCase）同形；`object` 是服务端对象行，`stat` 时为空。 */
export interface CloudDriveUploadResult {
  path: string;
  fileName: string;
  sizeBytes: number;
  object: unknown;
  deduplicated: boolean;
}

export interface CloudDriveCommandContracts {
  /**
   * 下载云盘文件到用户选的位置；`destPath` 为 `null` 时存到系统下载目录（重名追加 ` (n)`）。
   * 进度复用 `cloud_open_progress` 事件，取消复用 `cloud_open_cancel`。
   */
  cloud_drive_download: {
    args: { objectUuid: string; requestId: string; destPath: string | null };
    result: CloudDriveDownloadResult;
  };
  /**
   * 本机文件上传到云盘目录（`objectUuid` 为 `null`），或替换该文件内容。宿主读文件、8 MiB 分片，
   * 上限 5 GiB；不报进度、不可中途取消。错误码见 `cloudDriveErrorCodes.ts` 的 `CLOUD_DRIVE_UPLOAD_*`。
   */
  cloud_drive_upload: {
    args: { path: string; parentUuid: string | null; objectUuid: string | null };
    result: CloudDriveUploadResult;
  };
}
