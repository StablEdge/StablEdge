/**
 * 云盘链接「预览」弹窗的登记槽：`CloudLink` 只从这里取弹窗组件，不直接引用 `CloudFilePreviewModal`。
 *
 * 断开 markdownConfig → CloudLink → CloudFilePreviewModal → EditorBody → MarkdownPreview → markdownConfig
 * 的模块循环：弹窗由 `installCloudFilePreview()` 登记进来。注入点只有一个：应用唯一的入口 main.tsx
 * （index.html；宿主各窗口都是它的路由），在挂载前调用；`installCloudPreview.test.ts` 守着「所有
 * createRoot 入口都要装」。没登记时（只会出现在不走 main.tsx 的单测里）点预览不抛错、不弹窗，
 * 并记一条 warn，不静默。
 */
import type { ComponentType } from "react";
import type { StorageObject } from "../../../api/storageTypes";
import { logger } from "../../../platform/log";

export interface CloudPreviewModalProps {
  file: StorageObject;
  onClose: () => void;
}

export type CloudPreviewModalComponent = ComponentType<CloudPreviewModalProps>;

let registered: CloudPreviewModalComponent | null = null;
let warned = false;

/** 登记（或用 null 清掉）预览弹窗组件；后登记的覆盖先登记的。 */
export function registerCloudPreviewModal(component: CloudPreviewModalComponent | null): void {
  registered = component;
  warned = false;
}

/** 当前登记的预览弹窗组件；没登记时为 null。 */
export function cloudPreviewModal(): CloudPreviewModalComponent | null {
  return registered;
}

/** 用户点了预览：有弹窗返回 true；没登记时记一次 warn（同一次登记状态下只记一次）并返回 false。 */
export function canOpenCloudPreview(): boolean {
  if (registered) return true;
  if (!warned) {
    warned = true;
    logger.warn("[cloud-link] 预览弹窗未登记（入口没调 installCloudFilePreview），本次不弹窗");
  }
  return false;
}
