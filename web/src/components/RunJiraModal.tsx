import { useState, type FormEvent } from "react";
import { api } from "../api";
import type { ApprovalMode, Site } from "../types";
import { Checkbox, Modal, Segmented, toast } from "./ui";

export function RunJiraModal({ open, onClose, sites, onCreated }: {
  open: boolean;
  onClose: () => void;
  sites: Site[];
  onCreated: () => void;
}) {
  const [issueKey, setIssueKey] = useState("");
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [mode, setMode] = useState<ApprovalMode>("every");
  const [busy, setBusy] = useState(false);

  const toggleSite = (id: string) =>
    setSiteIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!issueKey.trim() || !siteIds.length) return;
    setBusy(true);
    try {
      const t = await api.runFromJira({ issueKey: issueKey.trim(), siteIds, approvalMode: mode });
      toast.success(`Started ${t.key} for ${issueKey.trim().toUpperCase()}`);
      setIssueKey("");
      setSiteIds([]);
      onCreated();
      onClose();
    } catch (err) {
      toast.error((err as Error).message || "Could not start Jira ticket");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Run from Jira ticket" description="Execute a Jira ticket on selected sites and post a concise worklog back to the same ticket.">
      <form onSubmit={submit}>
        <div className="modal-body" style={{ display: "grid", gap: 14 }}>
          <label className="field">
            <span className="field-label">Jira issue key</span>
            <input className="input mono" data-autofocus placeholder="LC-142" value={issueKey} onChange={(e) => setIssueKey(e.target.value)} required />
          </label>

          <div className="field">
            <span className="field-label">Target sites</span>
            <div style={{ display: "grid", gap: 8, maxHeight: 180, overflowY: "auto", padding: "4px 2px", position: "relative" }}>
              {sites.length === 0 && <span className="muted" style={{ fontSize: 13 }}>No sites connected yet.</span>}
              {sites.map((s) => (
                <label key={s.id} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13.5, cursor: "pointer" }}>
                  <Checkbox checked={siteIds.includes(s.id)} onCheckedChange={() => toggleSite(s.id)} />
                  <span>{s.name}</span>
                  <span className="muted mono" style={{ fontSize: 11.5 }}>{s.url.replace(/^https?:\/\//, "")}</span>
                </label>
              ))}
            </div>
          </div>

          <div className="field">
            <span className="field-label">Approval mode</span>
            <Segmented
              aria-label="Approval mode"
              value={mode}
              onValueChange={(v) => setMode(v as ApprovalMode)}
              items={[
                { value: "every", label: "Ask every change" },
                { value: "request", label: "Ask once" },
                { value: "auto", label: "Auto-approve" },
              ]}
            />
          </div>
        </div>
        <div className="modal-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !issueKey.trim() || !siteIds.length}>
            {busy ? "Starting…" : "Run ticket"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
