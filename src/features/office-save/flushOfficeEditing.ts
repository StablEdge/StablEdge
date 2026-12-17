import { OFFICE_EDITOR_ATTR } from "./constants";

/**
 * 让 Office 编辑器里正在编辑的输入先失焦提交，再等一轮让模型更新与草稿写入完成。
 *
 * PPTX / DOCX 段落、XLSX 公式栏都在失焦时才把文本写进模型；不先失焦的话，
 * Ctrl+S、关闭标签、Alt+F4 时最后一段输入会被漏掉。焦点不在 Office 编辑器里时不动。
 */
export async function flushOfficeEditing(): Promise<void> {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.closest(`[${OFFICE_EDITOR_ATTR}]`)) return;
  active.blur();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}
