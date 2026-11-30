import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";
import { readJsonBody } from "@/lib/api-body";
import { requireSession } from "@/lib/auth";
import {
  installGlobalSkill,
  listGlobalSkills,
  parseSkillMarkdown,
  removeGlobalSkill,
} from "@/lib/skills/global";
import { isBuiltinSkillName, listBuiltinSkills } from "@/lib/skills/builtin";
import { evictUserSessions } from "@/lib/pi/agent-pool";

/** Either the skill's own text, or an address to read it from. */
const installSkillSchema = z
  .object({
    markdown: z.string().min(1).optional(),
    url: z.string().url().optional(),
  })
  .refine((body) => Boolean(body.markdown ?? body.url), {
    message: "Paste the skill's SKILL.md, or give an address to read it from",
  });

/**
 * GET /api/skills. the skills this account installed, and the ones Saale ships.
 */
export async function GET() {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;

  const [skills, builtinSkills] = await Promise.all([
    listGlobalSkills(authResult.user.id),
    listBuiltinSkills(),
  ]);
  return NextResponse.json({ skills, builtinSkills });
}

/**
 * POST /api/skills. install a skill, or replace one of the same name.
 */
export async function POST(request: NextRequest) {
  const authResult = await requireSession();
  if (!authResult.ok) return authResult.response;
  const userId = authResult.user.id;

  const body = await readJsonBody(request, installSkillSchema);
  if (!body.ok) return body.response;

  // A pasted skill names itself before it lands. An address only names one once
  // its text has arrived, so that case is caught below and the write undone.
  const pasted = body.data.markdown ? parseSkillMarkdown(body.data.markdown) : null;
  if (pasted?.ok && (await isBuiltinSkillName(pasted.name))) {
    return builtinNameRefusal(pasted.name);
  }
  const installed = new Set((await listGlobalSkills(userId)).map((skill) => skill.name));

  const result = await installGlobalSkill(userId, body.data);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  if (await isBuiltinSkillName(result.skill.name)) {
    if (!installed.has(result.skill.name)) await removeGlobalSkill(userId, result.skill.name);
    return builtinNameRefusal(result.skill.name);
  }

  // A pooled chat built its prompt with the skills it saw then.
  await evictUserSessions(userId);
  return NextResponse.json({ skill: result.skill }, { status: 201 });
}

/**
 * A shipped skill keeps its name: an installed copy would stand in front of it
 * in every prompt, and the one the user sees on the page would be the one the
 * model never reads.
 */
function builtinNameRefusal(name: string): NextResponse {
  return NextResponse.json(
    { error: `"${name}" is a skill Saale ships. Give yours a name of its own.` },
    { status: 409 },
  );
}
