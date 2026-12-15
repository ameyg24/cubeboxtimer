// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Modal } from "../Modal.jsx";

// Every dialog in the app (settings, profile, shortcuts) is this same shell,
// so testing it directly covers all three without needing to render the
// whole app and its Firebase/timer machinery.
function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button onClick={() => setOpen(true)}>Open settings</button>
      {open && (
        <Modal titleId="test-title" onClose={() => setOpen(false)}>
          <h2 id="test-title">Test dialog</h2>
          <input aria-label="Some field" />
        </Modal>
      )}
    </div>
  );
}

describe("Modal", () => {
  it("moves focus inside itself when it opens", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole("button", { name: "Open settings" }));

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
  });

  it("keeps focus across rerenders and uses the latest Escape handler", async () => {
    const user = userEvent.setup();
    const original = vi.fn();
    const updated = vi.fn();
    const dialog = (onClose) => (
      <Modal titleId="title" onClose={onClose}>
        <h2 id="title">Edit solve</h2>
        <input aria-label="Note" />
      </Modal>
    );
    const { rerender } = render(dialog(original));
    const field = screen.getByRole("textbox");
    await user.click(field);
    rerender(dialog(updated));

    expect(field).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(updated).toHaveBeenCalledTimes(1);
    expect(original).not.toHaveBeenCalled();
  });

  it("is labelled and marked modal for assistive tech", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open settings" }));

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog).toHaveAccessibleName("Test dialog");
  });

  it("traps Tab so it cycles within the dialog instead of escaping to the page", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open settings" }));

    const closeButton = screen.getByRole("button", { name: "Close" });
    const field = screen.getByRole("textbox", { name: "Some field" });

    expect(document.activeElement).toBe(closeButton);
    await user.tab();
    expect(document.activeElement).toBe(field);
    await user.tab();
    expect(document.activeElement).toBe(closeButton);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(field);
  });

  it("closes on Escape and returns focus to whatever opened it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole("button", { name: "Open settings" });

    await user.click(opener);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });

  it("closes when the overlay itself is clicked, but not when the dialog content is clicked", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open settings" }));

    await user.click(screen.getByRole("dialog"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    const overlay = screen.getByRole("dialog").parentElement;
    await user.click(overlay);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes without submitting a parent form", async () => {
    const user = userEvent.setup();
    const submit = vi.fn((event) => event.preventDefault());
    const close = vi.fn();
    render(<form onSubmit={submit}><Modal onClose={close} /></form>);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(close).toHaveBeenCalledOnce();
    expect(submit).not.toHaveBeenCalled();
  });

  it("skips disabled fieldsets", async () => {
    const user = userEvent.setup();
    render(
      <Modal onClose={vi.fn()}>
        <textarea aria-label="Note" />
        <fieldset disabled><button>Save</button></fieldset>
      </Modal>
    );
    await user.tab({ shift: true });
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("skips programmatic-only buttons", async () => {
    const user = userEvent.setup();
    render(
      <Modal onClose={vi.fn()}>
        <textarea aria-label="Note" />
        <button tabIndex={-1}>Preview</button>
      </Modal>
    );
    await user.tab({ shift: true });
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("skips hidden inputs", async () => {
    const user = userEvent.setup();
    render(
      <Modal onClose={vi.fn()}>
        <textarea aria-label="Note" />
        <input type="hidden" name="session" />
      </Modal>
    );
    await user.tab({ shift: true });
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("skips collapsed panels", async () => {
    const user = userEvent.setup();
    render(
      <Modal onClose={vi.fn()}>
        <textarea aria-label="Note" />
        <div hidden><button>Advanced</button></div>
      </Modal>
    );
    await user.tab({ shift: true });
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("skips inert panels", async () => {
    const user = userEvent.setup();
    render(
      <Modal onClose={vi.fn()}>
        <textarea aria-label="Note" />
        <div inert><button>Unavailable</button></div>
      </Modal>
    );
    await user.tab({ shift: true });
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("lets a child consume Escape", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    render(
      <Modal onClose={close}>
        <input onKeyDown={(event) => event.preventDefault()} />
      </Modal>
    );
    await user.tab();
    await user.keyboard("{Escape}");
    expect(close).not.toHaveBeenCalled();
  });

  it("recovers reverse Tab after removing a focused field", async () => {
    const user = userEvent.setup();
    const close = vi.fn();
    const { rerender } = render(<Modal onClose={close}><input /></Modal>);
    await user.tab();
    expect(screen.getByRole("textbox")).toHaveFocus();
    rerender(<Modal onClose={close}><button>Done</button></Modal>);
    await user.tab({ shift: true });
    expect(screen.getByRole("button", { name: "Done" })).toHaveFocus();
  });
});
