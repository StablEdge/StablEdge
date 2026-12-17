import { SquareTerminal } from "../../../shared/ui/icons";
import {
  CHIP_LABEL_CLASS,
  CHIP_META_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import {
  TERMINAL_REF_CHIP_CLASS,
  revealTerminalRef,
  terminalRefRange,
  terminalRefTitle,
  terminalRefTooltip,
} from "./terminalRefChip";
import type { TerminalReference } from "./terminalReference";
import { ChatChip } from "../../chat/chips/ChatChip";

/** 已发送气泡里的终端引用：双击回到那个终端（仍开着时）。 */
export function TerminalRefPill({ reference }: { reference: TerminalReference }) {
  return (
    <ChatChip
      kind="terminal-ref"
      onOpen={() => revealTerminalRef(reference)}
      title={terminalRefTooltip(reference)}
      className={TERMINAL_REF_CHIP_CLASS}
    >
      <SquareTerminal size={13} className="shrink-0" />
      <span className={CHIP_LABEL_CLASS}>{terminalRefTitle(reference)}</span>
      <span className={CHIP_META_CLASS}>{terminalRefRange(reference)}</span>
    </ChatChip>
  );
}
