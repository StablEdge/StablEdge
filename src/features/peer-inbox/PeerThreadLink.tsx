import { openPeerThread } from "./peerMessages";
import { usePeerThreadName } from "./usePeerThreadName";

/**
 * 可点击的对话名：点了切到该对话（项目在别的窗口打开时交给那个窗口）。宿主保留的发件方
 * （如待接入通知）不是对话，只显示固定名字、不可点。
 */
export function PeerThreadLink({
  threadId,
  snapshotTitle,
}: {
  threadId: string;
  snapshotTitle?: string;
}) {
  const { name, deleted, reserved } = usePeerThreadName(threadId, snapshotTitle);
  if (reserved) {
    return (
      <span
        data-testid="peer-reserved-sender"
        className="min-w-0 truncate font-medium text-chat-peer"
      >
        {name}
      </span>
    );
  }
  if (deleted) {
    return <span className="min-w-0 truncate text-fg-subtle">{name}</span>;
  }
  return (
    <button
      type="button"
      data-testid="peer-thread-link"
      className="min-w-0 truncate font-medium text-chat-peer hover:underline"
      onClick={(event) => {
        event.stopPropagation();
        void openPeerThread(threadId);
      }}
    >
      {name}
    </button>
  );
}
