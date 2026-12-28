import { NextResponse } from "next/server";
import { readJsonBody } from "@/lib/api-body";
import { withChatSessionAccess } from "@/lib/chat/route";
import { executeCommand } from "@/lib/commands/execute";
import { getCommandMeta } from "@/lib/commands/catalog";
import { takesFiles } from "@/lib/commands/arguments";
import { chatCommandSchema } from "@/lib/chat/schema";
import { adoptChatAttachments } from "@/lib/chat/attachments";
import { chatStagingRoot } from "@/lib/files/targets";
import type { CommandFile } from "@/lib/commands/types";

/**
 * POST /api/chat/sessions/:sessionId/command. run a slash command.
 *
 * The web chat's only command entrypoint: the composer intercepts a leading
 * `/name`, posts it here, and renders whatever comes back. a prompt (the
 * command needs a choice) or an outcome. Telegram reaches the same
 * `executeCommand` through its own adapter, so a command is implemented once.
 *
 * Body: `{ name: string, args?: string, value?: string, attachments?: [...] }`.
 * Attachments are chunked uploads the composer staged, the same ones a message
 * carries: a command that works from files (`/edit`) reaches them through
 * `ctx.files`.
 */
export const POST = withChatSessionAccess(
  async ({ request, sessionId, userId, session, isOwner, canManage }) => {
    const body = await readJsonBody(request, chatCommandSchema);
    if (!body.ok) return body.response;

    const meta = getCommandMeta(body.data.name);
    if (!meta) {
      return NextResponse.json({ error: `Unknown command: /${body.data.name}` }, { status: 400 });
    }
    if (meta.name === "stfu" && !isOwner) {
      return NextResponse.json(
        { error: "Only the chat owner can change tool approvals" },
        { status: 403 },
      );
    }
    if ((body.data.attachments?.length ?? 0) > 0 && !takesFiles(meta)) {
      return NextResponse.json({ error: `/${meta.name} does not take files` }, { status: 400 });
    }

    const refs = body.data.attachments ?? [];
    const stagingRoot =
      refs.length > 0 ? await chatStagingRoot(userId, session.projectId) : undefined;
    const adopted = await adoptChatAttachments(userId, refs, stagingRoot ? { stagingRoot } : {});
    if (!adopted.ok) return NextResponse.json({ error: adopted.error }, { status: 400 });
    const files: CommandFile[] = adopted.attachments.map((att) => ({
      path: att.agentPath,
      fileName: att.fileName,
      mimeType: att.mimeType,
      size: att.size,
    }));

    const result = await executeCommand(
      body.data.name,
      {
        surface: "web",
        userId,
        sessionId,
        args: body.data.args ?? "",
        files,
        isChatOwner: isOwner,
        canManageChat: canManage,
      },
      body.data.value,
    );

    if (result.kind === "error") {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }

    return NextResponse.json(result);
  },
);
