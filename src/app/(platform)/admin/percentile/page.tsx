import { requireAdmin } from "@/lib/auth/session";
import { PercentileConfigClient } from "@/components/admin/percentile-config-client";

export const metadata = { title: "Percentile & AIR Engine" };

export default async function AdminPercentilePage() {
  await requireAdmin();
  return <PercentileConfigClient />;
}
