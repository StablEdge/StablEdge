import { useCallback, useEffect, useRef, useState } from "react";
import {
  Building2,
  ChevronRight,
  Folder,
  FolderPlus,
  Loader2,
  Lock,
  User,
  Users,
  type LucideIcon,
} from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import {
  listStorageObjects,
  type StorageCapabilities,
  type StorageFolderEntry,
  type StorageObject,
} from "../../api/storageApi";
import { authManager } from "../../api/auth";
import { logger } from "../../platform/log";
import { ContextMenuShell, contextMenuItemClass } from "../../shared/ui/overlay/ContextMenuShell";

export interface CloudTreePathEntry {
  uuid: string;
  name: string;
  capabilities: StorageCapabilities;
}

/** 请求重新加载某个节点的子目录；`nonce` 变化即触发一次。 */
export interface CloudTreeRefresh {
  parentUuid: string;
  nonce: number;
}

type TreeEntry = StorageFolderEntry | StorageObject;

interface TreeMenu {
  x: number;
  y: number;
  path: CloudTreePathEntry[];
}

const TREE_PAGE_SIZE = 100;

/** 三类入口靠图标区分（企业楼宇、部门多人、个人单人），其余目录一律中性色文件夹。 */
const ROOT_ICON: Record<StorageFolderEntry["folder_code"], LucideIcon> = {
  company_knowledge: Building2,
  department_knowledge: Users,
  personal_knowledge: User,
};

function entryIcon(entry: TreeEntry): LucideIcon {
  return "folder_code" in entry ? (ROOT_ICON[entry.folder_code] ?? Folder) : Folder;
}

/** 只读小锁：读屏名「只读」，悬停说明「只读：你只能查看」。列表、网格共用。 */
export function CloudReadOnlyLock({ className = "" }: { className?: string }) {
  const { t } = useTranslation("kb");
  return (
    <span
      role="img"
      aria-label={t("cloud.access.readOnly")}
      title={t("cloud.access.readOnlyHint")}
      className={`inline-flex shrink-0 text-fg-subtle ${className}`}
    >
      <Lock size={12} aria-hidden />
    </span>
  );
}

export function CloudKnowledgeTree({
  roots,
  selectedUuid,
  onSelect,
  onCreateFolder,
  refreshRequest = null,
  onError,
}: {
  roots: StorageFolderEntry[];
  selectedUuid: string | null;
  onSelect: (path: CloudTreePathEntry[]) => void;
  onCreateFolder: (parent: CloudTreePathEntry) => void;
  refreshRequest?: CloudTreeRefresh | null;
  /** 子目录加载失败时上报给页面横幅（清单 E1）。 */
  onError?: (error: unknown) => void;
}) {
  const { t } = useTranslation("kb");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [children, setChildren] = useState<Map<string, StorageObject[]>>(() => new Map());
  const [loading, setLoading] = useState<Set<string>>(() => new Set());
  const [menu, setMenu] = useState<TreeMenu | null>(null);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    if (!selectedUuid) return;
    const selected = roots.find((entry) => entry.uuid === selectedUuid);
    if (selected?.folder_code !== "personal_knowledge" || !selected.parent_uuid) return;
    setExpanded((current) => new Set(current).add(selected.parent_uuid as string));
  }, [roots, selectedUuid]);

  const loadChildren = useCallback(async (parentUuid: string) => {
    setLoading((current) => new Set(current).add(parentUuid));
    try {
      // 只请求目录（Storage API §6.2 object_kind=folder），不再拉回整层文件在前端过滤（清单 A2）。
      const first = await listStorageObjects(parentUuid, 1, TREE_PAGE_SIZE, "folder");
      const items = [...first.items];
      const totalPages = Math.ceil(first.total / TREE_PAGE_SIZE);
      for (let page = 2; page <= totalPages; page += 1) {
        const next = await listStorageObjects(parentUuid, page, TREE_PAGE_SIZE, "folder");
        items.push(...next.items);
      }
      setChildren((current) => new Map(current).set(parentUuid, items));
    } catch (error) {
      logger.error("[CloudKnowledgeTree] load children failed", error);
      // 保持未加载状态并收起，再次展开即可重试。
      setExpanded((current) => {
        const next = new Set(current);
        next.delete(parentUuid);
        return next;
      });
      onErrorRef.current?.(error);
    } finally {
      setLoading((current) => {
        const next = new Set(current);
        next.delete(parentUuid);
        return next;
      });
    }
  }, []);

  useEffect(() => {
    if (!refreshRequest) return;
    setExpanded((current) => new Set(current).add(refreshRequest.parentUuid));
    void loadChildren(refreshRequest.parentUuid);
  }, [loadChildren, refreshRequest]);

  const toggle = (uuid: string) => {
    const opening = !expanded.has(uuid);
    setExpanded((current) => {
      const next = new Set(current);
      if (opening) next.add(uuid);
      else next.delete(uuid);
      return next;
    });
    if (opening && !children.has(uuid) && !loading.has(uuid)) void loadChildren(uuid);
  };

  const renderNode = (entry: TreeEntry, parentPath: CloudTreePathEntry[], depth: number) => {
    const path = [
      ...parentPath,
      { uuid: entry.uuid, name: entry.name, capabilities: entry.capabilities },
    ];
    const isExpanded = expanded.has(entry.uuid);
    const isLoading = loading.has(entry.uuid);
    const selected = selectedUuid === entry.uuid;
    const Icon = entryIcon(entry);
    const entryPointChildren = roots.filter(
      (candidate) =>
        candidate.folder_code === "personal_knowledge" && candidate.parent_uuid === entry.uuid,
    );
    const seenChildren = new Set(entryPointChildren.map((child) => child.uuid));
    const childFolders: TreeEntry[] = [
      ...entryPointChildren,
      ...(children.get(entry.uuid) ?? []).filter((child) => !seenChildren.has(child.uuid)),
    ];

    return (
      <div key={entry.uuid}>
        <div
          className={`group flex h-8 items-center rounded-lg pr-1 text-caption transition-colors ${
            selected
              ? "bg-brand-soft font-medium text-brand"
              : "text-sidebar hover:bg-surface-hover hover:text-sidebar-hover"
          }`}
          style={{ paddingLeft: 4 + depth * 16 }}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({ x: event.clientX, y: event.clientY, path });
          }}
        >
          <button
            type="button"
            onClick={() => toggle(entry.uuid)}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-hover"
            aria-label={isExpanded ? t("cloud.tree.collapse") : t("cloud.tree.expand")}
          >
            {isLoading ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <ChevronRight
                size={13}
                className={`transition-transform ${isExpanded ? "rotate-90" : ""}`}
              />
            )}
          </button>
          <Icon
            size={15}
            strokeWidth={1.6}
            aria-hidden
            className={`shrink-0 ${selected ? "text-brand" : "text-fg-subtle"}`}
          />
          <button
            type="button"
            onClick={() => onSelect(path)}
            className="ml-1.5 min-w-0 flex-1 truncate text-left"
            title={entry.name}
          >
            {entry.name}
          </button>
          {entry.capabilities.read_only ? <CloudReadOnlyLock className="mr-1" /> : null}
        </div>
        {isExpanded ? childFolders.map((child) => renderNode(child, path, depth + 1)) : null}
      </div>
    );
  };

  const menuParent = menu?.path.at(-1) ?? null;
  const personalSession = authManager.isPersonalSession?.() ?? false;
  const enterpriseRoots = roots.filter(
    (root) =>
      !personalSession &&
      (root.folder_code === "company_knowledge" || root.folder_code === "department_knowledge"),
  );
  // 企业知识库与部门知识库是并列入口；个人知识库挂在主归属部门下。
  // 无企业场景（含个人账号，Q-305）不列上述入口，此时个人知识库才作为顶层。
  const topLevelRoots =
    enterpriseRoots.length > 0
      ? enterpriseRoots
      : roots.filter((root) => root.folder_code === "personal_knowledge");

  return (
    <>
      <div className="sd-pane-scroll min-h-0 flex-1 select-none overflow-y-auto px-2 py-2">
        {topLevelRoots.map((root) => renderNode(root, [], 0))}
      </div>
      <ContextMenuShell
        open={Boolean(menu)}
        onOpenChange={(open) => {
          if (!open) setMenu(null);
        }}
        pointerAnchor={menu ? { x: menu.x, y: menu.y } : null}
        boundaryPadding={8}
        className="z-[80] min-w-44"
      >
        <button
          type="button"
          disabled={!menuParent?.capabilities.can_create_folder}
          title={
            menuParent?.capabilities.can_create_folder
              ? t("cloud.createFolder.title")
              : t("cloud.createFolder.noPermission")
          }
          onClick={() => {
            if (!menuParent?.capabilities.can_create_folder) return;
            setMenu(null);
            onCreateFolder(menuParent);
          }}
          className={contextMenuItemClass()}
        >
          <FolderPlus size={15} />
          {t("cloud.createFolder.title")}
        </button>
      </ContextMenuShell>
    </>
  );
}
