/**
 * Where a chat's page is.
 *
 * A project's chat opens inside the project; every other chat opens in the chat
 * view. Three surfaces link to a chat (the sidebar, a subchat's card, a fork),
 * so the rule lives here once.
 */
export function chatHref(projectId: string | null, sessionId: string): string {
  return projectId ? `/dashboard/coder/${projectId}/${sessionId}` : `/dashboard/chat/${sessionId}`;
}
