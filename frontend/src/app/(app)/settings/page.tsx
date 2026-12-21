import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/AuthGate";
import { SettingsView } from "@/components/settings/SettingsView";

export const metadata: Metadata = { title: "Settings · QALB" };

export default function SettingsPage() {
  return (
    <AuthGate>
      <SettingsView />
    </AuthGate>
  );
}
