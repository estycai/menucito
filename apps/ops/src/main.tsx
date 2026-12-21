import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OpsShell } from "@/components/OpsShell";
import { AccountDetailPage } from "@/pages/AccountDetailPage";
import { AccountsPage } from "@/pages/AccountsPage";
import { AuditPage } from "@/pages/AuditPage";
import { SupportSessionsPage } from "@/pages/SupportSessionsPage";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: false, refetchOnWindowFocus: false },
  },
});

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<OpsShell />}>
            <Route path="/" element={<AccountsPage />} />
            <Route path="/cuentas/:id" element={<AccountDetailPage />} />
            <Route path="/sesiones" element={<SupportSessionsPage />} />
            <Route path="/auditoria" element={<AuditPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
