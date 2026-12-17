/** 管理操作的对话框：新建知识库 / 文档、改名、移动到其他知识库、删除确认。 */
import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { StorageObject } from "../../../api/storageApi";
import {
  AppModal,
  AppModalBody,
  AppModalFooter,
  AppModalHeader,
} from "../../../shared/ui/AppModal";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { PreviewConfirmDialog } from "../../../shared/ui/PreviewConfirmDialog";
import type { TextKbActionsModel } from "./useTextKbActions";

const CANCEL_BUTTON =
  "rounded-lg px-4 py-2 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg";
const CONFIRM_BUTTON =
  "rounded-lg bg-brand px-4 py-2 text-body text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-50";

interface FormModalProps {
  title: string;
  hint?: string;
  busy: boolean;
  canConfirm: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}

function FormModal(props: FormModalProps) {
  const { t } = useTranslation("kb");
  return (
    <AppModal variant="compact" onClose={props.onCancel}>
      <AppModalHeader title={props.title} closeLabel={t("text.dialog.cancel")} />
      <AppModalBody>
        {props.children}
        {props.hint ? <p className="mt-2 text-caption text-fg-muted">{props.hint}</p> : null}
      </AppModalBody>
      <AppModalFooter>
        <button type="button" className={CANCEL_BUTTON} onClick={props.onCancel}>
          {t("text.dialog.cancel")}
        </button>
        <button
          type="button"
          className={CONFIRM_BUTTON}
          disabled={!props.canConfirm || props.busy}
          onClick={props.onConfirm}
        >
          {t("text.dialog.confirm")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}

function NameModal(props: {
  title: string;
  hint?: string;
  initial: string;
  busy: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("kb");
  const [value, setValue] = useState(props.initial);
  const name = value.trim();
  const confirm = () => name && name !== props.initial && props.onConfirm(name);
  return (
    <FormModal
      title={props.title}
      hint={props.hint}
      busy={props.busy}
      canConfirm={Boolean(name) && name !== props.initial}
      onConfirm={confirm}
      onCancel={props.onCancel}
    >
      <input
        autoFocus
        value={value}
        aria-label={t("text.dialog.name")}
        placeholder={t("text.dialog.name")}
        onChange={(event) => setValue(event.target.value)}
        onFocus={(event) => event.target.select()}
        onKeyDown={(event) => event.key === "Enter" && confirm()}
        className={`${FIELD_TEXT_INPUT_CLASS} rounded-lg px-3`}
      />
    </FormModal>
  );
}

function MoveModal(props: {
  kbs: readonly StorageObject[];
  current: StorageObject;
  busy: boolean;
  onConfirm: (target: StorageObject) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("kb");
  const options = props.kbs.filter((kb) => kb.uuid !== props.current.uuid);
  const [targetUuid, setTargetUuid] = useState(options[0]?.uuid ?? "");
  const target = options.find((kb) => kb.uuid === targetUuid) ?? null;
  return (
    <FormModal
      title={t("text.dialog.moveTitle")}
      hint={options.length === 0 ? t("text.dialog.moveNoTarget") : undefined}
      busy={props.busy}
      canConfirm={target !== null}
      onConfirm={() => target && props.onConfirm(target)}
      onCancel={props.onCancel}
    >
      <select
        value={targetUuid}
        aria-label={t("text.dialog.moveTarget")}
        disabled={options.length === 0}
        onChange={(event) => setTargetUuid(event.target.value)}
        className={`${FIELD_TEXT_INPUT_CLASS} rounded-lg px-3`}
      >
        {options.map((kb) => (
          <option key={kb.uuid} value={kb.uuid}>
            {kb.name}
          </option>
        ))}
      </select>
    </FormModal>
  );
}

export function TextKbDialogs({
  actions,
  kbs,
}: {
  actions: TextKbActionsModel;
  kbs: readonly StorageObject[];
}) {
  const { t } = useTranslation("kb");
  const { dialog, busy, setDialog } = actions;
  const close = () => setDialog(null);
  if (!dialog) return null;
  switch (dialog.kind) {
    case "createKb":
      return (
        <NameModal
          title={t("text.dialog.createKbTitle")}
          hint={t("text.dialog.createKbHint")}
          initial=""
          busy={busy}
          onConfirm={(name) => void actions.createKb(name)}
          onCancel={close}
        />
      );
    case "createDoc":
      return (
        <NameModal
          title={t("text.dialog.createDocTitle", { kb: dialog.kb.name })}
          initial=""
          busy={busy}
          onConfirm={(name) => void actions.createDoc(dialog.kb, name)}
          onCancel={close}
        />
      );
    case "renameDoc":
      return (
        <NameModal
          title={t("text.dialog.renameTitle")}
          initial={dialog.doc.name}
          busy={busy}
          onConfirm={(name) => void actions.renameDoc(dialog.kb, dialog.doc, name)}
          onCancel={close}
        />
      );
    case "renameKb":
      return (
        <NameModal
          title={t("text.dialog.renameKbTitle")}
          initial={dialog.kb.name}
          busy={busy}
          onConfirm={(name) => void actions.renameKb(dialog.kb, name)}
          onCancel={close}
        />
      );
    case "moveDoc":
      return (
        <MoveModal
          kbs={kbs}
          current={dialog.kb}
          busy={busy}
          onConfirm={(target) => void actions.moveDoc(dialog.kb, dialog.doc, target)}
          onCancel={close}
        />
      );
    case "deleteDoc":
      return (
        <PreviewConfirmDialog
          title={t("text.dialog.deleteTitle")}
          cancelLabel={t("text.dialog.cancel")}
          confirmLabel={t("text.action.delete")}
          danger
          confirming={busy}
          onCancel={close}
          onConfirm={() => void actions.deleteDoc(dialog.kb, dialog.doc)}
        >
          <p className="text-body text-fg-secondary">
            {t("text.dialog.deleteBody", { name: dialog.doc.name })}
          </p>
        </PreviewConfirmDialog>
      );
  }
}
