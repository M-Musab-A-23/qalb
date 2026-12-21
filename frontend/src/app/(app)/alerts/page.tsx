import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/AuthGate";
import { AlertsView } from "@/components/alerts/AlertsView";

export const metadata: Metadata = { title: "Alerts · QALB" };

export default function AlertsPage() {
  return (
    <AuthGate>
      <AlertsView />
    </AuthGate>
  );
}
