/**
 * 云盘文件的「打开」入口：按打开方式设置决定应用内预览，还是下载到本机缓存后打开。
 */
import type { StorageObject } from "../../api/storageApi";
import { cloudDownloadPlan, planCloudOpen, type CloudOpenFile } from "./cloudOpen";
import { startCloudOpen } from "./cloudOpenStore";
import { readOpenWithPrefs } from "./openWithPrefs";

/** 云盘列表里单击文件。 */
export function openCloudFile(file: StorageObject, preview: (file: StorageObject) => void): void {
  const plan = planCloudOpen(file, readOpenWithPrefs());
  if (plan.kind === "preview") preview(file);
  else startCloudOpen(file, plan);
}

/** 预览窗里能否「下载到本机后打开」（脚本、可执行类不行）。 */
export function canDownloadAndOpen(file: CloudOpenFile): boolean {
  return cloudDownloadPlan(file, readOpenWithPrefs()) !== null;
}

/** 预览窗里点「下载到本机后打开」；返回是否已开始。 */
export function downloadAndOpen(file: CloudOpenFile): boolean {
  const plan = cloudDownloadPlan(file, readOpenWithPrefs());
  if (!plan) return false;
  startCloudOpen(file, plan);
  return true;
}
