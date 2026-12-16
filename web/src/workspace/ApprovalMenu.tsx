import { Menu, MenuCheckboxItem, MenuContent, MenuGroup, MenuGroupLabel, MenuItemIndicator, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "@ui-sdk/react/menu";
import { useState } from "react";
import { Icon, Lu } from "../icons";
import { cx } from "../components/ui";
import type { ApprovalMode } from "../types";

export const APPROVALS: { id: ApprovalMode; label: string; short: string; hint: string }[] = [
  { id: "auto", label: "Auto-approve", short: "Auto-approve", hint: "Works without stopping. Every change is a checked draft you can revert." },
  { id: "request", label: "Ask once per request", short: "Ask once", hint: "Shows the plan; one click runs all of it." },
  { id: "every", label: "Ask for every change", short: "Ask each change", hint: "You approve each change on its own." },
];

/** The composer's approval switch: Auto-approve, once per request, or every change; and the layout picker. */
export function ApprovalMenu({ mode, onChange }: { mode: ApprovalMode; onChange: (m: ApprovalMode) => void }) {
  const cur = APPROVALS.find((a) => a.id === mode) ?? APPROVALS[1];
  const [layouts, setLayouts] = useState(() => localStorage.getItem("lc_layout_picker") !== "off");
  const [open, setOpen] = useState(false);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger className={cx("cm-pill", mode === "auto" && "auto")} aria-label={`Approvals: ${cur.label}`}>
        {mode === "auto" ? <Lu.ShieldCheck size={16} /> : <Icon.Shield size={13} />}<span>{cur.short}</span><Icon.ChevronDown size={12} />
      </MenuTrigger>
      <MenuContent side="top" align="end" sideOffset={6} className="approval-menu">
        <MenuGroup>
          <MenuGroupLabel>Approvals</MenuGroupLabel>
          <MenuRadioGroup value={mode} onValueChange={(v) => { setOpen(false); onChange(v as ApprovalMode); }}>
            {APPROVALS.map((a) => (
              <MenuRadioItem key={a.id} value={a.id} className="approval-item">
                <span className="grow"><b>{a.label}</b><small>{a.hint}</small></span><MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        <MenuSeparator />
        <MenuCheckboxItem value="layout-picker" checked={layouts} onCheckedChange={(on: boolean) => { setLayouts(on); localStorage.setItem("lc_layout_picker", on ? "on" : "off"); }} className="approval-item">
          <span className="grow"><b>Let me pick the layout</b><small>Shows a section’s layouts before placing it</small></span><MenuItemIndicator><Icon.Check size={14} /></MenuItemIndicator>
        </MenuCheckboxItem>
      </MenuContent>
    </Menu>
  );
}
