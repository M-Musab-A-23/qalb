import type { Metadata } from "next";
import { AuthGate } from "@/components/auth/AuthGate";
import { AnalyzeView } from "@/components/analyze/AnalyzeView";

export const metadata: Metadata = { title: "Analyze ECG · QALB" };

export default function AnalyzePage() {
  return (
    <AuthGate>
      <AnalyzeView />
    </AuthGate>
  );
}
