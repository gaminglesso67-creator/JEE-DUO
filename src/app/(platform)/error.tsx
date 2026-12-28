"use client";

import { ErrorState } from "@/components/ui/feedback-states";

export default function PlatformError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorState
      title="Something interrupted this view"
      message={error.message || "An unexpected error occurred while loading data."}
      onRetry={reset}
    />
  );
}
