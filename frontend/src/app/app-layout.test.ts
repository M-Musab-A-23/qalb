import { createElement, type ReactElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AuthProvider } from "@/components/auth/AuthProvider";
import AppLayout from "./(app)/layout";
import AlertsPage from "./(app)/alerts/page";
import AnalyzePage from "./(app)/analyze/page";
import DashboardPage from "./(app)/dashboard/page";
import DevicesPage from "./(app)/devices/page";
import HistoryPage from "./(app)/history/page";
import PatientsPage from "./(app)/patients/page";
import SettingsPage from "./(app)/settings/page";

vi.mock("next/navigation", () => ({
  usePathname: () => "/dashboard",
  useRouter: () => ({ replace: () => {}, push: () => {}, prefetch: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));

/** Server render inside AuthProvider; the session is not known yet on the server. */
function serverRender(element: ReactElement): string {
  return renderToString(createElement(AuthProvider, null, element));
}

describe("(app) route group", () => {
  // Next.js validates instant navigation by rendering each page segment on
  // the server. A layout that withholds {children} until the browser knows the
  // user drops the page from that render and triggers a dev warning.
  it("layout renders its children on the server before the session is known", () => {
    const marker = createElement("span", { id: "page-segment-marker" });
    const html = serverRender(AppLayout({ children: marker }));
    expect(html).toContain("page-segment-marker");
  });

  const pages = {
    "/alerts": AlertsPage,
    "/analyze": AnalyzePage,
    "/dashboard": DashboardPage,
    "/devices": DevicesPage,
    "/history": HistoryPage,
    "/patients": PatientsPage,
    "/settings": SettingsPage,
  };

  it.each(Object.entries(pages))(
    "%s keeps its content behind the auth gate until the user is known",
    (_route, Page) => {
      const html = serverRender(createElement(Page));
      expect(html).toContain("Loading your account");
      expect(html).toContain('role="status"');
    },
  );
});
