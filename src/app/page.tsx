import { redirect } from "next/navigation";
import { readPageRequest } from "@/lib/auth";
import { loginPath, queryOf } from "@/lib/auth/redirect";

export default async function Home() {
  const { session, path } = await readPageRequest();

  // A browser opening the bare URL with a prompt has to reach the chat with it.
  const chat = `/dashboard/chat${queryOf(path)}`;

  if (session) {
    redirect(chat);
  }
  redirect(loginPath(chat));
}
