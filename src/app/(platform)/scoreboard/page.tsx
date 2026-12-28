import { requireUser } from "@/lib/auth/session";
import { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";
import { ScoreboardClient } from "@/components/analytics/scoreboard-client";

export const metadata = { title: "Global Scoreboard" };

export default async function ScoreboardPage() {
  const user = await requireUser();
  const data = await getDashboardAndAnalyticsData(user.id);
  return <ScoreboardClient data={data} />;
}
