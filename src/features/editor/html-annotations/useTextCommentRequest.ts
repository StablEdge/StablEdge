/**
 * 选区浮条的「进行注释 / 注释并新建对话」→ 注释层：打开注释模式，把选中的文字当作一块框选区域
 * （区域 = 选区外框，提示元素 = 选区的公共祖先元素，`text` = 选中的文字），直接打开评论框。
 * 协议不变：保存出来的注释 kind 仍是 area，`text` 放选中的文字。
 *
 * 「新建对话」只对这一次请求建出来的选中目标有效：用户改点别的元素就回到写进当前对话。
 * 按区域对象认：重新绑定提示元素会换掉选中目标对象，但 `region` 原样保留。
 */
import { useEffect, useRef, useState } from "react";
import type { BoxRect } from "./geometry";
import type { LayerSelection, SelectOptions } from "./useAnnotationSelection";

export interface TextCommentRequest {
  /** 选区外框，iframe 页面坐标（含滚动）。 */
  region: BoxRect;
  /** 选区的公共祖先元素；脚本页拿不到元素引用时为 null，冻结快照载入后按 `hintSelector` 绑定。 */
  hint: Element | null;
  hintSelector: string;
  text: string;
  /** 保存后新建对话预填，而不是写进当前对话。 */
  newChat: boolean;
}

export interface TextCommentDeps {
  activate: () => void;
  select: (next: LayerSelection | null, options?: SelectOptions) => void;
  /** 请求已接手：调用方清掉它，同一个请求不会处理两次。 */
  onConsumed?: () => void;
}

/** 返回当前选中目标是不是「注释并新建对话」建出来的。 */
export function useTextCommentRequest(
  request: TextCommentRequest | null,
  deps: TextCommentDeps,
): (selection: LayerSelection | null) => boolean {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  const [newChatRegion, setNewChatRegion] = useState<BoxRect | null>(null);

  useEffect(() => {
    if (!request) return;
    const { activate, select, onConsumed } = depsRef.current;
    const next: LayerSelection = {
      kind: "area",
      region: request.region,
      hint: request.hint,
      text: request.text,
      hintSelector: request.hintSelector,
    };
    activate();
    select(next, { openComment: true });
    setNewChatRegion(request.newChat ? request.region : null);
    onConsumed?.();
  }, [request]);

  return (selection) =>
    selection?.kind === "area" && newChatRegion !== null && selection.region === newChatRegion;
}
