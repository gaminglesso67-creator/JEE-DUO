import { requireUser } from "@/lib/auth/session";
import { getDashboardAndAnalyticsData } from "@/lib/services/analytics-service";
import { DashboardClient } from "@/components/analytics/dashboard-client";

export const metadata = { title: "Dashboard" };

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string }>;
}) {
  const user = await requireUser();
  const params = await searchParams;
  const data = await getDashboardAndAnalyticsData(user.id);

  return (
    <DashboardClient
      viewer={user}
      data={data}
      adminAccessDenied={params.denied === "admin"}
    />
  );
}
