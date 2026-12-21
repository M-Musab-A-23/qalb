import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/AppShell";

// The layout always renders {children} so every page segment is rendered on
// the server (needed for instant-navigation validation). Each page wraps its
// own view in <AuthGate>, which keeps signed-out users and other roles out.
export default function AppLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
