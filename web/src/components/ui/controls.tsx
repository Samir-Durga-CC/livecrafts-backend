import type { ComponentProps, ReactNode } from "react";
import { Checkbox as CheckboxRoot, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { SegmentedControl, SegmentedControlIndicator, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { Switch as SwitchRoot, SwitchThumb } from "@ui-sdk/react/switch";
import { cx } from "./cx";

export interface SegmentedItem<T extends string> { value: T; label: ReactNode; disabled?: boolean; title?: string }

/**
 * One of two to six options, with a sliding indicator (ui-sdk SegmentedControl). `readOnly` shows the value without
 * letting it change - use it, not disabled items, when the value can still move by itself: ui-sdk never checks a
 * disabled item, so a value that lands on one would not show.
 */
export function Segmented<T extends string>({ value, onValueChange, items, size, fill, readOnly, className, "aria-label": label }: {
  value: T; onValueChange: (value: T) => void; items: SegmentedItem<T>[]; size?: "sm"; fill?: boolean; readOnly?: boolean; className?: string; "aria-label": string;
}) {
  return (
    <SegmentedControl aria-label={label} value={value} readOnly={readOnly} onValueChange={(v) => { if (v != null) onValueChange(v as T); }}
      className={cx(size === "sm" && "seg-sm", fill && "seg-fill", className)}>
      <SegmentedControlIndicator />
      {items.map((it) => <SegmentedControlItem key={it.value} value={it.value} disabled={it.disabled} title={it.title}>{it.label}</SegmentedControlItem>)}
    </SegmentedControl>
  );
}

type SwitchProps = ComponentProps<typeof SwitchRoot>;
/** An on/off setting that applies at once (ui-sdk Switch). Name it with aria-label or a wrapping <label>. */
export function Switch({ onCheckedChange, ...props }: Omit<SwitchProps, "onCheckedChange" | "children"> & { onCheckedChange?: (checked: boolean) => void }) {
  return <SwitchRoot {...props} onCheckedChange={(c) => onCheckedChange?.(c)}><SwitchThumb /></SwitchRoot>;
}

type CheckboxProps = ComponentProps<typeof CheckboxRoot>;
/** An independent yes/no choice (ui-sdk Checkbox), never a native checkbox. Name it with aria-label or a <label>. */
export function Checkbox({ onCheckedChange, ...props }: Omit<CheckboxProps, "onCheckedChange" | "children"> & { onCheckedChange?: (checked: boolean) => void }) {
  return (
    <CheckboxRoot {...props} onCheckedChange={(c) => onCheckedChange?.(c === true)}>
      {/* `checked="indeterminate"` (some of a set) shows a dash */}
      <CheckboxIndicator>
        {(state) => state.indeterminate
          ? <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 5h6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
          : <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="m1.8 5.2 2.2 2.2 4.2-4.6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>}
      </CheckboxIndicator>
    </CheckboxRoot>
  );
}
