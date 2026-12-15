import type { ModelMessage } from "ai";

/**
 * Every tool call the model made must have a result before the next model call, or the provider rejects the whole
 * conversation (OpenAI: "No tool output found for function call call_…", which killed the 2026-12-14 health check on
 * Bajrang Namkeen Live). The AI SDK only turns approval answers into results when they are the LAST message, so a call
 * whose approval was answered and then followed by another message (the person changed course while an approval card
 * was open: `JobRunner.continue`) was left without one forever.
 *
 * This closes every such call, in place, right after the assistant message that made it:
 *  - an approval that was declined  -> an `execution-denied` result with its reason (nothing was written);
 *  - anything else left open        -> an error result saying the step did not finish, so the model neither assumes
 *                                      it ran nor silently repeats a write.
 * Calls whose approval answers ARE the last message are left for the SDK to run or deny, as it should.
 */
export function closeOpenToolCalls(input: ModelMessage[]): ModelMessage[] {
  const messages = [...input]; // never change the caller's array
  const last = messages[messages.length - 1];
  const pendingForSdk = new Set<string>(); // approval ids the SDK will handle on this call
  if (last?.role === "tool" && Array.isArray(last.content)) {
    for (const p of last.content as any[]) if (p?.type === "tool-approval-response" && p.approvalId) pendingForSdk.add(p.approvalId);
  }

  const answered = new Set<string>();
  const approvalOf = new Map<string, string>(); // toolCallId -> approvalId
  const responseOf = new Map<string, { approved: boolean; reason?: string }>(); // approvalId -> answer
  for (const m of messages) {
    if (!Array.isArray(m.content)) continue;
    for (const p of m.content as any[]) {
      if (p?.type === "tool-result" && p.toolCallId) answered.add(p.toolCallId);
      else if (p?.type === "tool-approval-request" && p.approvalId && p.toolCallId) approvalOf.set(p.toolCallId, p.approvalId);
      else if (p?.type === "tool-approval-response" && p.approvalId) responseOf.set(p.approvalId, { approved: !!p.approved, reason: p.reason });
    }
  }

  let changed = false;
  const out: ModelMessage[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    out.push(m);
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    const open = (m.content as any[]).filter((p) => p?.type === "tool-call" && p.toolCallId && !p.providerExecuted && !answered.has(p.toolCallId)
      && !pendingForSdk.has(approvalOf.get(p.toolCallId) ?? ""));
    if (!open.length) continue;
    // Still being decided: the newest assistant turn asked for approval and nothing has answered it yet.
    const unansweredApproval = (p: any) => { const a = approvalOf.get(p.toolCallId); return !!a && !responseOf.has(a); };
    if (i === messages.length - 1 && open.every(unansweredApproval)) continue;

    const results = open.map((p) => {
      const answer = responseOf.get(approvalOf.get(p.toolCallId) ?? "");
      answered.add(p.toolCallId);
      return {
        type: "tool-result", toolCallId: p.toolCallId, toolName: p.toolName,
        output: answer && !answer.approved
          ? { type: "execution-denied", reason: answer.reason || "The person declined this change." }
          : { type: "error-text", value: "This step did not finish, so it has no result. Do not assume it ran; check before doing it again." },
      };
    });
    // Put the results in the tool message that follows this assistant turn, or in a new one right after it.
    const next = messages[i + 1];
    if (next?.role === "tool" && Array.isArray(next.content)) {
      messages[i + 1] = { ...next, content: [...results, ...(next.content as any[])] } as ModelMessage;
    } else {
      out.push({ role: "tool", content: results } as ModelMessage);
    }
    changed = true;
  }
  return changed ? out : input;
}
