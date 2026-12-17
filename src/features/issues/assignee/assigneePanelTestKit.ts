/**
 * 测试用：操作负责人面板（打开 chip → 选类别 → 选对话 / 同事 → 确定）。只给 `*.test.tsx` 用。
 * 名字正则同时认 i18n key 与中文，翻译被 mock 成返回 key 的用例和走真语言包的用例都能用。
 */
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import { ASSIGNEE_PANEL_TEST_ID } from "./panelConstants";

export const PANEL_NAME = /^(issues\.assigneePanel\.title|负责人)$/;

/** 四个类别单选行的无障碍名。 */
export const KIND_NAME = {
  self: /^(issues\.assignee\.self|我自己)$/,
  newThread: /issues\.assigneePanel\.kind\.newThread|新对话/,
  existingThread: /issues\.assigneePanel\.kind\.existingThread|已有对话/,
  colleague: /^(issues\.assigneePop\.group\.colleague|同事)$/,
} as const;

export function assigneeChip(scope: HTMLElement = document.body): HTMLButtonElement {
  return within(scope).getByTestId(ASSIGNEE_PANEL_TEST_ID.chip) as HTMLButtonElement;
}

export function panel(): HTMLElement {
  return screen.getByRole("dialog", { name: PANEL_NAME });
}

/** 等面板出现（看板派单等挂载即打开、或异步打开的场景）。 */
export function findPanel(): Promise<HTMLElement> {
  return screen.findByRole("dialog", { name: PANEL_NAME });
}

/** 打开时选中的那个类别。 */
export function checkedKind(root: HTMLElement): HTMLElement {
  return within(root).getByRole("radio", { checked: true });
}

/** 点 chip 打开面板，返回面板。 */
export function openPanel(chip: HTMLElement = assigneeChip()): HTMLElement {
  fireEvent.click(chip);
  return panel();
}

export function pickKind(root: HTMLElement, kind: keyof typeof KIND_NAME): void {
  fireEvent.click(within(root).getByRole("radio", { name: KIND_NAME[kind] }));
}

export function kindNames(root: HTMLElement): string[] {
  return within(root)
    .getAllByRole("radio")
    .map((radio) => radio.textContent ?? "");
}

export function confirmButton(root: HTMLElement): HTMLButtonElement {
  return within(root).getByTestId(ASSIGNEE_PANEL_TEST_ID.confirm) as HTMLButtonElement;
}

export function confirmPanel(root: HTMLElement): void {
  fireEvent.click(confirmButton(root));
}

export function cancelPanel(root: HTMLElement): void {
  fireEvent.click(within(root).getByTestId(ASSIGNEE_PANEL_TEST_ID.cancel));
}

/** 收起时面板先播完动画再卸载，所以要等一会儿。 */
export async function expectPanelClosed(): Promise<void> {
  await waitFor(() => expect(screen.queryByRole("dialog", { name: PANEL_NAME })).toBeNull());
}

/** 打开 → 选「已有对话」→ 点这条对话 → 确定。 */
export function pickExistingThread(title: RegExp, chip?: HTMLElement): void {
  const root = openPanel(chip);
  pickKind(root, "existingThread");
  fireEvent.click(within(root).getByRole("option", { name: title }));
  confirmPanel(root);
}

/** 面板已开着（如看板派单）：选这个类别 → 确定。 */
export function chooseKind(root: HTMLElement, kind: keyof typeof KIND_NAME): void {
  pickKind(root, kind);
  confirmPanel(root);
}

/** 面板已开着：选类别 → 等列表里出现这一项（同事目录是异步拉的）并点它 → 确定。 */
export async function chooseOption(
  root: HTMLElement,
  kind: keyof typeof KIND_NAME,
  name: RegExp,
): Promise<void> {
  pickKind(root, kind);
  fireEvent.click(await within(root).findByRole("option", { name }));
  confirmPanel(root);
}

/** 打开 → 选这个类别（我自己 / 新对话）→ 确定。 */
export function pickAndConfirm(kind: "self" | "newThread", chip?: HTMLElement): void {
  chooseKind(openPanel(chip), kind);
}
