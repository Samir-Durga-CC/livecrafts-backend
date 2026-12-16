import { Icon } from "../icons";

export type PauseKind = "note" | "edit";

/** Shown above the message box while a chat is paused: continue as is, or say something first. */
export function PausedBar({ kind, onKind, onContinue, busy }: { kind: PauseKind; onKind: (k: PauseKind) => void; onContinue: () => void; busy?: boolean }) {
  return (
    <div className="pause-strip">
      <span role="status">Paused</span>
      <select aria-label="Message type" value={kind} onChange={e => onKind(e.target.value as PauseKind)}>
        <option value="note">Add a note</option>
        <option value="edit">Correct my request</option>
      </select>
      <button type="button" onClick={onContinue} disabled={busy}><Icon.Play size={12} /> Resume</button>
      {kind === "edit" && <small>Sending replaces your request and reverts conflicting changes.</small>}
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
        <button className="pb-btn primary" onClick={onContinue}><Icon.Play size={12} /> Resume</button>
      </div>
    </div>
  );
}
