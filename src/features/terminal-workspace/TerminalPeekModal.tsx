import { SquareTerminal } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { LiveTerminalView } from "../../components/Chat/chatCards/LiveTerminalView";
import { terminalTabTitle } from "../../components/editor/terminalDisplay";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { PagePrimaryButton } from "../../shared/ui/PageHeader";
import { useTerminalStore } from "../../stores/terminalStore";
import { focusTerminalSession } from "./terminalSessionFocus";

/**
 * 临时终端：只读跟随会话输出，不动布局。只读是有意的——终端区即使隐藏也还挂着这个
 * 会话的可写 xterm，两处同时写入、各自改 PTY 尺寸会互相打架。
 */
export function TerminalPeekModal({ shellId, onClose }: { shellId: string; onClose: () => void }) {
  const { t } = useTranslation("workspace");
  const session = useTerminalStore(
    (state) => state.sessions.find((item) => item.shell_id === shellId) ?? null,
  );
  return (
    <AppModal variant="workspace" onClose={onClose}>
      <AppModalHeader
        title={session ? terminalTabTitle(session) : shellId}
        description={t("terminal.peek.readonly")}
        icon={<SquareTerminal size={18} />}
        className="border-b border-line"
      />
      <AppModalBody padded={false} scrollable={false} className="p-2">
        <LiveTerminalView
          shellId={shellId}
          onUnavailable={onClose}
          heightClassName="h-full"
          surface="workspace"
        />
      </AppModalBody>
      <AppModalFooter className="border-t border-line">
        <PagePrimaryButton
          data-testid="terminal-peek-open-pane"
          onClick={() => {
            onClose();
            focusTerminalSession(shellId);
          }}
        >
          {t("terminal.peek.openInPane")}
        </PagePrimaryButton>
      </AppModalFooter>
    </AppModal>
  );
}
