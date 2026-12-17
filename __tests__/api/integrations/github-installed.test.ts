import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const requireSession = vi.fn();
vi.mock("@/lib/auth", () => ({
  requireSession: (...args: unknown[]) => requireSession(...args),
}));

const app = vi.hoisted(() => ({ forgetGithubInstallationSync: vi.fn() }));
vi.mock("@/lib/integrations/github-app", () => app);

import { GET } from "@/app/api/integrations/github/installed/route";

/** The callback GitHub follows after an installation or a repository change. */
function callback(url: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(url, { headers });
}

const env = { ...process.env };

beforeEach(() => {
  requireSession.mockReset();
  requireSession.mockResolvedValue({ ok: true, user: { id: "user-1" } });
  app.forgetGithubInstallationSync.mockReset();
  app.forgetGithubInstallationSync.mockResolvedValue(undefined);
});

afterEach(() => {
  process.env.BETTER_AUTH_URL = env.BETTER_AUTH_URL;
  process.env.AUTH_TRUSTED_ORIGINS = env.AUTH_TRUSTED_ORIGINS;
});

describe("GET /api/integrations/github/installed", () => {
  it("sends the browser to the instance's public URL", async () => {
    process.env.BETTER_AUTH_URL = "https://chat.example";
    process.env.AUTH_TRUSTED_ORIGINS = "";

    const response = await GET(callback("http://0.0.0.0:3000/api/integrations/github/installed"));

    expect(response.headers.get("location")).toBe(
      "https://chat.example/dashboard/settings/integrations",
    );
  });

  it("clears the installation sync mark of the account", async () => {
    process.env.BETTER_AUTH_URL = "https://chat.example";

    await GET(callback("http://0.0.0.0:3000/api/integrations/github/installed"));

    expect(app.forgetGithubInstallationSync).toHaveBeenCalledWith("user-1");
  });

  it("uses a trusted preview host when the configured URL is loopback", async () => {
    process.env.BETTER_AUTH_URL = "http://localhost:3630";
    process.env.AUTH_TRUSTED_ORIGINS = "https://*.preview.example.com";

    const response = await GET(
      callback("http://0.0.0.0:3000/api/integrations/github/installed", {
        host: "abc.preview.example.com",
        "x-forwarded-proto": "https",
      }),
    );

    expect(response.headers.get("location")).toBe(
      "https://abc.preview.example.com/dashboard/settings/integrations",
    );
  });
});
