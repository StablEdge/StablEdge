import { useTranslation } from "react-i18next";
import { formatDateTime, getLocale } from "../../i18n";
import { formatBytes } from "../../shared/format/bytes";
import type { DriveApprovalPayload } from "./driveApprovalPayload";

const UNKNOWN = "—";

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div>
      {label}: <span className="break-all text-fg-secondary">{value || UNKNOWN}</span>
    </div>
  );
}

function bytes(value: number | null): string {
  return formatBytes(value, UNKNOWN);
}

/** 云盘写动作确认卡正文：只展示用户做决定需要的字段，不展示原始参数。 */
export function DriveApprovalDetails({ payload }: { payload: DriveApprovalPayload }) {
  const { t } = useTranslation("chat");
  switch (payload.action) {
    case "drive_mkdir":
      return (
        <>
          <Row label={t("knowledgeTool.drive.parentFolder")} value={payload.parentName} />
          <Row label={t("knowledgeTool.drive.newFolder")} value={payload.name} />
        </>
      );
    case "drive_upload":
      return (
        <>
          <Row label={t("knowledgeTool.drive.localFile")} value={payload.localPath} />
          <Row label={t("knowledgeTool.drive.size")} value={bytes(payload.sizeBytes)} />
          <Row label={t("knowledgeTool.drive.targetFolder")} value={payload.parentName} />
        </>
      );
    case "drive_replace":
      return (
        <>
          <Row label={t("knowledgeTool.drive.cloudFile")} value={payload.name} />
          <Row label={t("knowledgeTool.drive.localFile")} value={payload.localPath} />
          <Row
            label={t("knowledgeTool.drive.size")}
            value={t("knowledgeTool.drive.sizeChange", {
              before: bytes(payload.oldSizeBytes),
              after: bytes(payload.newSizeBytes),
            })}
          />
          <Row
            label={t("knowledgeTool.drive.oldUpdatedAt")}
            value={
              payload.oldUpdatedAtMs === null
                ? ""
                : formatDateTime(payload.oldUpdatedAtMs, getLocale())
            }
          />
          <div>{t("knowledgeTool.drive.replaceHint")}</div>
        </>
      );
    case "drive_favorite":
      return (
        <Row
          label={
            payload.favorited
              ? t("knowledgeTool.drive.favorite")
              : t("knowledgeTool.drive.unfavorite")
          }
          value={payload.name}
        />
      );
  }
}
