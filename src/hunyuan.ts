import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMCPClient } from "@ai-sdk/mcp";
import { z } from "zod";
import sharp from "sharp";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "./config.js";
import { files } from "./files.js";

const host = "https://tencent-hunyuan3d-2.hf.space";
export type MeshScope = { jobId: string; fileIds: string[]; signal?: AbortSignal };
const parameters = "caption image mv_image_front mv_image_back mv_image_left mv_image_right steps guidance_scale seed octree_resolution check_box_rembg num_chunks randomize_seed";

async function request(route: string, signal: AbortSignal, init: RequestInit = {}, limit = 2_000_000) {
  const res = await fetch(host + route, { ...init, signal, redirect: "error" });
  if (!res.ok || !res.body) throw Error(`Hunyuan3D HTTP ${res.status}. Check Space availability and ZeroGPU quota.`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) throw Error("Space response too large");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function checkSpace(cancel?: AbortSignal) {
  const timeout = AbortSignal.timeout(15000);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  const info = JSON.parse((await request("/info", signal)).toString());
  const endpoint = info.named_endpoints?.["/shape_generation"];
  if (endpoint?.parameters?.map((p: {parameter_name: string}) => p.parameter_name).join(" ") !== parameters)
    throw Error("Hunyuan3D shape API unavailable or changed. Check the adapter before uploading.");
  return "Shape API available. Shared ZeroGPU capacity and quota are not guaranteed.";
}

async function generate(scope: MeshScope | undefined, fileId: string, cancel: AbortSignal) {
  if (!scope?.fileIds.includes(fileId) || !/^[\w-]+$/.test(scope.jobId)) throw Error("Use an image attached to this chat.");
  const { meta, buf } = files.read(fileId);
  if (!/^image\/(png|jpe?g|webp)$/.test(meta.mime)) throw Error("Attach a PNG, JPEG or WebP.");
  const image = sharp(buf, { limitInputPixels: 40000000 });
  if (!["jpeg","png","webp"].includes((await image.metadata()).format ?? "")) throw Error("Invalid image format");
  const png = await image.rotate().resize(2048,2048,{fit:"inside",withoutEnlargement:true}).png().toBuffer();
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(300000), ...(scope.signal ? [scope.signal] : [])]);
  await checkSpace(signal);
  const form = new FormData();
  form.append("files", new Blob([new Uint8Array(png)], {type:"image/png"}), "input.png");
  const [uploaded] = JSON.parse((await request("/upload", signal, {method:"POST",body:form})).toString());
  if (typeof uploaded !== "string" || !uploaded.endsWith(".png")) throw Error("Space did not accept the image");
  const data = [null,{path:uploaded,orig_name:"input.png",meta:{_type:"gradio.FileData"}},null,null,null,null,30,5,1234,256,true,8000,true];
  const route = "/call/shape_generation";
  const { event_id } = JSON.parse((await request(route,signal,{
    method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({data}),
  })).toString());
  if (!/^[\w-]+$/.test(event_id ?? "")) throw Error("No generation ticket returned");
  const events = (await request(route+"/"+event_id,signal)).toString();
  const result = events.match(/^event: complete\r?\ndata: (.+)$/m);
  if (!result) throw Error("Mesh generation failed. Check the image, Space queue and ZeroGPU quota.");
  const [file] = JSON.parse(result[1]);
  const remote = file?.path;
  if (typeof remote !== "string" || !/^\/[\w./-]+\.glb$/i.test(remote) || remote.includes(".."))
    throw Error("Invalid GLB output path");
  const glb = await request("/file="+remote,signal,{},100_000_000);
  if (glb.length < 20 || glb.toString("ascii",0,4)!=="glTF" || glb.readUInt32LE(4)!==2 || glb.readUInt32LE(8)!==glb.length)
    throw Error("Invalid GLB output");
  const jsonSize = glb.readUInt32LE(12);
  if (glb.readUInt32LE(16) !== 0x4e4f534a || jsonSize > glb.length - 20 || jsonSize > 16_000_000)
    throw Error("Invalid GLB manifest");
  const manifest = JSON.parse(glb.toString("utf8", 20, 20 + jsonSize));
  if (manifest.asset?.version !== "2.0" || !manifest.meshes?.some((m: {primitives?: unknown[]}) => m.primitives?.length))
    throw Error("Space returned a GLB without a mesh");
  if ([...(manifest.buffers ?? []), ...(manifest.images ?? [])].some(resource => resource.uri))
    throw Error("Expected a self-contained GLB");
  const dir = path.join(config.dataDir,"meshes",scope.jobId);
  const name = randomUUID()+".glb";
  await mkdir(dir,{recursive:true});
  await writeFile(path.join(dir,name),glb,{flag:"wx",mode:0o600});
  return `[Download 3D mesh](/jobs/${scope.jobId}/meshes/${name})`;
}

export async function openHunyuan(scope?: MeshScope) {
  const server = new McpServer({name:"hunyuan3d",version:"1.0.0"});
  const reply = (text:string) => ({content:[{type:"text" as const,text}]});
  server.registerTool("status",{description:"Check Tencent's public shape API without generating a mesh.",inputSchema:{}},
    async()=>reply(await checkSpace()));
  server.registerTool("generate_mesh",{
    description:"Only on request, send a chat image to Tencent Hunyuan3D-2 on Hugging Face to generate an untextured GLB. Return the exact Markdown download link.",
    inputSchema:{fileId:z.string().describe("Attached image ID for upload to Tencent on Hugging Face")},
  },async({fileId},extra)=>reply(await generate(scope,fileId,extra.signal)));
  const [client,peer] = InMemoryTransport.createLinkedPair();
  await server.connect(peer);
  return createMCPClient({transport:client});
}
