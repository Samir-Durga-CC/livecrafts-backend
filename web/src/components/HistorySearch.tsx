import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import { Icon } from "../icons";

export function HistorySearch({ value, onChange, onClose }: { value: string; onChange: (value: string) => void; onClose?: () => void }) {
  return (
    <InputGroup className="history-search">
      <Icon.Search size={15} />
      <Input autoFocus={!!onClose} value={value} onValueChange={onChange} placeholder="Search chats" aria-label="Search chats"
        onKeyDown={(e) => {
          if (e.key === "Escape" && (value || onClose)) {
            e.preventDefault();
            e.stopPropagation();
            if (value) onChange("");
            else onClose?.();
          }
        }} />
      <InputClear aria-label="Clear chat search"><Icon.Close size={14} /></InputClear>
    </InputGroup>
  );
}
