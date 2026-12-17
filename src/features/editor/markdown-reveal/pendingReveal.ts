import { useState } from "react";
import { useEditorStore, type EditorState } from "../../../stores/editorStore";
import { diskPathKey } from "../disk-sync/diskPathKey";

export type EditorRevealRequest = NonNullable<EditorState["revealRequest"]>;

/**
 * 最近一次被某个视图（Monaco / Markdown 渲染态）真正执行过的定位请求。
 * store 里只留最后一条请求，所以记一条就够判断「当前这条是不是已经用过」。
 */
let lastConsumedNonce: number | null = null;

/** 视图执行完一条定位请求后调用：之后才挂载（或切到该文件）的视图不再重放它。 */
export function markRevealConsumed(nonce: number): void {
  lastConsumedNonce = nonce;
}

interface RevealBaseline {
  key: string | null;
  /** 开始显示该文件时，store 里那条已被执行过的旧请求；它不再生效。 */
  staleNonce: number | null;
}

function baselineOf(key: string | null, request: EditorRevealRequest | null): RevealBaseline {
  const stale = request !== null && request.nonce === lastConsumedNonce;
  return { key, staleNonce: stale ? request.nonce : null };
}

/**
 * 订阅命中 `path` 的定位请求（路径按 {@link diskPathKey} 归一后比较）。
 *
 * 视图开始显示某文件时记下基线：那一刻 store 里的请求若已被别的视图执行过，就是旧请求，
 * 重新挂载或切回该文件都不重放；还没人执行过的（如预览窗先写请求、视图随后才挂上）照常生效。
 * 显示期间新到的请求一律生效，所以并排的源码与预览会同时跟随。
 */
export function usePendingReveal(path: string | null | undefined): EditorRevealRequest | null {
  const request = useEditorStore((s) => s.revealRequest);
  const key = path ? diskPathKey(path) : null;
  const [stored, setStored] = useState<RevealBaseline>(() => baselineOf(key, request));
  let baseline = stored;
  if (stored.key !== key) {
    baseline = baselineOf(key, request);
    setStored(baseline);
  }
  if (!request || key === null || diskPathKey(request.path) !== key) return null;
  return request.nonce === baseline.staleNonce ? null : request;
}
