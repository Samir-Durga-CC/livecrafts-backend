import { navigate } from "./router";
import type { RunLogLine } from "./types";

export function formatRunLog(line: RunLogLine) {
  const result = line.running ? "running" : line.ok === false ? "failed" : line.ok ? "ok" : "";
  return [line.ts, line.kind, line.tool, result, line.detail, line.text, line.ms == null ? "" : line.ms+"ms"].filter(Boolean).join("  ");
}

// Keep log text out of the URL, browser storage and history. The chat takes
// ownership after mount, including under React strict-mode double rendering.
type Attachment = { site: string; job: string; title: string; text: string };
let transfer: Attachment | undefined;

export function openLogChat(attachment: Attachment) {
  transfer = attachment;
  const { site, job } = attachment;
  navigate("/chat?" + new URLSearchParams({site, job, layout:"chat", tab:"health"}));
}
export function pendingLogs(site: string, job: string) {
  return transfer?.site === site && transfer.job === job ? transfer : undefined;
}
export function clearTransfer() { transfer = undefined; }
