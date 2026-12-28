import { requireUser } from "@/lib/auth/session";
import { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";
import { AnalyticsClient } from "@/components/analytics/analytics-client";

export const metadata = { title: "Performance Analytics" };

export default async function AnalyticsPage() {
  const user = await requireUser();
  const data = await getDashboardAndAnalyticsData(user.id);
  return <AnalyticsClient viewer={user} data={data} />;
}
