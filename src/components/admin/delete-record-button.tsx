"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/primitives";

export function DeleteRecordButton({
  endpoint,
  confirmMessage,
  label = "Delete",
  onDeleted,
}: {
  endpoint: string;
  confirmMessage: string;
  label?: string;
  onDeleted?: () => void;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);

  async function handleDelete() {
    if (!window.confirm(confirmMessage)) return;
    setBusy(true);
    try {
      const res = await fetch(endpoint, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        window.alert(data.error || "Unable to remove record.");
        return;
      }
      if (onDeleted) {
        onDeleted();
      } else {
        router.refresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={busy}
      onClick={() => void handleDelete()}
      className="text-error hover:text-error hover:bg-error/10"
    >
      <Trash2 className="h-3.5 w-3.5" />
      {busy ? "Removing…" : label}
    </Button>
  );
}
