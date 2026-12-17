import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { replaceStorageFile, uploadStorageFile, type StorageObject } from "../../api/storageApi";
import { classifyStorageError } from "../../api/storageErrors";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { cloudErrorMessage, pathUploadErrorMessage } from "./cloudErrorMessage";

interface CloudUploadOptions {
  /** 上传整体结束后（无论成败）刷新列表，已成功的文件要能马上看到。 */
  onFinished: () => Promise<void>;
  onError: (message: string | null) => void;
}

/** 一个待上传项：选文件框给的 File，或拖入的本机路径（宿主读文件上传）。 */
interface UploadJob {
  name: string;
  run: (signal: AbortSignal) => Promise<unknown>;
  reason: (error: unknown) => string;
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/**
 * 多文件上传：逐个上传、单个失败不打断后续文件，结束后统一刷新并汇总失败项（清单 U3 / S2）。
 * 用户可以随时取消：中止当前请求、跳过剩余文件；续传会话由接口层顺带通知后端取消。
 */
export function useCloudUpload({ onFinished, onError }: CloudUploadOptions) {
  const { t, i18n } = useTranslation("kb");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const replaceTargetRef = useRef<StorageObject | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 只有上传新文件可以取消；替换内容是单次请求，不提供取消。 */
  const [cancellable, setCancellable] = useState(false);

  const cancelUpload = () => {
    abortRef.current?.abort();
    setCancellable(false);
  };

  const runUploads = async (jobs: UploadJob[]) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setCancellable(true);
    setUploading(true);
    onError(null);
    const failures: { name: string; reason: string }[] = [];
    try {
      for (const job of jobs) {
        if (controller.signal.aborted) break;
        try {
          await job.run(controller.signal);
        } catch (error) {
          if (classifyStorageError(error) === "upload_cancelled" || controller.signal.aborted) {
            logger.info(`[CloudKnowledgeView] upload cancelled: ${job.name}`);
            break;
          }
          logger.error("[CloudKnowledgeView] upload failed", error);
          failures.push({ name: job.name, reason: job.reason(error) });
        }
      }
      await onFinished();
      if (failures.length > 0) {
        const names = new Intl.ListFormat(i18n.resolvedLanguage ?? i18n.language).format(
          failures.map((failure) => failure.name),
        );
        onError(t("cloud.upload.partialFailed", { names, reason: failures[0].reason }));
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setCancellable(false);
      setUploading(false);
      setUploadProgress(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const uploadFiles = async (files: FileList | null, parentUuid: string | undefined) => {
    if (!files?.length || !parentUuid) return;
    await runUploads(
      Array.from(files).map((file) => ({
        name: file.name,
        reason: (error) => cloudErrorMessage(t, error),
        run: (signal) => {
          setUploadProgress(t("cloud.upload.hashing", { name: file.name }));
          return uploadStorageFile(
            file,
            parentUuid,
            (completed, parts) => {
              setUploadProgress(
                t("cloud.upload.progress", { name: file.name, completed, total: parts }),
              );
            },
            signal,
          );
        },
      })),
    );
  };

  /**
   * 拖入的本机文件：宿主 `cloud_drive_upload` 读文件上传（大文件不进网页内存）。宿主不报分片进度、
   * 不能中途取消，所以进度按文件计数，取消在当前文件传完后生效。
   */
  const uploadPaths = async (paths: readonly string[], parentUuid: string | undefined) => {
    if (paths.length === 0 || !parentUuid) return;
    await runUploads(
      paths.map((path, index) => {
        const name = baseName(path);
        return {
          name,
          reason: (error) => pathUploadErrorMessage(t, error),
          run: () => {
            setUploadProgress(
              t("cloud.upload.progress", { name, completed: index + 1, total: paths.length }),
            );
            return invokeCmd(CMD.CLOUD_DRIVE_UPLOAD, { path, parentUuid, objectUuid: null });
          },
        };
      }),
    );
  };

  /** 替换入口：先记下目标文件再打开文件选择框（Storage API §5.12）。 */
  const startReplace = (object: StorageObject) => {
    replaceTargetRef.current = object;
    replaceInputRef.current?.click();
  };

  const replaceFile = async (files: FileList | null) => {
    const target = replaceTargetRef.current;
    const file = files?.[0];
    if (!target || !file) return;
    setUploading(true);
    onError(null);
    setUploadProgress(t("cloud.replace.progress", { name: target.name }));
    try {
      await replaceStorageFile(target.uuid, file);
      await onFinished();
    } catch (error) {
      logger.error("[CloudKnowledgeView] replace failed", error);
      onError(cloudErrorMessage(t, error));
    } finally {
      replaceTargetRef.current = null;
      setUploading(false);
      setUploadProgress(null);
      if (replaceInputRef.current) replaceInputRef.current.value = "";
    }
  };

  return {
    fileInputRef,
    replaceInputRef,
    uploading,
    uploadProgress,
    uploadFiles,
    uploadPaths,
    cancellable,
    cancelUpload,
    startReplace,
    replaceFile,
  };
}
