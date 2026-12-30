import { NextResponse } from "next/server";
import { withSession } from "@/lib/chat/route";
import { GithubRepositoriesError, listUserRepositories } from "@/lib/github";

/**
 * GET /api/coder/projects/repositories: the repositories the account's
 * GitHub credential can see, for the setup flow's picker.
 *
 * An account with no credential answers with an empty list, so the dialog
 * falls back to a pasted URL without a GitHub story to tell. A credential
 * GitHub refuses is a server answer, not an empty list: the dialog shows it
 * and keeps the URL field.
 */
export const GET = withSession(async ({ userId }) => {
  try {
    return NextResponse.json({ repositories: await listUserRepositories(userId) });
  } catch (err) {
    if (err instanceof GithubRepositoriesError) {
      return NextResponse.json({ error: err.message }, { status: 502 });
    }
    console.error(`Failed to list the repositories of ${userId}:`, err);
    return NextResponse.json({ error: "Failed to list repositories" }, { status: 502 });
  }
});
