import { Children, cloneElement, isValidElement, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@ui-sdk/react/tooltip";
import { Icon } from "../../icons";
import { cx } from "./cx";

type Side = "top" | "right" | "bottom" | "left";

/**
 * A plain-text hint on hover and keyboard focus (ui-sdk Tooltip). The single child becomes the trigger and keeps its
 * own element (button, link). `blocked`: the action is unavailable and the hint says why ("Nothing to undo"). A
 * natively disabled button never shows its hint, so the child stays focusable as aria-disabled and presses are ignored.
 */
export function Tip({ content, children, side = "top", delay = 350, disabled, blocked = false }: {
  content: ReactNode; children: ReactElement; side?: Side; delay?: number; disabled?: boolean; blocked?: boolean;
}) {
  const child = Children.only(children);
  if (!isValidElement<{ children?: ReactNode }>(child)) return children;
  const inner = child.props.children;
  const trigger = blocked
    ? cloneElement(child, { children: undefined, disabled: undefined, "aria-disabled": true, onClick: (e: MouseEvent) => e.preventDefault() } as Record<string, unknown>)
    : cloneElement(child, { children: undefined });
  return (
    <Tooltip delay={delay} disabled={disabled}>
      <TooltipTrigger render={trigger}>{inner}</TooltipTrigger>
      <TooltipContent side={side} sideOffset={6} collisionPadding={8}>{content}</TooltipContent>
    </Tooltip>
  );
}

/**
 * An (i) button with a short explanation: it peeks on hover and opens on press, so touch and keyboard get the same
 * text. For definitions, formulas and breakdowns - not for actions.
 */
export function InfoPopover({ label, title, children, side = "bottom", width = 280, className }: {
  label: string; title?: ReactNode; children: ReactNode; side?: Side; width?: number; className?: string;
}) {
  return (
    <Popover openOnHover delay={120} closeDelay={140}>
      <PopoverTrigger aria-label={label} className={cx("info-btn", className)} onClick={(e) => e.stopPropagation()}>
        <Icon.Info size={13} />
      </PopoverTrigger>
      <PopoverContent side={side} sideOffset={6} collisionPadding={8} style={{ width }} className="info-pop">
        {title && <PopoverTitle>{title}</PopoverTitle>}
        <div className="info-text">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
