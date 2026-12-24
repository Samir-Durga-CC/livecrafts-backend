import { useRef, type ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@ui-sdk/react/dialog";
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { Icon } from "../../icons";
import { cx } from "./cx";

/**
 * A modal task or form (ui-sdk Dialog: native top layer, focus trapped, Escape and the backdrop close it).
 * Give it a title; put the form in `children` and its buttons in `footer`. Render it while open, or keep it rendered
 * and drive `open`.
 */
export function Modal({ open = true, onClose, title, description, children, footer, size = "md", dismissible = true, className, bodyClassName }: {
  open?: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode;
  size?: "sm" | "md" | "lg" | "xl"; dismissible?: boolean; className?: string; bodyClassName?: string;
}) {
  const body = useRef<HTMLDivElement>(null);
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} dismissible={dismissible}>
      <DialogBackdrop />
      <DialogContent className={cx("modal", `modal-${size}`, className)} initialFocus={() => firstField(body.current)}>
        <header className="modal-head">
          <div className="modal-titles">
            <DialogTitle className="modal-title">{title}</DialogTitle>
            {description && <DialogDescription className="modal-desc">{description}</DialogDescription>}
          </div>
          <DialogClose className="icon-btn modal-x" aria-label="Close"><Icon.Close size={16} /></DialogClose>
        </header>
        <div ref={body} className={cx("modal-body", bodyClassName)}>{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </DialogContent>
    </Dialog>
  );
}

/** Where a form dialog starts: the field marked `data-autofocus`, else its first field (React's autoFocus sets no attribute). */
function firstField(root: HTMLElement | null) {
  return root?.querySelector<HTMLElement>("[data-autofocus]")
    ?? root?.querySelector<HTMLElement>("input:not([type='hidden'], [disabled]), textarea:not([disabled]), select:not([disabled])")
    ?? null;
}

/**
 * The frame for the older dialogs that bring their own card (`<form className="dialog">…</form>`): ui-sdk behaviour
 * (top layer, focus, Escape, backdrop) around the markup they already have. Name it with `label` (or put a
 * DialogTitle inside).
 */
export function DialogFrame({ onClose, label, children, dismissible = true }: { onClose: () => void; label?: string; children: ReactNode; dismissible?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }} dismissible={dismissible}>
      <DialogBackdrop />
      <DialogContent ref={frame} className="dialog-frame" aria-label={label} initialFocus={() => firstField(frame.current)}>{children}</DialogContent>
    </Dialog>
  );
}
export { DialogTitle, DialogDescription, DialogClose };

/**
 * A detail panel that slides in from the right (a ui-sdk Dialog placed at the edge): for a row's details without
 * leaving the list. Full screen on phones.
 */
export function SidePanel({ open = true, onClose, title, description, actions, children, footer, className, modal = true, initialFocus, edge }: {
  open?: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; footer?: ReactNode; className?: string;
  /** false: the panel sits beside the page, which stays usable (no backdrop; outside clicks do not close it). */
  modal?: boolean;
  /** Drawn first inside the panel, e.g. a resize handle on its edge. */
  edge?: ReactNode;
  /** A CSS selector for what gets focus when it opens (default: the first control). */
  initialFocus?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} modal={modal} closeOnOutsidePress={modal}>
      {modal && <DialogBackdrop className="side-backdrop" />}
      <DialogContent className={cx("side-panel", className)} {...(initialFocus ? { initialFocus } : {})}>
        {edge}
        <header className="side-head">
          <div className="side-titles">
            <DialogTitle className="side-title">{title}</DialogTitle>
            {description && <DialogDescription className="side-desc">{description}</DialogDescription>}
          </div>
          {actions}
          <DialogClose className="icon-btn" aria-label="Close"><Icon.Close size={16} /></DialogClose>
        </header>
        <div className="side-body thin-scroll">{children}</div>
        {footer && <footer className="side-foot">{footer}</footer>}
      </DialogContent>
    </Dialog>
  );
}

/** The phone menu: a sheet from the left edge that can be swiped away (ui-sdk Drawer). */
export function Sheet({ open, onOpenChange, label, side = "left", children }: {
  open: boolean; onOpenChange: (open: boolean) => void; label: string; side?: "left" | "right"; children: ReactNode;
}) {
  return (
    <Drawer open={open} onOpenChange={(o) => onOpenChange(o)} side={side}>
      <DrawerBackdrop />
      <DrawerContent className="sheet-nav">
        <DrawerTitle className="sr-only">{label}</DrawerTitle>
        {children}
      </DrawerContent>
    </Drawer>
  );
}
