// Exercise BrowserPane's WebSocket path without starting a remote browser session.
import { build } from "esbuild";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";

const bundle = await build({
  stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
    import { createRoot } from "react-dom/client";
    import { PageInspector } from "./src/workspace/PageInspector";
    import { BrowserPane } from "./src/workspace/BrowserPane";
    import { api } from "./src/api";
    import "./src/theme.css";
    import "./src/styles.css";
    import "./src/workspace/workspace.css";
    import "./src/workspace/browser-panel.css";
    api.browserTicket = async () => ({available:true, control:true, status:{open:true, control:"person"}});
    api.browserInspect = async (_, x, y) => {
      window.point = [x,y];
      return {element:{tag:"h1",selector:"h1",text:"Original",box:{x:20,y:20,w:340,h:45},
        styles:{color:"black",backgroundColor:"white",opacity:"1",fontSize:"24px",fontFamily:"Arial",fontWeight:"700"}}};
    };
    window.events = [];
    window.WebSocket = class {
      readyState = 1;
      static OPEN = 1;
      send(data) { window.events.push(JSON.parse(data)); }
      close() {}
      constructor() {
        setTimeout(() => {
          window.emit = event => this.onmessage({data:JSON.stringify(event)});
          this.onopen();
          this.onmessage({data:JSON.stringify({type:"tab",active:"admin",tabs:["admin"],width:800,height:600})});
          window.emit({type:"url",tab:"admin",url:"https://example.test/",title:"Homepage"});
          const c = document.createElement("canvas");
          c.width=800; c.height=600;
          const ctx=c.getContext("2d");
          ctx.fillStyle="white"; ctx.fillRect(0,0,800,600);
          ctx.fillStyle="black"; ctx.font="bold 24px Arial"; ctx.fillText("Original",20,44);
          c.toBlob(data=>this.onmessage({data}),"image/jpeg");
        }, 20);
      }
    };
    createRoot(document.body).render(<><div className="browser-panel" style={{height:600,width:640,display:"flex"}}>
      <BrowserPane jobId="local" running={false} actionLabel="Clicking CTA button" onSendAnnotations={v=>window.note=v}/>
    </div>
      <div style={{position:"absolute",top:0,left:660,width:480,height:480}}>
        <PageInspector url="https://example.test/" device="desktop" width={480} height={480} scale={1}
          comments={[]} onDone={()=>{}} onComment={()=>window.submitted=true}
          html={'<h1 onclick="parent.postMessage({type: &quot;lc-element-picked&quot;, selector: &quot;h1&quot;}, &quot;*&quot;)">Pick me</h1>'}/>
      </div>
    </>);
  ` },
  jsx:"automatic", bundle:true, write:false, outdir:"out", external:["/fonts/*","/assets/*"],
  define:{"process.env.NODE_ENV":'"production"'},
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  page.on("pageerror", console.error);
  await page.route("**/*", r => r.request().isNavigationRequest() ? r.fulfill({contentType:"text/html",body:"<body></body>"}) : r.abort());
  await page.goto("http://localhost/");
  for (const f of bundle.outputFiles) {
    if (f.path.endsWith(".css")) await page.addStyleTag({content:f.text});
    if (f.path.endsWith(".js")) await page.addScriptTag({content:f.text});
  }
  const click = name => page.getByRole("button",{name,exact:true}).click();
  await page.waitForSelector(".bp-screen canvas[width='800']");
  await page.evaluate(() => {
    window.emit({type:"control",by:"assistant"});
    window.emit({type:"act",kind:"click",tab:"admin",x:760,y:555,w:30,h:30,dur:0});
  });
  await page.locator(".bp-ripple").waitFor();
  const pill = page.locator(".bp-cursor.on .bp-action-label");
  assert.equal(await pill.innerText(),"Clicking CTA button");
  const label = await pill.boundingBox(), screen = await page.locator(".bp-screen").boundingBox();
  assert.ok(label.x >= screen.x && label.x + label.width <= screen.x + screen.width && label.y + label.height <= screen.y + screen.height);
  await page.evaluate(() => window.emit({type:"control",by:"person"}));
  await page.locator(".bp-cursor.on").waitFor({state:"detached"});
  await click("Comment on page");
  await page.waitForSelector(".bp-screen canvas[width='800']");
  const pick = async () => {
    await page.locator(".bp-screen").click({position:{x:40,y:32}});
    await click("Edit element properties");
    await page.getByLabel("Text",{exact:true}).fill("Updated");
    await page.getByLabel("Font size").fill("28px");
    const proof = page.locator(".bp-local-proof div");
    assert.equal(await proof.innerText(),"Updated");
    assert.equal(await proof.evaluate(el=>getComputedStyle(el).fontSize),"28px");
  };
  await page.locator(".bp-screen").click({position:{x:40,y:32}});
  await page.getByLabel("Element comment").fill("Discard");
  await click("Cancel comment");
  assert.equal(await page.getByLabel("Element comment").count(),0);
  await pick();
  assert.equal(await page.getByLabel("Element comment").inputValue(),"");
  assert.deepEqual(await page.evaluate(()=>window.point),[50,40]);
  await click("Cancel");
  assert.equal(await page.locator(".bp-local-proof").count(),0);
  await pick();
  await click("Confirm changes");
  await click("Send");
  assert.match(await page.evaluate(()=>window.note),/Updated.*Font size: 28px/);
  assert.equal(await page.evaluate(()=>window.events.some(e=>e.type==="mouse")),false);
  const heading = page.frameLocator(".page-inspector iframe").locator("h1");
  await heading.click();
  await page.getByLabel("Element comment").fill("Discard this too");
  await click("Edit element properties");
  await page.getByLabel("Text",{exact:true}).fill("Temporary");
  await click("Cancel comment");
  await page.frameLocator(".page-inspector iframe").getByText("Pick me").waitFor();
  assert.equal(await page.locator(".element-card").count(),0);
  assert.equal(await page.evaluate(()=>window.submitted),undefined);
  await page.context().setOffline(true);
  await page.getByText("Not connected").waitFor();
  await page.context().setOffline(false);
  await page.getByText("Not connected").waitFor({state:"hidden"});
} finally { await browser.close(); }
