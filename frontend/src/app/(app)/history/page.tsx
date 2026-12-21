import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/AuthGate";
import { HistoryView } from "@/components/history/HistoryView";

export const metadata: Metadata = { title: "History · QALB" };

export default function HistoryPage() {
  return (
    <AuthGate>
      <HistoryView />
    </AuthGate>
  );
}
