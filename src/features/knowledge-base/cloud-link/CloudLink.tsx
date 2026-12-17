/**
 * Markdown 里 `stabledge-cloud://object/<uuid>` 链接的渲染入口（`markdownConfig` 的 `a` 组件转来）。
 *
 * 先显示链接文字，元数据（§5.11，本页缓存）到了再换成卡片 / chip；uuid 非法时就是普通文本。
 * 404 / 403 显示「文件不可访问」，离线等瞬时失败给重试。预览弹窗从登记槽取（见 `cloudPreviewModalSlot`）。
 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RotateCw } from "../../../shared/ui/icons";
import { CloudFileCard, CloudFileChip, type CloudFileActions } from "./CloudFileCard";
import { useCloudLocateStore } from "./cloudLocateStore";
import { useCloudObjectMeta } from "./cloudObjectMeta";
import { canOpenCloudPreview, cloudPreviewModal } from "./cloudPreviewModalSlot";
import { downloadCloudFile } from "./downloadCloudFile";
import { isStandaloneLink, parseCloudLinkHref } from "./parseCloudLink";

interface CloudLinkProps {
  href: string;
  domNode?: unknown;
  children?: ReactNode;
}

export function CloudLink({ href, domNode, children }: CloudLinkProps) {
  const uuid = parseCloudLinkHref(href);
  if (!uuid) return <span>{children}</span>;
  return (
    <ResolvedCloudLink uuid={uuid} standalone={isStandaloneLink(domNode)}>
      {children}
    </ResolvedCloudLink>
  );
}

function ResolvedCloudLink(props: { uuid: string; standalone: boolean; children?: ReactNode }) {
  const { t } = useTranslation("kb");
  const { state, retry } = useCloudObjectMeta(props.uuid);
  const [previewing, setPreviewing] = useState(false);
  const locate = useCloudLocateStore((s) => s.locate);

  if (state.status === "loading")
    return <span data-testid="cloud-link-pending">{props.children}</span>;
  if (state.status === "inaccessible") {
    return (
      <span data-testid="cloud-link-inaccessible" className="text-fg-muted">
        {props.children}
        <span className="ml-1 text-caption text-fg-subtle">{t("cloud.link.inaccessible")}</span>
      </span>
    );
  }
  if (state.status === "failed") {
    return (
      <span data-testid="cloud-link-failed" className="text-fg-muted">
        {props.children}
        <button
          type="button"
          onClick={retry}
          className="ml-1 inline-flex items-center gap-0.5 text-caption text-brand-500 hover:underline"
        >
          <RotateCw size={12} />
          {t("cloud.link.retry")}
        </button>
      </span>
    );
  }

  const { object } = state;
  const parentUuid = object.parent_uuid;
  const PreviewModal = cloudPreviewModal();
  const actions: CloudFileActions = {
    onPreview: () => setPreviewing(canOpenCloudPreview()),
    onDownload: () => void downloadCloudFile(object, "download"),
    onLocate: parentUuid ? () => locate(object.uuid, parentUuid) : null,
  };
  return (
    <>
      {props.standalone ? (
        <CloudFileCard object={object} actions={actions} />
      ) : (
        <CloudFileChip object={object} onPreview={actions.onPreview} />
      )}
      {previewing && PreviewModal ? (
        <PreviewModal file={object} onClose={() => setPreviewing(false)} />
      ) : null}
    </>
  );
}
