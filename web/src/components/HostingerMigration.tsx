import { useEffect, useState } from "react";
import { api } from "../api";
import { DialogFrame } from "./ui";

type Plan = Awaited<ReturnType<typeof api.hostingerMigration>>;

export function HostingerMigration({ siteId, close }: { siteId:string; close:()=>void }) {
  const [plan,setPlan] = useState<Plan>();
  const [error,setError] = useState("");
  const [home,setHome] = useState(0);
  const [domain,setDomain] = useState("");
  const [code,setCode] = useState("");
  const [busy,setBusy] = useState(false);
  const running = !plan || !["idle","expired","complete","failed","ready"].includes(plan.phase);
  useEffect(()=>{
    if (!running || busy || error) return;
    let active=true;
    const timer=setTimeout(()=>{
      api.hostingerMigration(siteId).then(v=>{ if(active) setPlan(v); })
        .catch(e=>{if(active) setError(e.message);});
    },plan?2000:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[siteId,plan,running,busy,error]);
  async function submit(action:"prepare"|"approve") {
    setBusy(true);setError("");
    try {
      const result=await api.hostingerMigration(siteId,action==="prepare"?{action}:{action,id:plan?.id,domain,home,code});
      setPlan(result);setHome(0);setDomain("");
    } catch(e) {setError((e as Error).message);}
    finally {setBusy(false);setCode("");}
  }
  return <DialogFrame label="Deploy to Hostinger" onClose={close}>
    <div className="dialog deploy-dialog">
      <h2>Deploy to Hostinger</h2>
      <p className="muted small">Railway site {siteId}</p>
      {plan && <p>Destination <strong>{plan.domain}</strong></p>}
      {running && !error && <p role="status">{plan?.phase ?? "Checking destination"}…</p>}
      {plan?.phase==="idle" && <p>Prepare a private copy with pending changes applied. The Railway site stays unchanged. {plan.domain.includes("/")?"After approval, Hostinger will install WordPress in a new project folder. Existing folders are protected.":"Only a fresh Hostinger WordPress installation is supported."}</p>}
      {plan?.phase==="expired" && <p>The package expired. Prepare a new copy to review.</p>}
      {plan?.phase==="ready" && <>
        <p>{plan.changes} pending change groups included. Select the public homepage. All published pages, themes, plugins and uploads in the package will be transferred.</p>
        <fieldset style={{maxHeight:180,overflow:"auto"}}><legend>Homepage</legend>
          {plan.pages?.map(p=><label className="check" key={p.id}><input type="radio" name="homepage" checked={home===p.id} onChange={()=>setHome(p.id)}/>{p.title || "Untitled"} (#{p.id})</label>)}
        </fieldset>
        <p className="banner small">{plan.domain.includes("/")?"Approval creates a new WordPress install and database in this project.":"Approval replaces starter content."} Only approve trusted themes and plugin code. Backup runs before import.</p>
        <p className="small">Expires at {new Date(plan.until!).toLocaleTimeString()}</p>
        <label>Type {plan.domain} to confirm<input className="input" value={domain} onChange={e=>setDomain(e.target.value)} autoComplete="off"/></label>
        <label>Deployment approval code<input type="password" className="input" autoComplete="off" value={code} onChange={e=>setCode(e.target.value)}/></label>
      </>}
      {plan?.phase==="complete" && <p role="status">Homepage verified. <a href={"https://"+plan.domain} target="_blank" rel="noreferrer">Open website</a></p>}
      {(error || plan?.error) && <p role="alert" className="banner error">{error || plan?.error}</p>}
      <div className="dialog-actions">
        <button className="btn" onClick={close}>Close</button>
        {plan && ["idle","expired","failed"].includes(plan.phase) && <button className="btn primary" disabled={busy} onClick={()=>void submit("prepare")}>Prepare migration</button>}
        {plan?.phase==="ready" && <button className="btn primary" disabled={busy || !home || !code || domain!==plan.domain} onClick={()=>void submit("approve")}>Approve and deploy</button>}
      </div>
    </div>
  </DialogFrame>;
}
