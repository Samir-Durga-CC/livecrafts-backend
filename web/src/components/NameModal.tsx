import { useState, type FormEvent } from "react";
import { Modal } from "./ui";

const msg = (e: unknown) => (e as Error).message;

/** One name to type: a new workspace, renaming a workspace or a dashboard. */
export function NameModal({ title, label, initial = "", saveLabel, description, onClose, onSave }: {
  title: string; label: string; initial?: string; saveLabel: string; description?: string; onClose: () => void; onSave: (name: string) => Promise<void>;
}) {
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!v.trim()) return;
    setBusy(true); setErr("");
    try { await onSave(v.trim()); onClose(); } catch (e2) { setErr(msg(e2)); } finally { setBusy(false); }
  }
  return (
    <Modal onClose={onClose} title={title} description={description} size="sm"
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy || !v.trim()} onClick={() => void submit()}>{busy ? "Saving…" : saveLabel}</button></>}>
      <form className="field" onSubmit={submit}>
        <label className="field-label" htmlFor="ws-name">{label}</label>
        <input id="ws-name" className="input" data-autofocus value={v} onChange={(e) => setV(e.target.value)} maxLength={60} />
        {err && <div className="banner error" role="alert">{err}</div>}
      </form>
    </Modal>
  );
}
