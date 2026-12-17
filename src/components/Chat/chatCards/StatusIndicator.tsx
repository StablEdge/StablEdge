import { useTranslation } from "react-i18next";
import { useChatStore } from "../../../stores/chatStore";
import { localizedStatus } from "./localizedStatus";
import { ShimmerStatusLine } from "./ShimmerStatusLine";

export function StatusIndicator({ threadId }: { threadId?: string | null }) {
  const { t } = useTranslation("chat");
  const statusText = useChatStore((s) =>
    threadId ? s.statusTextByThread[threadId] : s.statusText,
  );
  return <ShimmerStatusLine verb={localizedStatus(statusText, t)} />;
}
