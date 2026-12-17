/**
 * 把知识库的云盘文件预览弹窗登记给云盘链接（登记槽见 `cloudPreviewModalSlot`）。
 *
 * 由 main.tsx 在挂载 React 前调用；`CloudLink` 因此不必静态引用弹窗，断开它经编辑器预览绕回
 * markdownConfig 的模块循环。不在 vitest setup 里装：那会让每个单测都加载编辑器整条依赖链；
 * 要用预览的单测自己调本函数（见 CloudLink.test.tsx）。
 */
import { CloudFilePreviewModal } from "../../../components/KnowledgeBase/CloudFilePreviewModal";
import { registerCloudPreviewModal } from "./cloudPreviewModalSlot";

/** 幂等：重复调用登记的都是同一个组件。 */
export function installCloudFilePreview(): void {
  registerCloudPreviewModal(CloudFilePreviewModal);
}
