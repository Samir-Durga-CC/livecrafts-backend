import {useCallback,useEffect,useState} from "react";
import {api} from "./api";
import {RunJiraModal} from "./components/RunJiraModal";
import {AppShell} from "./components/shell/AppShell";
import {PageHeader,SidePanel,toast,usePoll} from "./components/ui";
import {Icon} from "./icons";
import type {AutopilotEscalation,BoardTask,Site} from "./types";
import {ago} from "./util";

function ticket(t:BoardTask):AutopilotEscalation {
  const run=t.runs[0];
  return {taskId:t.id,taskKey:t.key,title:t.title,siteId:run?.siteId??"",severity:t.priority==="highest"?"P1":t.priority==="high"?"P2":"P3",
    what:t.detail,tried:run?.result||run?.error||"",jobId:run?.jobId,since:t.createdAt,
    nextStep:t.status==="todo"?"Waiting for your team to review this ticket on the task board.":"Open the task for details."};
}

export default function SupportPage(){
  const [sites,setSites]=useState<Site[]>([]);
  const [escalations,setEscalations]=useState<AutopilotEscalation[]>([]);
  const [tasks,setTasks]=useState<BoardTask[]>([]);
  const [error,setError]=useState("");
  const [ready,setReady]=useState(false);
  const [selected,pick]=useState("");
  const [query,search]=useState("");
  const [filter,show]=useState("All issues");
  const [severity,setSeverity]=useState("");
  const [jira,setJira]=useState(false);
  const [creating,create]=useState(false);
  const [busy,setBusy]=useState(false);
  const [problem,fail]=useState("");
  const load=useCallback(async()=>{
    const [ap,s,b]=await Promise.allSettled([api.autopilot(),api.board().then(b=>b.sites as Site[]),api.board()]);
    if(ap.status==="fulfilled")setEscalations(ap.value.escalations);
    if(s.status==="fulfilled")setSites(s.value);
    if(b.status==="fulfilled")setTasks(b.value.tasks.filter(t=>t.labels.includes("support")));
    setError([ap,s,b].map((r,i)=>r.status==="rejected"?["Escalations","Websites","Tickets"][i]+" unavailable.":"").join(" ").trim());
    setReady(true);
  },[]);
  useEffect(()=>{void load()},[load]);
  usePoll(()=>{if(!busy&&!creating&&!jira)void load()},15000,[busy,creating,jira]);
  const name=(id:string)=>sites.find(s=>s.id===id)?.name??id;
  const key=(e:AutopilotEscalation)=>e.taskId+"/"+e.siteId;
  const status=(e:AutopilotEscalation)=>{
    const task=tasks.find(t=>t.id===e.taskId);
    return !task||task.status==="review"?"Needs review":task.status==="done"?"Closed":"Open";
  };
  const list=[...escalations,...tasks.map(ticket).filter(t=>!escalations.some(e=>key(e)===key(t)))].filter(e=>
    (!severity||e.severity===severity)&&(filter==="All issues"||filter===status(e))&&
    [e.title,e.what,e.taskKey,e.jira,name(e.siteId)].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ).sort((a,b)=>b.since.localeCompare(a.since));
  const current=list.find(e=>key(e)===selected)??list[0];
  async function submit(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault();
    const f=new FormData(event.currentTarget);
    const field=(key:string)=>String(f.get(key)??"").trim();
    if(!field("title")||!field("detail"))return fail("Enter a subject and description.");
    setBusy(true);fail("");
    try{
      const result=await api.createTasks({tasks:[{title:field("title"),detail:field("detail"),labels:["support"]}],siteIds:[field("site")],start:false,approvalMode:"request"});
      const task=result.tasks[0];
      if(!task)throw Error(result.problems[0]?.error||"Could not create ticket.");
      setTasks(old=>[task,...old.filter(t=>t.id!==task.id)]);
      pick(key(ticket(task)));search("");show("All issues");setSeverity("");create(false);
      toast.success("Support ticket "+task.key+" created");
    }catch(e){fail((e as Error).message)}finally{setBusy(false)}
  }
  return <AppShell active="support"><div className="page route-enter">
    <PageHeader title="Support" description="Track support requests and issues that need your attention."
      actions={<><button className="btn" onClick={()=>setJira(true)}>Run Jira ticket</button>
        <button className="btn primary" onClick={()=>{fail("");create(true)}}>+ Create support ticket</button></>}/>
    {error&&<p role="alert">{error} <button className="link" onClick={load}>Retry</button></p>}
    <div className="inbox"><section>
      <div className="issue-tabs">{["All issues","Open","Needs review","Closed"].map(v=><button key={v} aria-pressed={filter===v} onClick={()=>show(v)}>{v}</button>)}</div>
      <div className="issue-search"><input type="search" aria-label="Search issues" placeholder="Search issues…" value={query} onChange={e=>search(e.target.value)}/>
        <select aria-label="Priority" value={severity} onChange={e=>setSeverity(e.target.value)}><option value="">All priorities</option>{["P1","P2","P3"].map(v=><option key={v}>{v}</option>)}</select></div>
      {list.map(e=><button className="issue" key={key(e)} aria-pressed={current===e} onClick={()=>pick(key(e))}><Icon.Ticket size={18}/><span><b>{e.title}</b><small>{name(e.siteId)} · {ago(e.since)} · {e.severity}</small></span></button>)}
      {!list.length&&<p>{ready?"No matching issues.":"Loading issues…"}</p>}
    </section><section>{current?<><div className="report-heading"><h2>{current.title}</h2><span className="issue-status">{status(current)}</span></div>
      <p>{current.taskKey} · {name(current.siteId)} · {new Date(current.since).toLocaleString()}</p>
      <h3>Description</h3><p>{current.what}</p>
      {current.tried&&<><h3>Last attempted steps</h3><p>{current.tried}</p></>}
      <h3>Next step</h3><p>{current.nextStep}</p>
      <details><summary>Technical details</summary>{current.jira&&<p>Jira · {current.jira}</p>}<p>Task · {current.taskId}</p>{current.jobId&&<p>Job · {current.jobId}</p>}</details>
      <a className="btn" href={"/tasks?task="+encodeURIComponent(current.taskKey)}>View task</a>{" "}
      {current.jobId&&<a className="btn primary" href={"/?site="+encodeURIComponent(current.siteId)+"&job="+encodeURIComponent(current.jobId)}>Open conversation</a>}
    </>:<p>Select an issue or create a support ticket.</p>}</section></div>
    <SidePanel open={creating} title="Create support ticket" onClose={()=>{if(!busy)create(false)}}>
      {creating&&<form className="ticket-form" onSubmit={submit}>
        <p>This creates a support task for your workspace team. It won’t start automatically or send a Jira request.</p>
        {sites.length?<><label>Website<select name="site" required>{sites.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
        <label>Subject<input name="title" required maxLength={150}/></label>
        <label>Description<textarea name="detail" required rows={7} placeholder="What happened? What did you expect?"/></label>
        {problem&&<p role="alert">{problem}</p>}<button className="btn primary" disabled={busy}>{busy?"Creating…":"Create support ticket"}</button></>:<a href="/">Connect a website first</a>}
      </form>}
    </SidePanel><RunJiraModal open={jira} onClose={()=>setJira(false)} sites={sites} onCreated={()=>void load()}/>
  </div></AppShell>;
}