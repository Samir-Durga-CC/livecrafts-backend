import { useId } from "react";

/**
 * DORA's logo mark, drawn from the DORA site's CSS logo (same shape as `public/icons/dora.svg`). The one icon for DORA
 * itself: the sidebar brand, the sign-in page, the DORA drawer and bar, a site's side panel, run logs.
 * `mono` draws it in the current text colour with the centre cut out, for small spots beside line icons.
 */
const OUTER = "M10 0H13A18 18 0 0 1 31 18V21A10 10 0 0 1 21 31H18A18 18 0 0 1 0 13V10A10 10 0 0 1 10 0Z";
const INNER = "M13 9H14A8 8 0 0 1 22 17V18A4 4 0 0 1 18 22H17A8 8 0 0 1 9 14V13A4 4 0 0 1 13 9Z";

export function Mark({ size = 16, mono = false, className }: { size?: number; mono?: boolean; className?: string }) {
  const id = "dora-g" + useId().replace(/:/g, "");
  return (
    <svg viewBox="-3 -3 37 37" width={size} height={size} aria-hidden="true" className={className}>
      {mono ? (
        <g transform="rotate(-8 15.5 15.5)"><path d={OUTER + INNER} fill="currentColor" fillRule="evenodd" /></g>
      ) : (
        <>
          <defs><linearGradient id={id} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#216cff" /><stop offset=".55" stopColor="#6747ff" /><stop offset="1" stopColor="#b34cff" /></linearGradient></defs>
          <g transform="rotate(-8 15.5 15.5)"><path d={OUTER} fill={`url(#${id})`} /><path d={INNER} fill="#fff" /></g>
        </>
      )}
    </svg>
  );
}

export function Wordmark() {
  return <span className="dora-word">DOR<span>A</span></span>;
}
