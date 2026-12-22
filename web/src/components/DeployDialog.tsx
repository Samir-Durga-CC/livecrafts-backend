import { useEffect, useState } from "react";
import { api, type DeployState } from "../api";
import { DialogFrame, toast } from "./ui";
import { Icon } from "../icons";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit", day: "numeric", month: "short" });

/**
 * Put the drafts live. The person types their WordPress (or deploy) password: it goes straight to the site and is not
 * kept. They can also let the assistant deploy by itself until tonight or for 7 days - a deploy pass the site makes and
 * this backend keeps away from the AI. Each deploy with the pass is in the site's release history and access log.
 */
export function DeployDialog({ web, siteId, siteName, onClose, onDeployed }: { /** An HTML website: no password of its own, a hosting account instead. */ web?: boolean; siteId: string; siteName: string; onClose: () => void; onDeployed?: () => void }) {
  const [st, setSt] = useState<DeployState | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [password, setPassword] = useState("");
  const [keep, setKeep] = useState<"" | "today" | "week">("");
  const [notes, setNotes] = useState("");
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => { api.deployState(siteId).then(setSt).catch((e) => setLoadErr((e as Error).message)); }, [siteId]);

  const items = st?.check.items ?? [];
  const conflicts = st?.check.conflicts?.length ?? 0;
  const errors = st?.check.errors?.length ?? 0;
  const nothing = !!st && items.length === 0;
  const noHosting = !!web && st?.check.hosting === false;
  const asks = st?.check.asks_for === "deploy_password" ? "Deploy password" : "Your WordPress password";

  async function deploy(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await api.deploy(siteId, { password, keepPass: keep || null, notes, force });
      setPassword("");
      setSt(r);
      toast(keep ? `Deployed. The assistant may deploy until ${r.pass ? when(r.pass.expires) : "the pass ends"}.` : "Deployed. Your changes are live.");
      onDeployed?.(); onClose();
    } catch (x) { setErr((x as Error).message); setPassword(""); }
    finally { setBusy(false); }
  }

  async function revoke() {
    setBusy(true); setErr("");
    try { setSt(await api.revokeDeployPass(siteId)); toast("The assistant can no longer deploy by itself."); }
    catch (x) { setErr((x as Error).message); }
    finally { setBusy(false); }
  }

  return (
    <DialogFrame onClose={onClose} label="Deploy">
      <form className="dialog deploy-dialog" onSubmit={deploy}>
        <h2>Deploy to {siteName}</h2>
        <p className="muted small">Visitors see your draft changes after you deploy. {web ? "The old files are kept: undo a change in Review changes, or ask the assistant to take back a whole deploy." : "Every deploy can be rolled back from the release history."}</p>
        {noHosting && <div className="banner error" role="alert">DORA cannot put files on this website yet: it is not on the hosting account connected in Settings › Browser, hosting, speed. Your drafts are kept.</div>}

        {!st && !loadErr && <p className="muted small" role="status">Checking the drafts…</p>}
        {loadErr && <div className="banner error" role="alert">{loadErr}</div>}

        {st && (
          <div className="deploy-list" aria-label="What goes live">
            {nothing ? <p className="muted small">There are no draft changes to deploy.</p> : (
              <ul>
                {items.slice(0, 8).map((it, i) => <li key={i}><b>{it.object}</b><span className="muted"> - {it.changes.slice(0, 3).join(", ")}{it.changes.length > 3 ? ` +${it.changes.length - 3}` : ""}</span></li>)}
                {items.length > 8 && <li className="muted">and {items.length - 8} more</li>}
              </ul>
            )}
            {errors > 0 && <p className="banner error small">{errors} draft{errors > 1 ? "s" : ""} can no longer be applied. Revert {errors > 1 ? "them" : "it"} in Review changes first.</p>}
            {conflicts > 0 && (
              <label className="check small"><input type="checkbox" checked={force} onChange={(e) => setForce(e.target.checked)} />
                Someone changed the live site under {conflicts} draft{conflicts > 1 ? "s" : ""} since {conflicts > 1 ? "they were" : "it was"} made. Deploy anyway (the drafts win).</label>
            )}
          </div>
        )}

        {st?.pass && (
          <div className="deploy-pass" role="note">
            <Icon.Key size={15} />
            <span>The assistant may deploy by itself until <b>{when(st.pass.expires)}</b>{st.pass.uses ? ` - used ${st.pass.uses}×` : ""}.</span>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void revoke()}>Stop now</button>
          </div>
        )}

        {!nothing && st && (
          <>
            {!web && <label>{asks}
              <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} autoFocus />
              <small className="muted">Sent to your site to check it. DORA does not keep it, and the AI never sees it.</small>
            </label>}
            <label>Note for the release history <small className="muted">(optional)</small>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} placeholder="New homepage hero, pricing table fix" />
            </label>
            {st.passesSupported && (
              <fieldset className="deploy-keep"><legend>Let the assistant deploy by itself</legend>
                <label className="check"><input type="radio" name="keep" checked={keep === ""} onChange={() => setKeep("")} /> No, ask me each time</label>
                <label className="check"><input type="radio" name="keep" checked={keep === "today"} onChange={() => setKeep("today")} /> Until tonight</label>
                <label className="check"><input type="radio" name="keep" checked={keep === "week"} onChange={() => setKeep("week")} /> For 7 days</label>
                <small className="muted">Each deploy it makes is marked in the release history, and you can stop it here or in WordPress (Settings → Livecrafts).</small>
              </fieldset>
            )}
          </>
        )}

        {err && <div className="banner error" role="alert">{err}</div>}
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={onClose}>{nothing ? "Close" : "Cancel"}</button>
          {!nothing && <button className="btn primary" disabled={busy || !st || (!web && !password) || noHosting || errors > 0 || (conflicts > 0 && !force)}>{busy ? "Deploying…" : "Deploy"}</button>}
        </div>
      </form>
    </DialogFrame>
  );
}
