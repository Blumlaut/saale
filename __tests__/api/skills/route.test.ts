import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mockRequireSession = vi.fn();
const mockList = vi.fn();
const mockInstall = vi.fn();
const mockRemove = vi.fn();
const mockEvict = vi.fn();
const mockListBuiltin = vi.fn();
const mockIsBuiltinName = vi.fn();

vi.mock("@/lib/auth", () => ({
  requireSession: (...args: unknown[]) => mockRequireSession(...args),
}));

vi.mock("@/lib/skills/global", async (importOriginal) => ({
  // The real parser, so a pasted skill is named before it is installed.
  parseSkillMarkdown: (await importOriginal<typeof import("@/lib/skills/global")>())
    .parseSkillMarkdown,
  listGlobalSkills: (...args: unknown[]) => mockList(...args),
  installGlobalSkill: (...args: unknown[]) => mockInstall(...args),
  removeGlobalSkill: (...args: unknown[]) => mockRemove(...args),
}));

vi.mock("@/lib/skills/builtin", () => ({
  listBuiltinSkills: (...args: unknown[]) => mockListBuiltin(...args),
  isBuiltinSkillName: (...args: unknown[]) => mockIsBuiltinName(...args),
}));

vi.mock("@/lib/pi/agent-pool", () => ({
  evictUserSessions: (...args: unknown[]) => mockEvict(...args),
}));

import { GET, POST } from "@/app/api/skills/route";
import { DELETE } from "@/app/api/skills/[name]/route";

const USER_ID = "user-1";
const SKILL = {
  name: "sofa",
  description: "Stack Overflow for Agents",
  path: "/w/user-1/.agents/skills/sofa/SKILL.md",
};
const BUILTIN = {
  name: "visuals",
  description: "How to put a chart in a chat message. Use when numbers read better drawn.",
  path: "/app/skills/visuals/SKILL.md",
  builtin: true,
};

function post(body: unknown): NextRequest {
  return new NextRequest("http://localhost/api/skills", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function remove(name: string) {
  return DELETE(new NextRequest(`http://localhost/api/skills/${name}`), {
    params: Promise.resolve({ name }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireSession.mockResolvedValue({ ok: true, user: { id: USER_ID } });
  mockList.mockResolvedValue([]);
  mockListBuiltin.mockResolvedValue([]);
  mockIsBuiltinName.mockResolvedValue(false);
});

describe("GET /api/skills", () => {
  it("lists the account's skills and the ones Saale ships", async () => {
    mockList.mockResolvedValue([SKILL]);
    mockListBuiltin.mockResolvedValue([BUILTIN]);

    const response = await GET();

    expect(await response.json()).toEqual({ skills: [SKILL], builtinSkills: [BUILTIN] });
    expect(mockList).toHaveBeenCalledWith(USER_ID);
  });

  it("answers with the auth refusal instead of reading anything", async () => {
    mockRequireSession.mockResolvedValue({
      ok: false,
      response: Response.json({ error: "Unauthorized" }, { status: 401 }),
    });

    const response = await GET();

    expect(response.status).toBe(401);
    expect(mockList).not.toHaveBeenCalled();
  });
});

describe("POST /api/skills", () => {
  it("installs a pasted skill and evicts the account's pooled chats", async () => {
    mockInstall.mockResolvedValue({ ok: true, skill: SKILL });

    const response = await POST(post({ markdown: "---\nname: sofa\n---\n\nBody" }));

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ skill: SKILL });
    expect(mockInstall).toHaveBeenCalledWith(USER_ID, { markdown: "---\nname: sofa\n---\n\nBody" });
    expect(mockEvict).toHaveBeenCalledWith(USER_ID);
  });

  it("passes an address through to the install", async () => {
    mockInstall.mockResolvedValue({ ok: true, skill: SKILL });

    await POST(post({ url: "https://agents.stackoverflow.com/skill.md" }));

    expect(mockInstall).toHaveBeenCalledWith(USER_ID, {
      url: "https://agents.stackoverflow.com/skill.md",
    });
  });

  it("asks for a skill when the body has neither field", async () => {
    const response = await POST(post({}));

    expect(response.status).toBe(400);
    expect(mockInstall).not.toHaveBeenCalled();
  });

  it("reports why a skill was refused", async () => {
    mockInstall.mockResolvedValue({
      ok: false,
      error: "The frontmatter needs a name.",
      status: 400,
    });

    const response = await POST(post({ markdown: "---\ndescription: x\n---\n\nBody" }));

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "The frontmatter needs a name." });
    expect(mockEvict).not.toHaveBeenCalled();
  });

  it("refuses a pasted skill that takes a shipped skill's name, before it lands", async () => {
    mockIsBuiltinName.mockResolvedValue(true);

    const response = await POST(post({ markdown: "---\nname: visuals\ndescription: x\n---\n\nD" }));

    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/visuals.*ships/);
    expect(mockInstall).not.toHaveBeenCalled();
    expect(mockEvict).not.toHaveBeenCalled();
  });

  it("undoes an address's install when the name it arrived with is a shipped one", async () => {
    mockIsBuiltinName.mockResolvedValue(true);
    mockInstall.mockResolvedValue({ ok: true, skill: BUILTIN });

    const response = await POST(post({ url: "https://example.com/visuals/SKILL.md" }));

    expect(response.status).toBe(409);
    expect(mockRemove).toHaveBeenCalledWith(USER_ID, "visuals");
    expect(mockEvict).not.toHaveBeenCalled();
  });

  it("leaves a skill that was installed before the refusal where it is", async () => {
    mockIsBuiltinName.mockResolvedValue(true);
    mockList.mockResolvedValue([{ ...SKILL, name: "visuals" }]);
    mockInstall.mockResolvedValue({ ok: true, skill: BUILTIN });

    const response = await POST(post({ url: "https://example.com/visuals/SKILL.md" }));

    expect(response.status).toBe(409);
    expect(mockRemove).not.toHaveBeenCalled();
  });
});

describe("DELETE /api/skills/:name", () => {
  it("removes a skill and evicts the account's pooled chats", async () => {
    mockRemove.mockResolvedValue(true);

    const response = await remove("sofa");

    expect(response.status).toBe(200);
    expect(mockRemove).toHaveBeenCalledWith(USER_ID, "sofa");
    expect(mockEvict).toHaveBeenCalledWith(USER_ID);
  });

  it("answers 404 for a name that is not installed", async () => {
    mockRemove.mockResolvedValue(false);

    const response = await remove("nope");

    expect(response.status).toBe(404);
    expect(mockEvict).not.toHaveBeenCalled();
  });

  it("refuses to remove a skill the app ships", async () => {
    mockIsBuiltinName.mockResolvedValue(true);

    const response = await remove("visuals");

    expect(response.status).toBe(409);
    expect(mockRemove).not.toHaveBeenCalled();
    expect(mockEvict).not.toHaveBeenCalled();
  });
});
