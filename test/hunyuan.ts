import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";

const dir = mkdtempSync(path.join(tmpdir(),"dora-mesh-"));
process.env.LC_DATA_DIR = dir;
delete process.env.LC_MCP_SERVERS;
const { MCP_PRESETS, connectEnabledMcpTools, testMcpServer } = await import("../src/mcpClients.js");
const { secrets } = await import("../src/secrets.js");
const { files } = await import("../src/files.js");
const cfg = {...MCP_PRESETS.find(p=>p.id==="hunyuan3d")!,enabled:true};
secrets.saveMcpServers([cfg,{id:"other",name:"other",enabled:true,transport:"http",url:"http://localhost:1"}]);
const png = await sharp({create:{width:10,height:10,channels:3,background:"red"}}).png().toBuffer();
const img = files.save(png,"test.png","image/png");
const manifest = JSON.stringify({asset:{version:"2.0"},meshes:[{primitives:[{attributes:{POSITION:0}}]}]});
const glb = Buffer.alloc(20 + Math.ceil(manifest.length / 4) * 4, 32);
glb.write("glTF");
glb.writeUInt32LE(2,4);
glb.writeUInt32LE(glb.length,8);
glb.writeUInt32LE(glb.length - 20,12);
glb.write("JSON"+manifest,16);
let uploads = 0;
let remote = "/tmp/gradio/example/white_mesh.glb";
const original = global.fetch;
global.fetch = async (url,init) => {
  const u = new URL(String(url));
  assert.equal(u.origin,"https://tencent-hunyuan3d-2.hf.space");
  switch (u.pathname) {
    case "/info": return Response.json({named_endpoints:{"/shape_generation":{parameters:
      "caption image mv_image_front mv_image_back mv_image_left mv_image_right steps guidance_scale seed octree_resolution check_box_rembg num_chunks randomize_seed".split(" ").map(parameter_name=>({parameter_name}))}}});
    case "/upload":
      assert.ok((init!.body as FormData).get("files") instanceof Blob);
      uploads++;
      return Response.json(["/tmp/gradio/input.png"]);
    case "/call/shape_generation":
      assert.equal(JSON.parse(String(init!.body)).data[1].path,"/tmp/gradio/input.png");
      return Response.json({event_id:"abc"});
    case "/call/shape_generation/abc": return new Response('event: heartbeat\ndata: null\n\nevent: complete\ndata: '+JSON.stringify([{path:remote}])+'\n\n');
    case "/file=/tmp/gradio/example/white_mesh.glb": return new Response(glb);
    default: throw Error("Unexpected request");
  }
};
const bundle = await connectEnabledMcpTools({central:true,mesh:{jobId:"job_test",fileIds:[img.id]}});
try {
  assert.deepEqual(Object.keys(bundle.tools).sort(),["mcp_hunyuan3d_generate_mesh","mcp_hunyuan3d_status"]);
  assert.equal((await testMcpServer(cfg)).ok,true);
  const run = (fileId:string)=>bundle.tools.mcp_hunyuan3d_generate_mesh.execute({fileId},{toolCallId:"test",messages:[]});
  const result = async (id:string)=>JSON.stringify(await run(id).catch((e:Error)=>e.message));
  assert.match(await result("file_foreign"),/attached/);
  assert.equal(uploads,0);
  const link = await result(img.id);
  const name = link.match(/job_test\/meshes\/([\w-]+\.glb)/)?.[1];
  assert.ok(name,link);
  assert.deepEqual(readFileSync(path.join(dir,"meshes","job_test",name)),glb);
  glb.writeUInt32LE(0,16);
  assert.match(await result(img.id),/Invalid GLB manifest/);
  remote = "https://other.example/file.glb";
  assert.match(await result(img.id),/Invalid GLB/);
  secrets.saveMcpServers([{...cfg,enabled:false}]);
  const disabled = await connectEnabledMcpTools({central:true});
  assert.deepEqual(Object.keys(disabled.tools),[]);
  await disabled.closeAll();
  console.log("Hunyuan MCP tests passed");
} finally {
  global.fetch = original;
  await bundle.closeAll();
  rmSync(dir,{recursive:true,force:true});
}
