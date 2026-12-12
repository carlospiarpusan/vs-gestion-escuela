import { redirect } from "next/navigation";
import { AuthProvider } from "@/contexts/AuthContext";
import DashboardClientLayout from "@/app/dashboard/DashboardClientLayout";
import DashboardToaster from "@/app/dashboard/DashboardToaster";
import { getDashboardInitialAuthState } from "@/lib/dashboard-auth-server";
import { DASHBOARD_ACCESS_LOGIN } from "@/lib/auth-navigation";
import "./dashboard.css";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const initialState = await getDashboardInitialAuthState();

  if (!initialState) {
    redirect(DASHBOARD_ACCESS_LOGIN);
  }

  return (
    <AuthProvider initialState={initialState}>
      <DashboardClientLayout vsBillingEnabled={process.env.VS_BILLING_API_ENABLED === "true"}>
        {children}
        <DashboardToaster />
      </DashboardClientLayout>
    </AuthProvider>
  );
}
