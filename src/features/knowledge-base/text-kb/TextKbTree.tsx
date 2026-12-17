/**
 * 左侧目录树：知识库 → 文档 → 章节（`#####` 以内的标题）。
 * 知识库与文档可在同一父节点内拖动调整顺序（`op=reorder`），顺序以后端 `op=tree` 为准。
 */
import {
  ChevronDown,
  ChevronRight,
  Download,
  FilePlus,
  FileText,
  FileUp,
  Library,
  Move,
  Pencil,
  Trash2,
} from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { StorageObject } from "../../../api/storageApi";
import { TEXT_KB_TREE_BASE_PADDING_PX, TEXT_KB_TREE_INDENT_PX } from "./constants";
import { isNativeDocument } from "./textKbData";
import { DropIndicator, RowAction, StatusBadge, TREE_ICON_SIZE } from "./TextKbTreeParts";
import {
  SIBLING_GROUP_ATTR,
  SIBLING_ROW_ATTR,
  useSiblingDrag,
  type SiblingDragModel,
} from "./useSiblingDrag";
import type { TextKbActionsModel } from "./useTextKbActions";
import type { TextKbTreeModel } from "./useTextKbTree";

const ICON_SIZE = TREE_ICON_SIZE;
const ROW_CLASS =
  "group relative flex w-full items-center gap-1.5 rounded py-1 pr-1 text-left text-body transition-colors hover:bg-surface-hover";
const DRAGGING_CLASS = "opacity-50";

function indent(level: number) {
  return { paddingLeft: TEXT_KB_TREE_BASE_PADDING_PX + level * TEXT_KB_TREE_INDENT_PX };
}

/** 可拖动行的公共属性：标记分组、按下指针开始拖拽。不可拖时返回空对象。 */
function dragProps(
  drag: SiblingDragModel,
  parentUuid: string | null,
  object: StorageObject,
  enabled: boolean,
) {
  if (!enabled || !parentUuid) return {};
  return {
    [SIBLING_ROW_ATTR]: object.uuid,
    [SIBLING_GROUP_ATTR]: parentUuid,
    draggable: false,
    onPointerDown: (event: React.PointerEvent) =>
      drag.start(event, parentUuid, object.uuid, object.name),
  };
}

function dropPosition(drag: SiblingDragModel, uuid: string) {
  return drag.target?.uuid === uuid ? drag.target.position : null;
}

interface DocRowProps {
  tree: TextKbTreeModel;
  actions: TextKbActionsModel;
  drag: SiblingDragModel;
  kb: StorageObject;
  doc: StorageObject;
}

function DocRow({ tree, actions, drag, kb, doc }: DocRowProps) {
  const { t } = useTranslation("kb");
  const native = isNativeDocument(doc);
  const expanded = tree.expandedDocs.has(doc.uuid);
  const selected = tree.selection?.doc.uuid === doc.uuid;
  const outline = tree.outlines.get(doc.uuid) ?? [];
  const minLevel = Math.min(...outline.map((entry) => entry.level));
  const Chevron = expanded ? ChevronDown : ChevronRight;
  // 排序权限跟随父节点（与在该位置创建同口径）。
  const canReorder = kb.capabilities.can_upload || kb.capabilities.can_create_folder;
  return (
    <li>
      <div
        role="treeitem"
        aria-selected={selected}
        tabIndex={0}
        className={`${ROW_CLASS} cursor-pointer ${selected ? "bg-surface-active text-fg" : "text-fg-secondary"} ${drag.dragging === doc.uuid ? DRAGGING_CLASS : ""}`}
        style={indent(1)}
        onClick={() => tree.openDoc(kb, doc)}
        onKeyDown={(event) => event.key === "Enter" && tree.openDoc(kb, doc)}
        {...dragProps(drag, kb.uuid, doc, canReorder)}
      >
        <DropIndicator position={dropPosition(drag, doc.uuid)} />
        {native ? (
          <button
            type="button"
            aria-label={expanded ? t("text.tree.collapse") : t("text.tree.expand")}
            className="shrink-0 text-fg-subtle"
            onClick={(event) => {
              event.stopPropagation();
              tree.toggleDoc(doc);
            }}
          >
            <Chevron size={ICON_SIZE} />
          </button>
        ) : (
          <span className="w-3.5 shrink-0" />
        )}
        {native ? (
          <FileText size={ICON_SIZE} className="shrink-0 text-info" />
        ) : (
          <FileUp
            size={ICON_SIZE}
            className="shrink-0 text-fg-muted"
            aria-label={t("text.tree.uploaded")}
          />
        )}
        <span className="min-w-0 flex-1 truncate" title={doc.name}>
          {doc.name}
        </span>
        <StatusBadge status={tree.indexInfo.get(doc.uuid)?.status} />
        {native && doc.capabilities.can_update ? (
          <>
            <RowAction
              icon={Pencil}
              label={t("text.action.rename")}
              onClick={() => actions.setDialog({ kind: "renameDoc", kb, doc })}
            />
            <RowAction
              icon={Move}
              label={t("text.action.move")}
              onClick={() => actions.setDialog({ kind: "moveDoc", kb, doc })}
            />
          </>
        ) : null}
        {doc.capabilities.can_delete ? (
          <RowAction
            icon={Trash2}
            danger
            label={t("text.action.delete")}
            onClick={() => actions.setDialog({ kind: "deleteDoc", kb, doc })}
          />
        ) : null}
      </div>
      {expanded && outline.length > 0 ? (
        <ul role="group">
          {outline.map((entry) => (
            <li key={entry.headingIndex}>
              <button
                type="button"
                className={`${ROW_CLASS} text-caption text-fg-muted`}
                style={indent(2 + entry.level - minLevel)}
                title={entry.title}
                onClick={() => tree.openDoc(kb, doc, entry.headingIndex)}
              >
                <span className="truncate">{entry.title}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function TextKbTree({
  tree,
  actions,
}: {
  tree: TextKbTreeModel;
  actions: TextKbActionsModel;
}) {
  const { t } = useTranslation("kb");
  const drag = useSiblingDrag((request) => void actions.reorder(request));
  const canReorderKbs = Boolean(tree.entry?.capabilities.can_create_folder);
  return (
    <ul role="tree" aria-label={t("text.tree.title")} className="space-y-0.5 px-1 py-2">
      {tree.kbs.map((kb) => {
        const expanded = tree.expandedKbs.has(kb.uuid);
        const list = tree.docsByKb.get(kb.uuid);
        const Chevron = expanded ? ChevronDown : ChevronRight;
        return (
          <li key={kb.uuid}>
            <div
              role="treeitem"
              aria-expanded={expanded}
              aria-selected={false}
              tabIndex={0}
              className={`${ROW_CLASS} cursor-pointer font-medium text-fg ${drag.dragging === kb.uuid ? DRAGGING_CLASS : ""}`}
              style={indent(0)}
              onClick={() => tree.toggleKb(kb.uuid)}
              onKeyDown={(event) => event.key === "Enter" && tree.toggleKb(kb.uuid)}
              {...dragProps(drag, tree.containerUuid, kb, canReorderKbs)}
            >
              <DropIndicator position={dropPosition(drag, kb.uuid)} />
              <Chevron size={ICON_SIZE} className="shrink-0 text-fg-subtle" />
              <Library size={ICON_SIZE} className="shrink-0 text-brand" />
              <span className="min-w-0 flex-1 truncate" title={kb.name}>
                {kb.name}
              </span>
              {kb.capabilities.can_upload || kb.capabilities.can_create_folder ? (
                <RowAction
                  icon={FilePlus}
                  label={t("text.action.newDoc")}
                  onClick={() => actions.setDialog({ kind: "createDoc", kb })}
                />
              ) : null}
              {kb.capabilities.can_update ? (
                <RowAction
                  icon={Pencil}
                  label={t("text.action.renameKb")}
                  onClick={() => actions.setDialog({ kind: "renameKb", kb })}
                />
              ) : null}
              <RowAction
                icon={Download}
                label={t("text.action.export")}
                onClick={() => actions.exportKb(kb)}
              />
            </div>
            {expanded ? (
              <ul role="group" className="space-y-0.5">
                {list === undefined ? (
                  <li className="py-1 text-caption text-fg-subtle" style={indent(2)}>
                    {t("text.tree.loading")}
                  </li>
                ) : list.items.length === 0 ? (
                  <li className="py-1 text-caption text-fg-subtle" style={indent(2)}>
                    {t("text.tree.emptyKb")}
                  </li>
                ) : (
                  list.items.map((doc) => (
                    <DocRow
                      key={doc.uuid}
                      tree={tree}
                      actions={actions}
                      drag={drag}
                      kb={kb}
                      doc={doc}
                    />
                  ))
                )}
                {list?.truncated ? (
                  <li className="py-1 text-caption text-fg-subtle" style={indent(2)}>
                    {t("text.tree.truncated", { count: list.items.length })}
                  </li>
                ) : null}
              </ul>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
