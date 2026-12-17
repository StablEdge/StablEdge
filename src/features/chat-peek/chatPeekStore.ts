/**
 * 对话临时预览窗的状态与动作。
 *
 * 预览窗不自带文档模型：文件 / 网页都借编辑器 store 里的同一个标签承载（Monaco model、
 * 脏标记、保存、WebView 生命周期全部复用），预览窗只记「借的是哪个标签、是不是自己
 * 新开的」。因此「固定」只需亮起编辑器栏并激活该标签；关闭时只回收自己新开、且没有
 * 未保存修改的标签，用户原本就开着的标签原样留在编辑器里。
 */
import { create } from "zustand";
import { useEditorStore } from "../../stores/editorStore";
import { isBrowserTab, isFileTab, normalizeBrowserUrl } from "../../stores/editorTabs";
import { resolveWorkspacePath } from "../../stores/workspacePath";
import {
  readChatPaneHiddenFlags,
  writeChatPaneHiddenFlags,
} from "../chat-workspace/chatPaneVisibility";

export const CHAT_PEEK_KIND = {
  FILE: "file",
  WEB: "web",
} as const;

export type ChatPeekTarget = {
  kind: (typeof CHAT_PEEK_KIND)[keyof typeof CHAT_PEEK_KIND];
  /** 编辑器 store 中承载内容的标签 id（文件标签即绝对路径）。 */
  tabId: string;
  /** 标签是否由预览窗新开；只有这种标签才在关闭预览时回收。 */
  ownsTab: boolean;
  /** 打开预览前编辑器的激活标签，回收后还原，隐藏的编辑器栏回来时停在原处。 */
  previousActiveKey: string | null;
};

/** 行范围；函数形式在文件读入后按正文计算（如按改动内容定位首个改动行）。 */
export type ChatPeekRange =
  | { start: number; end: number }
  | ((content: string) => { start: number; end: number } | null);

interface ChatPeekState {
  target: ChatPeekTarget | null;
  /**
   * 每次打开递增。外部点击关闭用它识别「这次点击本身打开了另一个预览」：同一次点击里
   * 先由入口替换内容，冒泡到 document 时序号已变，不能再把新预览关掉。
   */
  openSeq: number;
  /** 关闭时发现新开的文件标签有未保存修改，等待用户确认放弃。 */
  confirmingDiscard: boolean;
}

export const useChatPeekStore = create<ChatPeekState>()(() => ({
  target: null,
  openSeq: 0,
  confirmingDiscard: false,
}));

function findTab(tabId: string) {
  return useEditorStore.getState().tabs.find((tab) => tab.id === tabId);
}

function isDirtyFileTab(tabId: string): boolean {
  const tab = findTab(tabId);
  return !!tab && isFileTab(tab) && tab.dirty;
}

/** 归还预览借用的标签；`keepDirty` 时有未保存修改的标签留在编辑器里，不丢内容。 */
function releaseTarget(target: ChatPeekTarget, keepDirty: boolean): void {
  const editor = useEditorStore.getState();
  if (target.ownsTab && findTab(target.tabId)) {
    if (keepDirty && isDirtyFileTab(target.tabId)) return;
    editor.closeTab(target.tabId);
  }
  const previous = target.previousActiveKey;
  if (previous && previous !== target.tabId && findTab(previous)) {
    useEditorStore.getState().setActive(previous);
  }
}

function replaceTarget(next: ChatPeekTarget): void {
  const current = useChatPeekStore.getState().target;
  if (current && current.tabId !== next.tabId) releaseTarget(current, true);
  useChatPeekStore.setState((s) => ({
    target: next,
    openSeq: s.openSeq + 1,
    confirmingDiscard: false,
  }));
}

/** 按编辑器里已读入的正文解析行范围（函数形式的范围需要正文才能算）。 */
export function resolveFileRange(path: string, range: ChatPeekRange) {
  if (typeof range !== "function") return range;
  const editor = useEditorStore.getState();
  const tab = editor.tabs.find((t) => isFileTab(t) && t.path === path);
  const content = tab && isFileTab(tab) ? (editor.documentContentByPath[path] ?? tab.content) : "";
  return range(content);
}

/** 在预览窗里打开文件；同一文件重复点击只重新定位。 */
export async function openFilePeek(requestedPath: string, range?: ChatPeekRange): Promise<void> {
  const path = resolveWorkspacePath(requestedPath);
  const current = useChatPeekStore.getState().target;
  const editor = useEditorStore.getState();
  if (current?.tabId === path && findTab(path)) {
    useChatPeekStore.setState((s) => ({ openSeq: s.openSeq + 1 }));
  } else {
    const existed = editor.tabs.some((tab) => isFileTab(tab) && tab.path === path);
    replaceTarget({
      kind: CHAT_PEEK_KIND.FILE,
      tabId: path,
      ownsTab: !existed,
      previousActiveKey: current?.previousActiveKey ?? editor.activeKey,
    });
  }
  // 不激活：激活项会被隐藏着的编辑器栏渲染，等于在看不见的地方再挂一个 Monaco。
  await useEditorStore.getState().openFile(path, { activate: false });
  if (!range) return;
  const resolved = resolveFileRange(path, range);
  if (resolved) {
    useEditorStore.getState().revealRange(path, resolved.start, resolved.end, { activate: false });
  }
}

/** 在预览窗里打开网页；不激活编辑器标签，避免隐藏的编辑器栏也去挂同一个 WebView。 */
export function openWebPeek(url: string): void {
  const normalized = normalizeBrowserUrl(url) ?? url;
  const sameUrl = () =>
    useEditorStore.getState().tabs.find((tab) => isBrowserTab(tab) && tab.url === normalized);
  const existing = sameUrl();
  const current = useChatPeekStore.getState().target;
  if (existing && current?.tabId === existing.id) {
    useChatPeekStore.setState((s) => ({ openSeq: s.openSeq + 1 }));
    return;
  }
  useEditorStore.getState().openBrowserTab({ url: normalized, activate: false });
  const tab = existing ?? sameUrl();
  if (!tab) return;
  replaceTarget({
    kind: CHAT_PEEK_KIND.WEB,
    tabId: tab.id,
    ownsTab: !existing,
    previousActiveKey: current?.previousActiveKey ?? useEditorStore.getState().activeKey,
  });
}

/** 快速关闭。新开的文件有未保存修改时先请用户确认，确认后再走 {@link discardAndClosePeek}。 */
export function closePeek(): void {
  const { target } = useChatPeekStore.getState();
  if (!target) return;
  if (target.ownsTab && isDirtyFileTab(target.tabId)) {
    useChatPeekStore.setState({ confirmingDiscard: true });
    return;
  }
  useChatPeekStore.setState({ target: null, confirmingDiscard: false });
  releaseTarget(target, false);
}

export function cancelDiscardPeek(): void {
  useChatPeekStore.setState({ confirmingDiscard: false });
}

export function discardAndClosePeek(): void {
  const { target } = useChatPeekStore.getState();
  if (!target) return;
  useChatPeekStore.setState({ target: null, confirmingDiscard: false });
  releaseTarget(target, false);
}

/**
 * 被动收起（切会话、进布局编辑等）：不弹确认，有未保存修改的标签直接留在编辑器里。
 */
export function dismissPeek(): void {
  const { target } = useChatPeekStore.getState();
  if (!target) return;
  useChatPeekStore.setState({ target: null, confirmingDiscard: false });
  releaseTarget(target, true);
}

/** 固定为常驻：显示编辑器栏（右上角编辑器点亮）并激活承载标签，预览窗收起。 */
export function pinPeek(): void {
  const { target } = useChatPeekStore.getState();
  if (!target) return;
  useChatPeekStore.setState({ target: null, confirmingDiscard: false });
  showEditorPane();
  if (findTab(target.tabId)) useEditorStore.getState().setActive(target.tabId);
}

export function showEditorPane(): void {
  const hidden = readChatPaneHiddenFlags();
  if (hidden.editor) writeChatPaneHiddenFlags({ ...hidden, editor: false });
}
