/**
 * F19：浮层里打开的弹窗要盖住浮层本身——遮罩层级高于浮层、挂在 body 下居中，
 * 且不带任何定位用的内联样式；主界面里打开的弹窗仍是 z-modal；弹窗里的下拉高于弹窗。
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import tailwindConfig from "../../../../tailwind.config";
import { AppModal, AppModalBody, AppModalHeader } from "../AppModal";
import {
  MODAL_ABOVE_POPOVER_LAYER_CLASS,
  MODAL_ABOVE_POPOVER_Z_INDEX,
  MODAL_LAYER_CLASS,
  POPOVER_Z_INDEX,
} from "../modalConstants";
import { TitlebarPanelShell } from "../TitlebarPanelShell";
import { DropdownShell } from "./DropdownShell";

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

const POSITION_STYLE_PROPS = ["left", "top", "right", "bottom", "transform", "position"] as const;
const Z_CLASS_PREFIX = "z-";

function zValueOfClass(className: string): number {
  const registered = (tailwindConfig.theme?.extend?.zIndex ?? {}) as Record<string, string>;
  return Number(registered[className.slice(Z_CLASS_PREFIX.length)]);
}

function expectNoPositionStyle(element: HTMLElement): void {
  for (const prop of POSITION_STYLE_PROPS) expect(element.style[prop]).toBe("");
}

function PanelWithModal({ withDropdown = false }: { withDropdown?: boolean }) {
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState(false);
  const [menu, setMenu] = useState(false);
  return (
    <TitlebarPanelShell
      open={open}
      onOpenChange={setOpen}
      ariaLabel="panel"
      trigger={({ ref, getReferenceProps }) => (
        <button {...getReferenceProps()} ref={ref} type="button">
          Messages
        </button>
      )}
    >
      <button type="button" onClick={() => setModal(true)}>
        ask
      </button>
      {modal ? (
        <AppModal variant="compact" onClose={() => setModal(false)}>
          <AppModalHeader title="confirm-title" />
          <AppModalBody>
            {withDropdown ? (
              <DropdownShell
                open={menu}
                onOpenChange={setMenu}
                trigger={({ ref, getReferenceProps }) => (
                  <button {...getReferenceProps()} ref={ref} type="button">
                    pick
                  </button>
                )}
              >
                <button type="button">choice</button>
              </DropdownShell>
            ) : (
              <p>card-body</p>
            )}
          </AppModalBody>
        </AppModal>
      ) : null}
    </TitlebarPanelShell>
  );
}

async function openModal(withDropdown = false) {
  const user = userEvent.setup();
  render(<PanelWithModal withDropdown={withDropdown} />);
  await user.click(screen.getByRole("button", { name: "Messages" }));
  await user.click(await screen.findByRole("button", { name: "ask" }));
  const dialog = await screen.findByRole("dialog", { name: "confirm-title" });
  return { user, dialog };
}

describe("modal opened from an overlay (F19)", () => {
  it("registers the raised modal layer above popovers", () => {
    expect(MODAL_ABOVE_POPOVER_Z_INDEX).toBeGreaterThan(POPOVER_Z_INDEX);
    expect(zValueOfClass(MODAL_ABOVE_POPOVER_LAYER_CLASS)).toBe(MODAL_ABOVE_POPOVER_Z_INDEX);
  });

  it("covers the panel: portalled to body, centered, layer above the panel, no inline positioning", async () => {
    const { dialog } = await openModal();
    const panel = screen.getByRole("dialog", { name: "panel" });
    expect(dialog.parentElement).toBe(document.body);
    expect(panel.contains(dialog)).toBe(false);
    expect(dialog).toHaveClass("fixed", "inset-0", "items-center", "justify-center");
    expect(dialog).toHaveClass(MODAL_ABOVE_POPOVER_LAYER_CLASS);
    expect(zValueOfClass(MODAL_ABOVE_POPOVER_LAYER_CLASS)).toBeGreaterThan(
      Number(panel.style.zIndex),
    );
    const card = dialog.firstElementChild as HTMLElement;
    expect(card.contains(screen.getByText("card-body"))).toBe(true);
    expect(dialog.getAttribute("style")).toBeNull();
    expect(card.getAttribute("style")).toBeNull();
    expectNoPositionStyle(dialog);
    expectNoPositionStyle(card);
  });

  it("a dropdown inside that modal stacks above the modal", async () => {
    const { user } = await openModal(true);
    await user.click(screen.getByRole("button", { name: "pick" }));
    const listbox = await screen.findByRole("listbox");
    expect(Number(listbox.style.zIndex)).toBeGreaterThan(MODAL_ABOVE_POPOVER_Z_INDEX);
  });

  it("a modal outside any overlay keeps the default layer", () => {
    render(
      <AppModal variant="compact" onClose={() => undefined}>
        <AppModalHeader title="plain" />
      </AppModal>,
    );
    const dialog = screen.getByRole("dialog", { name: "plain" });
    expect(dialog).toHaveClass(MODAL_LAYER_CLASS);
    expect(dialog).not.toHaveClass(MODAL_ABOVE_POPOVER_LAYER_CLASS);
  });

  it("an explicit layerClassName wins over the automatic layer", async () => {
    render(
      <AppModal variant="compact" onClose={() => undefined} layerClassName="z-[10001]">
        <AppModalHeader title="custom" />
      </AppModal>,
    );
    const dialog = screen.getByRole("dialog", { name: "custom" });
    expect(dialog).toHaveClass("z-[10001]");
    expect(dialog).not.toHaveClass(MODAL_LAYER_CLASS);
  });
});
