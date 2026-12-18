export function AgentPointer({ text }: { text: string }) {
  return <>
    <svg width="28" height="32" viewBox="0 0 28 32" aria-hidden="true">
      <path d="M3 3 23 16.5 14.6 18 11 26Z" fill="#0f172a" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
    </svg>
    <span className="bp-action-label">{text}</span>
  </>;
}

export interface AgentFrame {
  id: string;
  url: string;
  viewport?: { w: number; h: number };
  click?: { x: number; y: number };
  action?: string;
  label?: string;
}

export function FramePointer({ frame }: { frame: AgentFrame }) {
  const { click, viewport, action } = frame;
  if (!click || !viewport || !(viewport.w > 0 && viewport.h > 0)) return null;
  const x = click.x / viewport.w, y = click.y / viewport.h;
  if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return null;
  const verb = action === "click" ? "Clicking" : "Pointing at";
  return <span className="bp-frame-pointer" aria-hidden="true" style={{
    left: `calc(50% + ${x - 0.5} * min(100cqw, ${100 * viewport.w / viewport.h}cqh))`,
    top: `calc(${y} * min(100cqh, ${100 * viewport.h / viewport.w}cqw))`,
  }}>
    {action === "click" && <span className="bp-ripple" />}
    <span className="bp-cursor on" data-flip={x > .5 || undefined} data-above={y > .75 || undefined}><AgentPointer text={verb + " " + (frame.label || "element")} /></span>
  </span>;
}
