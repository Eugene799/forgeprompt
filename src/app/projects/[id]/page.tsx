import { notFound, redirect } from "next/navigation";
import ProjectWorkspace from "@/components/workspace/ProjectWorkspace";
import { getCurrentUser } from "@/lib/auth";
import { getProject } from "@/lib/db";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  const project = await getProject(user.id, id);
  if (!project) notFound();
  return <ProjectWorkspace initial={project} userName={user.name} userEmail={user.email} />;
}
