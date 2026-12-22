import {useEffect,useState} from "react";
import type {JobSummary, Site} from "./types";
import type {Check} from "./siteChecks";
import type {PluginHistoryEntry} from "./plugins";
import {api} from "./api";
import {useShell} from "./components/shell/ShellContext";
import {runHref} from "./router";
import {ago} from "./util";

export type Traffic={day:string; visits:number}[];
type ChartProps={traffic:Traffic;update:(t:Traffic)=>void};

export function Activity({jobs,plugins=[],full=false}:{jobs:JobSummary[];plugins?:PluginHistoryEntry[];full?:boolean}){
  const shell=useShell();
  const entries=jobs.flatMap(j=>{
    const href=j.origin?.kind==="automation"?runHref(j.origin.taskId,j.siteId):"/?site="+encodeURIComponent(j.siteId)+"&job="+encodeURIComponent(j.id);
    const name=shell.sites.find(s=>s.id===j.siteId)?.name;
    return [{at:j.updatedAt,title:shell.titleOf(j),meta:[name,j.status.replaceAll("_"," ")].join(" · "),href},
      ...(full?(j.changes??[]).map(c=>({at:c.at,title:c.title,meta:[c.tool,c.revertedAt?"Reverted":c.status,c.verification?.status].filter(Boolean).join(" · "),href})):[])];
  });
  for(const p of plugins) entries.push({at:p.at,title:p.name+" · "+p.action.replaceAll("_"," "),meta:[p.by,p.from+" → "+p.to,p.result].join(" · "),href:""});
  return <section className="business-log"><h2>{full?"Activity history":"Recent activity"}</h2>
    {!entries.length && <p>No recorded activity yet.</p>}
    {entries.sort((a,b)=>b.at.localeCompare(a.at)).map((e,i)=><div key={i}>
      <span>{e.href?<a href={e.href}>{e.title}</a>:<b>{e.title}</b>}<small>{e.meta}</small></span>
      <time title={new Date(e.at).toLocaleString()}>{ago(e.at)}</time></div>)}
  </section>;
}

function TrafficChart({traffic,update}:ChartProps){
  const [days,range]=useState(30);
  const [error,fail]=useState("");
  const [hover,highlight]=useState<number>();
  async function read(file:File){
    try{
      if(file.size>500000)throw Error("Choose a CSV under 500 KB.");
      const lines=(await file.text()).trim().split(/\r?\n/);
      if(/^date,visits$/i.test(lines[0]))lines.shift();
      const dates=new Set<string>();
      const next=lines.map(line=>{
        const [day,count,extra]=line.trim().split(",");
        if(extra!==undefined||!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day||dates.has(day)||!/^\d{1,10}$/.test(count??""))throw Error("Use one row per date, for example 2026-12-01,154.");
        dates.add(day);
        return {day,visits:Number(count)};
      }).sort((a,b)=>a.day.localeCompare(b.day));
      if(!next.length)throw Error("The file contains no visits.");
      update(next);highlight(undefined);fail("");
    }catch(e){fail((e as Error).message);}
  }
  const last=traffic.at(-1);
  const rows=traffic.filter(r=>last && Date.parse(last.day)-Date.parse(r.day)<days*86400000);
  const max=Math.max(1,...rows.map(r=>r.visits));
  const pts=rows.map(r=>[rows.length===1?300:600*(Date.parse(r.day)-Date.parse(rows[0].day))/(Date.parse(rows.at(-1)!.day)-Date.parse(rows[0].day)),145-r.visits*135/max]);
  const focus=rows[hover??-1]??last;
  return <section className="traffic-box"><div className="report-heading"><h2>Website traffic</h2>
    <select aria-label="Traffic range" value={days} onChange={e=>{range(+e.target.value);highlight(undefined)}}>{[7,30,90,365].map(d=><option key={d} value={d}>{d} days</option>)}</select></div>
    {focus && <><b>{focus.visits.toLocaleString()} visits · {focus.day}</b>
      <svg viewBox="-6 0 612 155" role="img" aria-label="Daily visits" onMouseLeave={()=>highlight(undefined)}>
        <defs><linearGradient id="visitsFill" x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".22"/><stop offset="1" stopColor="currentColor" stopOpacity="0"/></linearGradient></defs>
        {[10,55,100,145].map(y=><path key={y} d={"M0 "+y+"h600"} stroke="var(--line)"/>)}
        {rows.length>1&&<polygon fill="url(#visitsFill)" points={"0,145 "+pts.join(" ")+" 600,145"}/>}
        <polyline fill="none" stroke="currentColor" strokeWidth="2.5" points={pts.join(" ")}/>
        {pts.map(([x,y],i)=><g key={i} onMouseEnter={()=>highlight(i)}><circle cx={x} cy={y} r={focus===rows[i]?5:2} fill="currentColor"/><rect x={x-300/rows.length} width={600/rows.length} height="150" fill="transparent"/></g>)}
      </svg><div className="report-heading"><small>{rows[0].day}</small><small>{last?.day}</small></div>
      <details><summary>{rows.reduce((n,r)=>n+r.visits,0).toLocaleString()} visits across {rows.length} reported days</summary>{rows.map(r=><p key={r.day}>{r.day} · {r.visits.toLocaleString()}</p>)}</details></>}
    <p>Import daily visits from your analytics export. CSV columns: date,visits (YYYY-MM-DD). Stored only until you leave Websites or reload.</p>
    <label className="btn">Import CSV<input className="sr-only" type="file" accept=".csv" onChange={e=>{const f=e.target.files?.[0];if(f)void read(f);e.target.value=""}}/></label>
    {last && <button className="btn ghost" onClick={()=>update([])}>Clear data</button>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}

export function SiteReport({site,jobs,check,back,traffic,update,refresh}:ChartProps & {refresh:()=>void;site:Site;jobs:JobSummary[];check?:Check;back:()=>void}){
  const [version,reload]=useState(0);
  const [plugins,setPlugins]=useState<PluginHistoryEntry[]>([]);
  const [updates,setUpdates]=useState("Checking…");
  const [note,setNote]=useState("");
  const web=site.kind==="web"; // not WordPress: no plugins, no workspace
  useEffect(()=>{
    if(web)return;
    let live=true;
    api.pluginHistory(site.id).then(r=>{if(live)setPlugins(r.history)},()=>{if(live)setNote("Plugin activity unavailable.")});
    api.plugins(site.id).then(r=>{if(live)setUpdates(String(r.plugins.filter(p=>p.update&&!p.self).length))},()=>{if(live)setUpdates("Unavailable")});
    return ()=>{live=false};
  },[site.id,version]);
  const url="/?site="+encodeURIComponent(site.id);
  const st=check?.status;
  return <div className="page site-report">
    <button className="link" style={{alignSelf:"start"}} onClick={back}>← All websites</button>
    <div className="report-heading"><h1 className="page-title">{site.name}</h1>{web?<a className="btn primary" href={site.url} target="_blank" rel="noreferrer">Visit site</a>:<a className="btn primary" href={url}>Open workspace</a>}</div>
    <div className="report-grid"><section><div className="report-heading"><h2>Current health</h2><button className="btn sm" onClick={()=>{refresh();setNote("");setUpdates("Checking…");reload(n=>n+1)}}>Refresh</button></div>
      {Object.entries({"Connection":!check?"Checking…":st?.ok?(web?"Online":"Connected"):"Unreachable","Response time":st?.ms?st.ms+" ms":"—","Phone speed":check?.phone!=null?check.phone+"/100":"Not tested",...(web?{"Desktop speed":check?.desktop!=null?check.desktop+"/100":"Not tested"}:{}),"Last speed test":check?.speedAt?ago(check.speedAt):"—",...(web?{}:{"Plugin updates":updates,"WordPress":st?.wp??"—"}),"Last checked":check?ago(new Date(check.at).toISOString()):"—"}).map(([k,v])=><div className="report-fact" key={k}>{k}<b>{v}</b></div>)}
      {!web&&<a className="link" href={url+"&tab=health&layout=split"}>Full health report →</a>}</section>
      <TrafficChart traffic={traffic} update={update}/></div>
    {web&&check?.speedError&&<p role="status">The last speed test failed: {check.speedError}</p>}{note&&<p>{note}</p>}{!web&&<Activity full jobs={jobs} plugins={plugins}/>}
  </div>;
}