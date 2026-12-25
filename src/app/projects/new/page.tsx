import { redirect } from "next/navigation";
import Sidebar from "@/components/Sidebar";
import NewProjectWizard from "@/components/NewProjectWizard";
import { getCurrentUser } from "@/lib/auth";

export default async function NewProjectPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <Sidebar userName={user.name} userEmail={user.email} />
      <main className="min-w-0 flex-1 overflow-y-auto">
        <NewProjectWizard />
      </main>
    </div>
  );
}
