import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

// Shared dialog shell: traps Tab focus while open, moves focus in on mount,
// restores it to whatever triggered the modal on close, and closes on Escape
// or a click on the overlay itself.
export function Modal({ titleId, onClose, children }) {
  const dialogRef = useRef(null);

  useEffect(() => {
    const previouslyFocused = document.activeElement;
    const dialog = dialogRef.current;
    const first = dialog.querySelector(FOCUSABLE_SELECTOR);
    (first || dialog).focus();

    return () => previouslyFocused?.focus?.();
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    const handleKeyDown = (e) => {
      if (e.defaultPrevented || e.isComposing) return;
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
        (item) => item.tabIndex >= 0 && !item.matches(":disabled, input[type=hidden]") &&
          !item.closest("[hidden], [inert]")
      );
      if (items.length === 0) return;
      const firstItem = items[0];
      const lastItem = items[items.length - 1];
      if (!dialog.contains(document.activeElement) || document.activeElement === dialog) {
        e.preventDefault();
        (e.shiftKey ? lastItem : firstItem).focus();
      } else if (e.shiftKey && document.activeElement === firstItem) {
        e.preventDefault();
        lastItem.focus();
      } else if (!e.shiftKey && document.activeElement === lastItem) {
        e.preventDefault();
        firstItem.focus();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      style={overlayStyle}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div ref={dialogRef} style={modalStyle} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <button type="button" onClick={onClose} style={modalCloseStyle} aria-label="Close">×</button>
        {children}
      </div>
    </div>
  );
}

const overlayStyle = {
  position: "fixed", top: 0, left: 0, right: 0, bottom: 0,
  background: "var(--overlay)", zIndex: 2000, display: "flex",
  alignItems: "center", justifyContent: "center",
};
const modalStyle = {
  background: "var(--surface)", border: "1px solid var(--border)",
  borderRadius: "var(--radius-lg)", boxShadow: "var(--shadow-md)",
  padding: "2rem", boxSizing: "border-box", minWidth: "min(300px, 90vw)", maxWidth: "90vw",
  maxHeight: "90dvh", overflow: "auto", overscrollBehavior: "contain",
  textAlign: "center", position: "relative",
};
const modalCloseStyle = {
  position: "absolute", top: 12, right: 12, background: "none",
  border: "none", minWidth: 32, minHeight: 32, fontSize: 20, cursor: "pointer", color: "var(--text-muted)",
};
