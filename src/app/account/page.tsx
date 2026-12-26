import { redirect } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import AccountSettings from "@/components/AccountSettings";
import BillingPanel from "@/components/BillingPanel";
import { getCurrentUser } from "@/lib/auth";

export default async function AccountPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Sidebar userName={user.name} userEmail={user.email} />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl px-4 py-6 sm:px-6 sm:py-8">
          <h1 className="mb-6 text-2xl font-bold text-white">Account</h1>
          <div className="mb-6">
            <BillingPanel />
          </div>
          <AccountSettings initialName={user.name} initialEmail={user.email} />
        </div>
      </main>
    </div>
  );
}