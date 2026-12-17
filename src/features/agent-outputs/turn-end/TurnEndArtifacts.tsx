/**
 * 助手回复末尾的「本轮产物」文件卡（10-24 随产物栏上线收起，11-18 用户要求补回）。
 *
 * 数据直接读 chatStore 的 fileOutputsByThread（历史由 threadAuxiliaryHydration 加载，
 * 流式由 streamMisc 追加），按 turnId 过滤；不和就地出图去重，每个文件占一行卡片。
 * 设置里关掉「每轮结束处显示」时不渲染。
 */
import { useMemo } from "react";
import { FileOutputGroup } from "../../../components/Chat/FileOutputGroup";
import { useChatStore, type AgentFileOutput } from "../../../stores/chatStore";
import {
  PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END,
  useArtifactDisplayPref,
} from "../artifactDisplayPrefs";

const NO_OUTPUTS: AgentFileOutput[] = [];

export function TurnEndArtifacts({
  threadId,
  turnId,
}: {
  threadId: string | null;
  turnId: string;
}) {
  const enabled = useArtifactDisplayPref(PREF_KEY_ARTIFACTS_SHOW_AT_TURN_END);
  // 与 renderPagesByThread 的读法一致用 ?.：部分测试只 mock 了 store 的一小块状态。
  const outputs = useChatStore((s) => (threadId ? s.fileOutputsByThread?.[threadId] : undefined));
  const files = useMemo(
    () => (outputs ?? NO_OUTPUTS).filter((output) => output.turnId === turnId),
    [outputs, turnId],
  );
  if (!enabled || files.length === 0) return null;
  return (
    <div data-testid="turn-end-artifacts">
      <FileOutputGroup files={files} threadId={threadId ?? undefined} turnId={turnId} />
    </div>
  );
}
