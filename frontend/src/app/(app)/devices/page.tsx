import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/AuthGate";
import { DevicesView } from "@/components/devices/DevicesView";

export const metadata: Metadata = { title: "Devices · QALB" };

export default function DevicesPage() {
  return (
    <AuthGate>
      <DevicesView />
    </AuthGate>
  );
}
