import { Icon } from "../icons";

export type PauseKind = "note" | "edit";

/** Shown above the message box while a chat is paused: continue as is, or say something first. */
export function PausedBar({ kind, onKind, onContinue, busy }: { kind: PauseKind; onKind: (k: PauseKind) => void; onContinue: () => void; busy?: boolean }) {
  return (
    <div className="paused-bar" role="status">
      <div className="pb-top">
        <span className="pb-badge" aria-hidden="true"><Icon.Pause size={12} /></span>
        <span className="pb-title">Paused</span>
      </div>
      <p className="pb-hint">Everything finished so far is kept. Continue where it stopped, or type below first: add a note to this request, or correct it.</p>
      <div className="pb-actions">
        <button className="pb-btn primary" onClick={onContinue} disabled={busy}><Icon.Play size={12} /> Continue</button>
        <div className="pb-kind" role="radiogroup" aria-label="What your message is">
          <button role="radio" aria-checked={kind === "note"} className={kind === "note" ? "pb-btn on" : "pb-btn"} onClick={() => onKind("note")} title="Extra instruction - the same request continues">Add a note</button>
          <button role="radio" aria-checked={kind === "edit"} className={kind === "edit" ? "pb-btn on" : "pb-btn"} onClick={() => onKind("edit")} title="Replace what you asked for - changes already made that conflict are reverted">Correct my request</button>
        </div>
      </div>
    </div>
  );
}

/** Shown when a chat stopped on its own (the server restarted, or an error): what happened, and Continue. */
export function InterruptedBar({ failed, error, onContinue }: { failed: boolean; error?: string; onContinue: () => void }) {
  return (
    <div className={failed ? "paused-bar failed" : "paused-bar"} role="status">
      <div className="pb-top">
        <span className="pb-badge" aria-hidden="true">{failed ? <Icon.Alert size={12} /> : <Icon.Pause size={12} />}</span>
        <span className="pb-title">{failed ? "Stopped by an error" : "Interrupted"}</span>
      </div>
      <p className="pb-hint">{failed ? (error ? error.slice(0, 160) : "Something went wrong.") : "The server restarted while I was working."} Everything finished so far is kept.</p>
      <div className="pb-actions">
        <button className="pb-btn primary" onClick={onContinue}><Icon.Play size={12} /> Continue</button>
      </div>
    </div>
  );
}
