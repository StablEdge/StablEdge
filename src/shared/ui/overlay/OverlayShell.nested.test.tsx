/**
 * 浮层里打开、portal 到浮层 DOM 外面的子层（AppModal 等）：在子层里点击 / 按 Esc 不能关掉浮层；
 * Esc 只关最上层；浮层外部的真实点击仍然关闭浮层。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../AppModal";
import { DropdownShell } from "./DropdownShell";
import { nextOverlayLayerSeq, OVERLAY_LAYER_ATTR } from "./overlayLayer";
import { OverlayShell } from "./OverlayShell";

vi.mock("../../../stores/browserOverlaySuspend", () => ({
  useSuspendBrowserViewsForOverlay: vi.fn(),
}));

const onConfirm = vi.fn();
/** 子层序号要比随后挂载的弹窗大。 */
const LAYER_STEP = 10;

function Harness() {
  const [open, setOpen] = useState(false);
  const [modal, setModal] = useState(false);
  return (
    <div>
      <button type="button">outside</button>
      <OverlayShell
        open={open}
        onOpenChange={setOpen}
        floatingProps={{ "aria-label": "panel" }}
        trigger={({ ref, getReferenceProps }) => (
          <button {...getReferenceProps()} ref={ref}>
            Open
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
              <input aria-label="reason" />
            </AppModalBody>
            <AppModalFooter>
              <button
                type="button"
                onClick={() => {
                  onConfirm();
                  setModal(false);
                }}
              >
                confirm
              </button>
            </AppModalFooter>
          </AppModal>
        ) : null}
      </OverlayShell>
    </div>
  );
}

async function openModal() {
  const user = userEvent.setup();
  render(<Harness />);
  await user.click(screen.getByRole("button", { name: "Open" }));
  await screen.findByRole("dialog", { name: "panel" });
  await user.click(screen.getByRole("button", { name: "ask" }));
  await screen.findByRole("dialog", { name: "confirm-title" });
  return user;
}

function panelOpen(): boolean {
  return screen.queryByRole("dialog", { name: "panel" }) !== null;
}

describe("OverlayShell nested portal layers", () => {
  it("clicking inside a modal opened from the overlay keeps the overlay open", async () => {
    onConfirm.mockClear();
    const user = await openModal();
    await user.click(screen.getByLabelText("reason"));
    await user.type(screen.getByLabelText("reason"), "abc");
    await user.click(screen.getByRole("button", { name: "confirm" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "confirm-title" })).not.toBeInTheDocument(),
    );
    expect(panelOpen()).toBe(true);
  });

  it("Escape inside the modal closes only the modal", async () => {
    const user = await openModal();
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "confirm-title" })).not.toBeInTheDocument(),
    );
    expect(panelOpen()).toBe(true);
    // 再按一次 Esc：此时浮层是最上层，照常关闭。
    await user.keyboard("{Escape}");
    await waitFor(() => expect(panelOpen()).toBe(false));
  });

  it("a real outside press still closes the overlay", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("dialog", { name: "panel" });
    await user.click(screen.getByRole("button", { name: "outside" }));
    await waitFor(() => expect(panelOpen()).toBe(false));
  });
});

function ModalWithDropdown() {
  const [modal, setModal] = useState(true);
  const [menu, setMenu] = useState(false);
  if (!modal) return null;
  return (
    <AppModal variant="compact" onClose={() => setModal(false)}>
      <AppModalHeader title="modal-title" />
      <AppModalBody>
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
      </AppModalBody>
    </AppModal>
  );
}

describe("OverlayShell inside a modal", () => {
  it("Escape in a dropdown opened from a modal closes only the dropdown; next Escape closes the modal", async () => {
    const user = userEvent.setup();
    render(<ModalWithDropdown />);
    await user.click(screen.getByRole("button", { name: "pick" }));
    await screen.findByRole("listbox");
    screen.getByRole("button", { name: "choice" }).focus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(screen.getByRole("dialog", { name: "modal-title" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "modal-title" })).not.toBeInTheDocument(),
    );
  });

  it("Escape bubbling up from a higher layer that does not stop it leaves the modal open", () => {
    // 上面的下拉有 floating-ui 自己拦住合成事件；这里模拟不拦的子层，锁住 ModalRoot 的「只关最上层」。
    const onClose = vi.fn();
    const childSeq = nextOverlayLayerSeq() + LAYER_STEP;
    render(
      <AppModal variant="compact" onClose={onClose}>
        <AppModalHeader title="modal-title" />
        <div {...{ [OVERLAY_LAYER_ATTR]: childSeq }}>
          <button type="button">inner</button>
        </div>
      </AppModal>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "inner" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });
});
