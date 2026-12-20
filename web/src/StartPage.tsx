import { useState, type ReactNode } from "react";
import { api } from "./api";
import type { Site } from "./types";
import { SiteDialog } from "./components/Dialogs";
import { toast } from "./components/ui";

const examples = [
  ["Architecture studio", "FORMA", "Architecture for modern living", "Build a minimalist architecture portfolio with large project photography, a studio introduction and a contact form."],
  ["Local bakery", "Belle Pâtisserie", "Artisan pastries baked fresh daily", "Build a warm bakery website with a seasonal menu, opening hours and an enquiry form."],
  ["Travel guide", "Alpine Trails", "Hiking retreats in the Alps", "Create an alpine travel guide with hiking itineraries, difficulty ratings and a trip enquiry form."]
];

export function StartPage({ composer, choose, added }: { composer: ReactNode; choose: (text:string)=>void; added:(site:Site)=>void }) {
  const [connect, setConnect] = useState(false);
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try { await api.downloadPlugin(); toast.success("Downloaded livecrafts.zip"); }
    catch(e){toast.error((e as Error).message);}
    finally { setBusy(false); }
  }
  return <main className="start-page thin-scroll"><div className="start-inner">
    <div className="start-focus">
      <h1>{connect ? "Connect WordPress" : "What would you like to build?"}</h1>
      {connect && <p>Connect an existing WordPress site to manage it from Livecrafts.</p>}
      <div className="start-options">
        <button aria-pressed={!connect} onClick={()=>setConnect(false)}>Build a new site</button>
        <button aria-pressed={connect} onClick={()=>setConnect(true)}>Connect WordPress</button>
      </div>
      <div hidden={connect}>{composer}</div>
      {connect && <div className="connect-steps">
        <section><h2>Download the plugin</h2>
          <ol><li>In WordPress, open <b>Plugins → Add New → Upload Plugin</b>.</li>
          <li>Choose <b>livecrafts.zip</b> and click <b>Install Now</b>.</li>
          <li>Click <b>Activate Plugin</b>.</li></ol>
          <button className="btn" disabled={busy} onClick={download}>{busy?"Downloading…":"↓ Download plugin"}</button>
        </section>
        <SiteDialog inline onAdded={added} onClose={()=>{}}/>
      </div>}
    </div>
    {!connect && <section className="example-section"><h2>Start with an example</h2>
      <div className="examples">{examples.map(([name,brand,title,text],i)=>
        <button key={name} onClick={()=>choose(text)}><span style={{backgroundPosition:"center "+i*50+"%"}}><small>{brand}</small><strong>{title}</strong></span>{name}</button>)}</div>
    </section>}
  </div></main>;
}