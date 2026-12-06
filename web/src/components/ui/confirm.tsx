import type { ReactNode } from "react";
import { AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle, createConfirm } from "@ui-sdk/react/alert-dialog";
import { Icon } from "../../icons";
import { cx } from "./cx";

export interface ConfirmOptions {
  title: string;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Deleting, discarding, revoking: the confirm button says so in red. */
  destructive?: boolean;
}

const ask = createConfirm<ConfirmOptions>();

/**
 * "Are you sure?" from anywhere: `if (!(await confirmAction({ title, description, confirmLabel, destructive }))) return;`
 * Resolves true only when the confirm button is pressed. Never window.confirm. Needs <UiRoot /> on the page.
 */
export const confirmAction = (o: ConfirmOptions): Promise<boolean> => ask(o);

/** Renders the questions confirmAction asks (an AlertDialog: it never closes on an outside press). */
export function ConfirmHost() {
  return (
    <AlertDialog controller={ask.controller}>
      <AlertDialogBackdrop />
      <AlertDialogContent<ConfirmOptions> className="modal modal-sm confirm">
        {(state) => {
          const o = state.payload;
          return (
            <>
              <div className="confirm-body">
                {o?.destructive && <span className="confirm-ico"><Icon.Alert size={18} /></span>}
                <div>
                  <AlertDialogTitle className="modal-title">{o?.title}</AlertDialogTitle>
                  {o?.description && <AlertDialogDescription className="modal-desc">{o.description}</AlertDialogDescription>}
                </div>
              </div>
              <div className="modal-foot">
                <AlertDialogClose className="btn">{o?.cancelLabel ?? "Cancel"}</AlertDialogClose>
                <AlertDialogClose className={cx("btn", o?.destructive ? "danger-solid" : "primary")} value="confirm">{o?.confirmLabel ?? "Continue"}</AlertDialogClose>
              </div>
            </>
          );
        }}
      </AlertDialogContent>
    </AlertDialog>
  );
}
