import { requireAdmin } from "@/lib/auth/session";
import { PaperGeneratorClient } from "@/components/admin/paper-generator-client";

export const metadata = { title: "AI Paper Generator" };

export default async function AdminPaperGeneratorPage() {
  await requireAdmin();
  return <PaperGeneratorClient />;
}
