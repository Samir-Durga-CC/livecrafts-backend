import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { siteBox } from "./opencode/sandboxHost.js";
import { RUN_AS_LC, shQuote } from "./shellSandbox/index.js";
import { secrets } from "./secrets.js";
import { hostinger } from "./hostinger.js";
import type { Site } from "./types.js";
import { isSandboxWordPressSite } from "./wpbox/sandboxSite.js";

type Target = { domain:string; directory?:string; adminEmail?:string; host:string; user:string; port:number; keyFile:string; knownHosts:string };
export const destination = (t:Target) => t.domain + (t.directory ? "/"+t.directory : "");
export function installerParams(t:Target,version:string) {
  if (!t.directory || !t.adminEmail) throw new Error("Missing project settings");
  return {username:t.user, domain:t.domain, directory:t.directory, overwrite:false, version,
    site_title:t.directory, language:"en_US", credentials:{email:t.adminEmail,login:"lc_"+token().slice(0,12),password:"Aa9!"+token()}};
}
type Plan = { site:string; domain:string; id:string; phase:string; error?:string; pages?:{id:number;title:string}[]; changes?:number; bytes?:number; until?:number };
type Run = { plan:Plan; target:Target; file:string; sha:string; version:string; source:string };
const runs = new Map<string, Run>();
const uploads = new Map<string, { file:string; done?:Promise<string> }>();
const token = () => randomBytes(20).toString("hex");
const limit = 256*1024*1024;

export function migrationTarget(): Target {
  let t: Target;
  try { t = JSON.parse(process.env.LC_HOSTINGER_SSH || "{}"); } catch { throw new Error("Invalid Hostinger settings."); }
  if (!t || !/^(?:[a-z0-9][a-z0-9-]*\.)+[a-z]{2,}$/.test(t.domain||"") || !/^[a-zA-Z0-9][\w.-]*$/.test(t.host||"")
    || !/^u\d+$/.test(t.user||"") || !Number.isInteger(t.port) || t.port<1 || t.port>65535
    || ![t.keyFile,t.knownHosts].every(f=>typeof f==="string" && /^\/[\w./-]+$/.test(f))
    || (process.env.LC_HOSTINGER_APPROVAL||"").length<16) throw new Error("Set up a Hostinger destination, SSH key, verified host key and approval code on the server first.");
  if (t.domain==="project-in-progress.com" && !t.directory) throw new Error("A separate project folder is required on this domain.");
  if (t.directory!==undefined && (typeof t.directory!=="string" || !/^[a-z0-9][a-z0-9-]{1,62}$/.test(t.directory)
      || /^(wp-admin|wp-includes|wp-content|cgi-bin)$/.test(t.directory) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t.adminEmail||"")))
    throw new Error("Configure a separate project folder and WordPress administrator email.");
  return t;
}

export function checkApproval(p: Plan, b: any, now=Date.now()) {
  const secret = Buffer.from(process.env.LC_HOSTINGER_APPROVAL || "");
  const supplied = Buffer.from(typeof b.code==="string" ? b.code : "");
  if (p.phase!=="ready" || !p.until || now>=p.until || b.id!==p.id || b.domain!==p.domain || !p.pages?.some(x=>x.id===b.home)
    || secret.length<16 || supplied.length!==secret.length || !timingSafeEqual(secret,supplied)) throw new Error("Check the approval code, domain, homepage and package expiry.");
}

// A single-use upload capability for the sandbox. No SSH key or Hostinger credential enters the sandbox.
export async function receiveMigration(req:IncomingMessage,res:ServerResponse) {
  const key = String(req.headers.authorization || "").replace(/^Bearer /,"");
  const upload = uploads.get(key);
  const size = Number(req.headers["content-length"]);
  if (!upload || req.method!=="PUT" || !(size>0 && size<=limit)) { res.writeHead(403).end(); return; }
  uploads.delete(key);
  const hash = createHash("sha256");
  req.on("data", chunk=>hash.update(chunk));
  upload.done = pipeline(req,createWriteStream(upload.file,{flags:"wx",mode:0o600})).then(()=>hash.digest("hex"));
  try { await upload.done; res.writeHead(201).end(); } catch { res.writeHead(500).end(); }
}

async function ssh(t:Target, command:string, file?:string) {
  const child=spawn("ssh",["-F","/dev/null","-o","BatchMode=yes","-o","IdentitiesOnly=yes","-o","StrictHostKeyChecking=yes",
    "-o","UserKnownHostsFile="+t.knownHosts,"-o","ConnectTimeout=12","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=3",
    "-i",t.keyFile,"-p",String(t.port),t.user+"@"+t.host,command],{timeout:900000,windowsHide:true});
  let out="";
  child.stdout.on("data",b=>{out=(out+b).slice(-8192);});
  child.stderr.resume();
  const exit=new Promise<number|null>((resolve,reject)=>{ child.on("error",reject); child.on("close",resolve); });
  if(!file) child.stdin.end();
  const [code]=await Promise.all([exit,file?pipeline(createReadStream(file),child.stdin):Promise.resolve()]);
  if(code!==0) throw new Error(out.includes("LC_RESTORED")?"Destination restored from backup.":"Check the destination and backup before retrying.");
  return out;
}

const script = async (name:string) => (await readFile(path.resolve("migration",name),"utf8")).replace(/\r\n/g,"\n");
const write = (file:string,content:string) => "printf %s "+shQuote(Buffer.from(content).toString("base64"))+" | base64 -d > "+file;
async function placement(t:Target) {
  const found=await hostinger.findPlacement("https://"+t.domain);
  if (!found || found.username!==t.user || found.domain!==t.domain) throw new Error("Hostinger account/domain mismatch.");
}
// Never let WP-CLI discover a parent site's wp-config.php in an unprovisioned folder.
function folderCheck(t:Target, ready:boolean) {
  const path = '"$HOME/domains/'+t.domain+'/public_html"';
  return 'set -e; cd '+path+'; test "$(pwd -P)" = '+path+'; '+
    (ready ? 'test ! -L '+t.directory+'; test -f '+t.directory+'/wp-config.php; test ! -L '+t.directory+'/wp-config.php; echo LC_FOLDER_READY'
      : 'test ! -e '+t.directory+'; test ! -L '+t.directory+'; echo LC_FOLDER_FREE');
}

async function prepare(site:Site,r:Run,wake?:()=>{ok:boolean;error?:string},fromAgent=false) {
  const {plan:p,target:t}=r;
  const key=token();
  try {
    const started=wake?.();
    if (started && !started.ok) throw new Error("Could not start the sandbox.");
    const box=await siteBox(site.id);
    if(!box || box.chats > (fromAgent?1:0) || box.closing) throw new Error("Open the sandbox, wait for active work to finish, then retry.");
    await box.wp.catch(()=>{throw new Error("WordPress did not start.");});
    const base=secrets.shellSandboxSettings().publicUrl;
    if(!base?.startsWith("https://")) throw new Error("Configure the backend's public HTTPS address.");
    p.phase="Checking Hostinger";
    await placement(t);
    if(t.directory) await ssh(t,folderCheck(t,false));
    else await ssh(t,'set -e; cd "$HOME/domains/'+t.domain+'/public_html"; test -f wp-config.php');
    p.phase="Packaging sandbox";
    box.lastUsed=Date.now();
    const upload:{file:string;done?:Promise<string>}={file:r.file};
    uploads.set(key,upload);
    const cmd=[
      'set -eu','umask 077','d=$(mktemp -d)',"trap 'rm -rf -- \"$d\"' EXIT",'cd "$d"',
      'test -f /site/wp-content/database/.ht.sqlite',
      'cp -a /site wp','cd wp','export LC_BOX_URL='+shQuote(site.url),
      'test ! -L wp-content && test ! -L wp-content/database || exit 1',
      'mv wp-content/database ../copied-db','mkdir wp-content/database',
      'php -r '+shQuote(`$db = new PDO("sqlite:/site/wp-content/database/.ht.sqlite"); $db->exec("PRAGMA busy_timeout=5000"); $db->exec("VACUUM INTO 'wp-content/database/.ht.sqlite'");`),
      'sed -i "s|/site/wp-content/plugins/sqlite-database-integration|$PWD/wp-content/plugins/sqlite-database-integration|g" wp-content/db.php',
      write("../export.php",await script("export.php")),
      'wp --path="$PWD" eval-file ../export.php',
      'curl --max-time 240 --fail --silent --show-error -H '+shQuote("Authorization: Bearer "+key)+' -T ../package.zip '+shQuote(base.replace(/\/+$/,"")+"/integrations/hostinger/package")
    ].join("\n");
    const out=await box.provider.exec(box.sandboxId,RUN_AS_LC+" sh -c "+shQuote(cmd),420);
    const line=out.stdout.split("\n").find(x=>x.startsWith("LC_MANIFEST="));
    if(out.exitCode || out.truncated || !line || !upload.done) throw new Error("Export failed");
    const m=JSON.parse(line.slice(12));
    if(m.sha!==await upload.done || m.source!==site.url.replace(/\/+$/,"") || !/^\d+(\.\d+)+$/.test(m.version) ||
      !Array.isArray(m.pages) || !m.pages.length || !m.pages.every((v:any)=>Number.isSafeInteger(v.id)&&v.id>0&&typeof v.title==="string")) throw new Error("Package validation failed");
    r.sha=m.sha; r.source=m.source; r.version=m.version;
    p.pages=m.pages; p.changes=Number(m.changes); p.phase="ready"; p.until=Date.now()+15*60000;
    setTimeout(()=>{ if(p.phase==="ready"){p.phase="expired";void clean(r);} },15*60000).unref();
  } catch(e) {
    p.error=p.phase==="Starting"?(e as Error).message:p.phase==="Checking Hostinger"?"Check Hostinger and SSH. A project folder must be unused. Existing folders are protected.":"Check sandbox changes, custom tables, disk space and the 256 MB package limit.";
    p.phase="failed";await clean(r);
  } finally {uploads.delete(key);}
}
async function clean(r:Run) {await rm(path.dirname(r.file),{recursive:true,force:true}).catch(()=>{});}
async function install(r:Run,home:number) {
  const {plan:p,target:t}=r;
  const dir='"$HOME/.livecrafts/'+p.id+'"';
  try {
    await placement(t);
    if(t.directory){
      p.phase="Creating isolated WordPress project";
      await ssh(t,folderCheck(t,false));
      await hostinger.execute("wordpress_installations_install",installerParams(t,r.version));
      let ready=false;
      for(let i=0;i<36;i++){
        await new Promise(resolve=>setTimeout(resolve,10000));
        const check=await ssh(t,folderCheck(t,true)+'; cd '+t.directory+'; wp --skip-plugins --skip-themes core is-installed; echo LC_INSTALLED').catch(()=>"");
        if(check.includes("LC_INSTALLED")){ready=true;break;}
      }
      if(!ready) throw new Error("Provisioning not confirmed");
    }
    p.phase="Uploading";
    await ssh(t,'set -e; umask 077; mkdir -p "$HOME/.livecrafts"; mkdir '+dir+'; '+write(dir+'/import.php',await script("import.php"))+'; '+write(dir+'/install.sh',await script("install.sh")));
    await ssh(t,"umask 077; cat > "+dir+"/package.zip",r.file);
    p.phase="Backing up, importing and verifying";
    const args=[t.domain,p.id,String(home),r.source,r.sha,r.version,t.directory||""].map(shQuote).join(" ");
    const out=await ssh(t,"bash "+dir+"/install.sh "+args);
    if(!out.includes("LC_VERIFIED")) throw new Error();
    p.phase="complete";
  } catch(e) {
    p.error=(e as Error).message.startsWith("Destination restored")?"Deployment failed. Destination restored from backup.":"Deployment unconfirmed. Check Hostinger and ~/.livecrafts/"+p.id+" before retrying.";
    p.phase="failed";
  } finally {await clean(r);}
}

export async function migration(site:Site, action:string, body:any={},wake?:()=>{ok:boolean;error?:string},fromAgent=false) {
  if (fromAgent && action!=="prepare" && action!=="status") throw new Error("Owner approval is required.");
  if(!isSandboxWordPressSite(site)||site.build?.pending) throw new Error("Choose a created Railway WordPress site.");
  const t=migrationTarget();
  const current=runs.get(site.id);
  if(action==="status") return current?.plan ?? {phase:"idle",domain:destination(t),site:site.id};
  if(action==="approve" && current) {
    checkApproval(current.plan,body);
    if(JSON.stringify(t)!==JSON.stringify(current.target)) throw new Error("Destination changed. Prepare again.");
    current.plan.phase="Uploading";
    void install(current,body.home);
    return current.plan;
  }
  if(action!=="prepare") throw new Error("Prepare a new package.");
  if([...runs.values()].some(r=>r.plan.domain===destination(t) && !["failed","expired","complete"].includes(r.plan.phase))) throw new Error("Another deployment is pending for this destination.");
  const plan:Plan={site:site.id,domain:destination(t),id:token(),phase:"Starting"};
  const r:Run={plan,target:t,source:"",sha:"",version:"",file:""};
  runs.set(site.id,r);
  try { r.file=path.join(await mkdtemp(path.join(tmpdir(),"lc-deploy-")),"package.zip"); }
  catch {runs.delete(site.id);throw new Error("Cannot create private staging folder.");}
  void prepare(site,r,wake,fromAgent);
  return plan;
}
