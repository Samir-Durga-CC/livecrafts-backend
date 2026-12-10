import { Toast, ToastAction, ToastClose, ToastDescription, ToastRegion, ToastTitle, toast } from "@ui-sdk/react/toast";
import { Icon } from "../../icons";
import { ConfirmHost } from "./confirm";

/**
 * One toast system for the whole app: `toast("Saved")`, `toast.success(…)`, `toast.error(…)`,
 * `toast("Archived", { action: { label: "Undo", onAction } })`. Notices only - questions go through confirmAction.
 */
export { toast };

export function Toaster({ align = "end" }: { align?: "center" | "end" }) {
  return (
    <ToastRegion side="bottom" align={align} maxVisible={3}>
      {() => (
        <Toast>
          <span className="toast-ico" data-show="success"><Icon.CircleCheck size={16} /></span>
          <span className="toast-ico" data-show="error"><Icon.CircleX size={16} /></span>
          <span className="toast-ico" data-show="warning"><Icon.Alert size={16} /></span>
          <span className="toast-ico" data-show="info"><Icon.Info size={16} /></span>
          <span className="toast-ico" data-show="loading"><span className="spin" /></span>
          <div className="toast-text"><ToastTitle /><ToastDescription /></div>
          <ToastAction />
          <ToastClose aria-label="Dismiss"><Icon.Close size={14} /></ToastClose>
        </Toast>
      )}
    </ToastRegion>
  );
}

/** Mount once per page: the toast stack and the confirm dialog. */
export function UiRoot({ toastAlign = "end" }: { toastAlign?: "center" | "end" }) {
  return <><Toaster align={toastAlign} /><ConfirmHost /></>;
}
