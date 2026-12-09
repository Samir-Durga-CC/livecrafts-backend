import { ToolLoopAgent, isStepCount, type LanguageModel } from "ai";
import { config } from "./config.js";
import type { FileStore } from "./files.js";
import { resolveModel } from "./models.js";
import { newId } from "./store.js";
import { hydrateMessages } from "./vision.js";

export type SubagentKind = "research" | "audit" | "content" | "mockup" | "speed";

export interface SubagentTaskSpec {
  role: string;
  prompt: string;
  kind?: SubagentKind;
}

export interface SubagentContext {
  siteName: string;
  siteUrl: string;
  modelId?: string;
  model?: LanguageModel;
  files: FileStore;
  workerTools: Record<string, any>;
  onProgress?: (event: string, data: Record<string, unknown>) => void;
  abortSignal?: AbortSignal;
}

export interface SubagentResult {
  ok: boolean;
  subagentId: string;
  role: string;
  kind: SubagentKind;
  summary: string;
  ms: number;
  toolsUsed: string[];
  screenshotIds: string[];
  fileIds: string[];
  mediaIds: number[];
  error?: string;
}

const ROLE_INSTRUCTIONS: Record<SubagentKind, string> = {
  research: "Research external URLs, Figma designs, uploaded documents, or existing site pages and return crisp structured facts, copy, layout structure, and colours/fonts.",
  audit: "Inspect the WordPress site, DOM/CSS, links, accessibility, and responsive layout using read-only/browser inspection tools and report concrete findings.",
  content: "Draft accurate, publication-ready WordPress copy, structured sections, SEO titles/excerpts, and taxonomy recommendations grounded in real site facts.",
  mockup: "Prepare clean screenshots, studio device mockups (create_mockup), and WordPress Media Library assets, returning every mediaId and screenshotId created.",
  speed: "Run PageSpeed/Lighthouse diagnostics, pinpoint top bottlenecks with exact selectors/assets, and return prioritized fix recommendations.",
};

export async function runSubagentTask(spec: SubagentTaskSpec, ctx: SubagentContext): Promise<SubagentResult> {
  const subagentId = newId("sub");
  const kind: SubagentKind = spec.kind ?? "research";
  const t0 = Date.now();
  const toolsUsed = new Set<string>();
  const screenshotIds: string[] = [];
  const fileIds: string[] = [];
  const mediaIds: number[] = [];

  ctx.onProgress?.("subagent_start", {
    subagentId,
    role: spec.role,
    kind,
    prompt: spec.prompt.slice(0, 240),
  });

  try {
    const modelId = ctx.modelId || config.model;
    const model = ctx.model ?? resolveModel(modelId);
    const instructions = [
      `You are a focused Livecrafts subagent worker ("${spec.role}", specialty: ${kind}) assisting the coordinator on "${ctx.siteName}" (${ctx.siteUrl}).`,
      ROLE_INSTRUCTIONS[kind],
      "Work autonomously with your available tools. Do not ask user questions or call load_skill unnecessarily. Return a clear, dense factual report with exact IDs/URLs.",
    ].join("\n\n");

    const agent = new ToolLoopAgent({
      model,
      instructions,
      tools: ctx.workerTools,
      prepareStep: ({ messages }: any) => ({ messages: hydrateMessages(messages, ctx.files) }),
      stopWhen: [isStepCount(16), () => !!ctx.abortSignal?.aborted],
      maxRetries: 1,
    } as any);

    const r: any = await agent.generate({
      prompt: spec.prompt,
      abortSignal: ctx.abortSignal ? AbortSignal.any([AbortSignal.timeout(180_000), ctx.abortSignal]) : AbortSignal.timeout(180_000),
      onStepFinish: (step: any) => {
        for (const tc of step?.toolCalls ?? []) if (tc?.toolName) toolsUsed.add(String(tc.toolName));
        for (const tr of step?.toolResults ?? []) {
          const out = tr?.output ?? tr?.result;
          if (!out || typeof out !== "object") continue;
          if (typeof out.screenshotId === "string") screenshotIds.push(out.screenshotId);
          if (typeof out.fileId === "string") fileIds.push(out.fileId);
          if (typeof out.id === "number" && typeof out.url === "string") mediaIds.push(out.id);
        }
      },
    });

    const summary = String(r?.text ?? "").trim() || "Subagent completed without text summary.";
    const ms = Date.now() - t0;
    const res: SubagentResult = {
      ok: true,
      subagentId,
      role: spec.role,
      kind,
      summary: summary.slice(0, 8000),
      ms,
      toolsUsed: [...toolsUsed],
      screenshotIds: [...new Set(screenshotIds)],
      fileIds: [...new Set(fileIds)],
      mediaIds: [...new Set(mediaIds)],
    };
    ctx.onProgress?.("subagent_end", { ...res, status: "completed", summary: summary.slice(0, 320) });
    return res;
  } catch (e) {
    const ms = Date.now() - t0;
    const error = String((e as Error).message ?? e);
    const res: SubagentResult = {
      ok: false,
      subagentId,
      role: spec.role,
      kind,
      summary: `Subagent failed: ${error}`,
      ms,
      toolsUsed: [...toolsUsed],
      screenshotIds: [...new Set(screenshotIds)],
      fileIds: [...new Set(fileIds)],
      mediaIds: [...new Set(mediaIds)],
      error,
    };
    ctx.onProgress?.("subagent_end", { ...res, status: "failed", summary: error.slice(0, 240) });
    return res;
  }
}

export async function runSubagentsBatch(specs: SubagentTaskSpec[], ctx: SubagentContext, concurrency = 4) {
  const t0 = Date.now();
  const list = specs.slice(0, 8);
  const results: SubagentResult[] = new Array(list.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < list.length) {
      const idx = cursor++;
      results[idx] = await runSubagentTask(list[idx], ctx);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, () => worker()));
  return {
    ok: results.every((r) => r.ok),
    total: results.length,
    succeeded: results.filter((r) => r.ok).length,
    ms: Date.now() - t0,
    results,
  };
}
