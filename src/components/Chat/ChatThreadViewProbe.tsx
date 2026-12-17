/**
 * 分栏组件测试里替换 ChatThreadView 的桩：记挂载次数，带本地 state（草稿、已收流式片段）、
 * 滚动容器与产物面板归属，用来断言「换栏不重挂、状态都在」。
 */
import { useEffect, useState } from "react";
import { CHAT_SCROLL_ROOT_ATTR } from "../../features/chat/system-turn/constants";
import { useArtifactPanelOwner } from "../../features/agent-outputs/artifactPanelOwner";
import { useChatStore } from "../../stores/chatStore";
import { PROBE_DRAFT_ID, threadViewCounts } from "./chatThreadViewProbeCounts";

interface ChatThreadViewProbeProps {
  threadId: string | null;
  active: boolean;
}

export function ChatThreadViewProbe({ threadId, active }: ChatThreadViewProbeProps) {
  const id = threadId ?? PROBE_DRAFT_ID;
  const [draft, setDraft] = useState("");
  const [chunks, setChunks] = useState(0);
  const owner = useArtifactPanelOwner();
  const streaming = useChatStore((s) => Boolean(threadId && s.streamingByThread[threadId]));
  useEffect(() => {
    threadViewCounts.mounts[id] = (threadViewCounts.mounts[id] ?? 0) + 1;
    return () => {
      threadViewCounts.unmounts[id] = (threadViewCounts.unmounts[id] ?? 0) + 1;
    };
  }, [id]);
  return (
    <div
      data-testid="chat-thread"
      data-thread={id}
      data-active={active ? "true" : "false"}
      data-owner={owner}
      data-streaming={streaming ? "true" : "false"}
      data-chunks={chunks}
    >
      <div data-testid={`scroll-${id}`} {...{ [CHAT_SCROLL_ROOT_ATTR]: "" }} />
      <textarea
        data-testid={`draft-${id}`}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      <button data-testid={`chunk-${id}`} onClick={() => setChunks((n) => n + 1)} />
    </div>
  );
}
