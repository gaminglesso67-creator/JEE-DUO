"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Plus, Users } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  SelectField,
} from "@/components/ui/primitives";
import { EmptyState, ErrorState, PageSkeleton } from "@/components/ui/feedback-states";
import { formatDurationHuman, formatISTDateTime } from "@/lib/utils";

export default function SharedRoomsPage() {
  const router = useRouter();
  const [rooms, setRooms] = React.useState<Array<Record<string, unknown>>>([]);
  const [tests, setTests] = React.useState<
    Array<{ id: string; title: string; total_questions: number }>
  >([]);
  const [selectedTestId, setSelectedTestId] = React.useState("");
  const [joinCode, setJoinCode] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [roomsRes, testsRes] = await Promise.all([
        fetch("/api/rooms"),
        fetch("/api/tests"),
      ]);
      const roomsData = await roomsRes.json();
      const testsData = await testsRes.json();
      if (!roomsRes.ok) {
        setError(roomsData.error || "Unable to load shared rooms.");
        return;
      }
      setRooms(roomsData.rooms ?? []);
      const pubTests = testsData.tests ?? [];
      setTests(pubTests);
      if (pubTests.length > 0 && !selectedTestId) {
        setSelectedTestId(pubTests[0].id);
      }
    } catch {
      setError("Network error loading shared rooms.");
    } finally {
      setLoading(false);
    }
  }, [selectedTestId]);

  React.useEffect(() => {
    // Defer initial fetch to a task so state updates happen in an async callback
    const handle = setTimeout(() => void load(), 0);
    return () => clearTimeout(handle);
  }, [load]);

  // Real-time background refresh (4s interval while tab is visible) so new partner rooms appear automatically
  React.useEffect(() => {
    const timer = setInterval(async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const res = await fetch("/api/rooms", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (Array.isArray(data.rooms)) setRooms(data.rooms);
      } catch {
        // Ignore transient poll errors
      }
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  async function handleCreateRoom(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTestId) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "create", test_id: selectedTestId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Failed to create shared room.");
        return;
      }
      router.push(`/rooms/${data.roomId}`);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleJoinByCode(e: React.FormEvent) {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "join",
          room_code_or_id: joinCode.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "Could not join room.");
        return;
      }
      router.push(`/rooms/${data.roomId}`);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) return <PageSkeleton cards={4} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="type-page-title">Shared Examination Rooms</h1>
        <p className="text-sm text-secondary mt-1">
          Attempt the same JEE Main paper simultaneously from separate devices with a synchronized server timer and sealed dual-completion result release.
        </p>
      </div>

      {error ? <ErrorState message={error} onRetry={load} /> : null}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card>
          <CardHeader>
            <CardTitle>Create Shared Room</CardTitle>
            <CardDescription>
              Select any published examination and invite your partner automatically.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleCreateRoom} className="space-y-3">
              <SelectField
                aria-label="Select examination for shared room"
                data-testid="room-test-select"
                value={selectedTestId}
                onChange={(e) => setSelectedTestId(e.target.value)}
              >
                {tests.length === 0 ? (
                  <option value="">No published examinations available</option>
                ) : (
                  tests.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title} ({t.total_questions} Qs)
                    </option>
                  ))
                )}
              </SelectField>
              <Button
                type="submit"
                data-testid="create-shared-room-btn"
                disabled={submitting || !selectedTestId}
              >
                <Plus className="h-4 w-4" />
                Create Room &amp; Notify Partner
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Join by Room Code</CardTitle>
            <CardDescription>
              Enter a room code (e.g., DUO-A1B2C3) or open an active lobby below.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleJoinByCode} className="flex gap-2">
              <Input
                data-testid="join-room-code-input"
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value)}
                placeholder="DUO-XXXXXX"
              />
              <Button
                type="submit"
                variant="secondary"
                data-testid="join-room-code-btn"
                disabled={submitting || !joinCode.trim()}
              >
                Join Lobby
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Active &amp; Recent Shared Rooms</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {rooms.length === 0 ? (
            <EmptyState
              icon={<Users className="h-5 w-5" />}
              title="No shared rooms created yet"
              description="Create a shared room above so Kunal and Vaishnavi can take a mock simultaneously."
            />
          ) : (
            rooms.map((r) => {
              const id = String(r.id);
              const status = String(r.status);
              return (
                <div
                  key={id}
                  className="p-4 rounded-xl border border-border bg-elevated/35 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-elevated border border-border">
                        {String(r.room_code)}
                      </span>
                      <span className="font-semibold text-sm">
                        {String(r.test_title)}
                      </span>
                      <Badge
                        variant={
                          status === "completed"
                            ? "success"
                            : status === "in_progress" ||
                              status === "awaiting_partner_submission"
                            ? "accent"
                            : status === "cancelled"
                            ? "outline"
                            : "warning"
                        }
                      >
                        {status.replace(/_/g, " ")}
                      </Badge>
                    </div>
                    <div className="text-xs text-secondary tabular-nums">
                      {Number(r.total_questions)} Qs •{" "}
                      {Number(r.maximum_marks)} Marks •{" "}
                      {formatDurationHuman(Number(r.duration_seconds))} •
                      Participants: {Number(r.participant_count)}/2 • Created{" "}
                      {formatISTDateTime(String(r.created_at))}
                    </div>
                  </div>

                  <Button asChild variant="secondary" size="sm">
                    <Link href={`/rooms/${id}`}>
                      {status === "waiting" || status === "ready"
                        ? "Enter Waiting Lobby"
                        : status === "completed"
                        ? "View Room Results"
                        : "Open Room Status"}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </Button>
                </div>
              );
            })
          )}
        </CardContent>
      </Card>
    </div>
  );
}
