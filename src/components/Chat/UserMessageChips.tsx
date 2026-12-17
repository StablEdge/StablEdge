import { FolderOpenOutlined } from "@ant-design/icons";
import { CircleAlert } from "../../shared/ui/icons";
import { FileIcon } from "../fileIcons/FileIcon";
import { coloredFileChipStyle } from "./fileChipStyles";
import {
  CHIP_BASE_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_MENTION_CLASS,
  CHIP_META_CLASS,
  CHIP_SKILL_CLASS,
  absolutePathFromMarker,
  formatLineRange,
  SKILL_TRIGGER_CHAR,
  type ParsedCodeRefMarker,
} from "./chatInput";
import { CHIP_OFF_CLASS } from "./chatInput/chatInputClasses";
import type { OfficeReference } from "../../entities/chat";
import { revealCodeReference } from "../editor/revealCodeReference";
import { revealOfficeReference } from "../editor/revealOfficeReference";
import { ChatChip } from "../../features/chat/chips/ChatChip";
import { SkillChipCard } from "../../features/chat/chips/SkillChipCard";
import { CAP_CHIP_ICON_CLASS } from "../../features/chat/capability-mention/chip/capabilityChipStyles";
import { useSkillChipStatus } from "../../features/chat/capability-mention/catalog/skillSnapshotStore";
import {
  openFileChip,
  openSkillChip,
  revealFolderChip,
} from "../../features/chat/chips/chatChipOpeners";

/**
 * 已发气泡里的文字类包裹（技能、@、代码 / Office 引用、文件、文件夹）。
 * 统一走 `ChatChip`：单击只选中，双击或 Enter 打开；去向见 `chatChipOpeners`。
 */

const FILE_ICON_SIZE = 13;
const CHIP_PREFIX_CLASS = "text-micro font-bold";
const MENTION_PREFIX = "@";

/** 技能包裹：停用的按「当前」状态改虚线框 + circle-alert（与输入框包裹同一套）。 */
export function SkillChip({ name }: { name: string }) {
  const off = useSkillChipStatus(name).level === "off";
  return (
    <ChatChip
      kind="skill"
      className={`${off ? CHIP_OFF_CLASS : CHIP_SKILL_CLASS} cursor-pointer`}
      onOpen={() => openSkillChip(name)}
      renderCard={(actions) => <SkillChipCard name={name} actions={actions} />}
    >
      <span className={CHIP_PREFIX_CLASS}>{SKILL_TRIGGER_CHAR}</span>
      {name}
      {off && <CircleAlert className={CAP_CHIP_ICON_CLASS} aria-hidden data-skill-off-icon />}
    </ChatChip>
  );
}

/** @ 提及：没有可打开的东西，单击只选中，双击不做事。 */
export function MentionChip({ name }: { name: string }) {
  return (
    <ChatChip kind="mention" className={`${CHIP_MENTION_CLASS} cursor-default`}>
      <span className={CHIP_PREFIX_CLASS}>{MENTION_PREFIX}</span>
      {name}
    </ChatChip>
  );
}

export function CodeRefChip({ reference }: { reference: ParsedCodeRefMarker }) {
  const range = formatLineRange(reference.startLine, reference.endLine);
  return (
    <ChatChip
      kind="code-ref"
      onOpen={() =>
        revealCodeReference(
          absolutePathFromMarker(reference),
          reference.startLine,
          reference.endLine,
        )
      }
      title={`${reference.path} (${range})`}
      className={`${CHIP_BASE_CLASS} cursor-pointer`}
      style={coloredFileChipStyle(reference.fileName)}
    >
      <FileIcon fileName={reference.fileName} size={FILE_ICON_SIZE} />
      <span className={CHIP_LABEL_CLASS}>{reference.fileName}</span>
      <span className={CHIP_META_CLASS}>{range}</span>
    </ChatChip>
  );
}

export function OfficeRefChip({ reference }: { reference: OfficeReference }) {
  return (
    <ChatChip
      kind="office-ref"
      onOpen={() => revealOfficeReference(reference)}
      title={`${reference.path} (${reference.label})`}
      className={`${CHIP_BASE_CLASS} cursor-pointer`}
      style={coloredFileChipStyle(reference.fileName)}
    >
      <FileIcon fileName={reference.fileName} size={FILE_ICON_SIZE} />
      <span className={CHIP_LABEL_CLASS}>{reference.fileName}</span>
      <span className={CHIP_META_CLASS}>{reference.label}</span>
    </ChatChip>
  );
}

interface FileChipProps {
  fileName: string;
  filePath: string;
  isDirectory: boolean;
}

/** 普通文件在编辑器 / 系统程序里打开，文件夹在文件面板里定位；没有路径时只能选中。 */
export function FileChip({ fileName, filePath, isDirectory }: FileChipProps) {
  const open = isDirectory ? revealFolderChip : openFileChip;
  return (
    <ChatChip
      kind={isDirectory ? "folder" : "file"}
      onOpen={filePath ? () => open(filePath) : undefined}
      className={`${CHIP_BASE_CLASS} ${filePath ? "cursor-pointer" : "cursor-default"}`}
      style={coloredFileChipStyle(fileName, { isDirectory })}
    >
      {isDirectory ? (
        <FolderOpenOutlined className="text-caption" />
      ) : (
        <FileIcon fileName={fileName} size={FILE_ICON_SIZE} />
      )}
      <span className={CHIP_LABEL_CLASS}>{fileName}</span>
    </ChatChip>
  );
}
