import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/AuthGate";
import { PatientsView } from "@/components/patients/PatientsView";

export const metadata: Metadata = { title: "Patients · QALB" };

export default function PatientsPage() {
  return (
    <AuthGate>
      <PatientsView />
    </AuthGate>
  );
}
