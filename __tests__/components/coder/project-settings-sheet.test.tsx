// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * A project's settings panel.
 *
 * What it has to get right: it loads what the project already has, sends only
 * what the user changed with the panel, and keeps the box open when the server
 * refuses so the reason is visible next to the field that caused it.
 */

const mocks = vi.hoisted(() => ({
  fetchJson: vi.fn(),
  patchJson: vi.fn(),
  postJson: vi.fn(),
  deleteJson: vi.fn(),
}));

vi.mock("@/lib/http", () => ({
  fetchJson: mocks.fetchJson,
  patchJson: mocks.patchJson,
  postJson: mocks.postJson,
  deleteJson: mocks.deleteJson,
}));

import { ProjectSettingsSheet } from "@/components/coder/project-settings-sheet";

const PROJECT = {
  id: "project-1",
  name: "Saale Web",
  slug: "saale-web",
  repoPath: "projects/saale-web",
  defaultBranch: "main",
  setupScript: "npm install",
  envFiles: [{ path: ".env.local", content: "A=1\n" }],
  chatMode: "worktree",
  toolConfig: {},
  originUrl: null,
  kind: "code",
  triageEnabled: false,
  triageModel: null,
  triageTimeoutMinutes: 15,
  triageLabels: [],
};

function setup(onOpenChange = vi.fn(), onSaved = vi.fn()) {
  render(
    <ProjectSettingsSheet
      projectId={PROJECT.id}
      open
      onOpenChange={onOpenChange}
      onSaved={onSaved}
    />,
  );
  return { onOpenChange, onSaved };
}

beforeEach(() => {
  vi.clearAllMocks();
  // The Tools tab reads the project's MCP servers through the same route.
  mocks.fetchJson.mockImplementation(async (url: string) =>
    url.startsWith("/api/mcp/servers") ? { servers: [] } : { project: PROJECT },
  );
  mocks.patchJson.mockResolvedValue({ project: PROJECT });
});

describe("ProjectSettingsSheet", () => {
  it("shows the loading skeleton until the project answers", async () => {
    let resolveFetch: (value: { project: typeof PROJECT }) => void = () => {};
    mocks.fetchJson.mockReturnValue(
      new Promise<{ project: typeof PROJECT }>((done) => {
        resolveFetch = done;
      }),
    );
    setup();

    expect(screen.getByRole("status", { name: "Loading the project settings" })).toBeVisible();
    expect(screen.queryByText("Loading…")).toBeNull();

    await act(async () => resolveFetch({ project: PROJECT }));

    expect(await screen.findByDisplayValue("Saale Web")).toBeVisible();
    expect(screen.queryByRole("status", { name: "Loading the project settings" })).toBeNull();
  });

  it("loads the project's current settings", async () => {
    setup();

    expect(await screen.findByDisplayValue("Saale Web")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Chats" }));
    expect(await screen.findByDisplayValue("main")).toBeInTheDocument();
    expect(mocks.fetchJson).toHaveBeenCalledWith("/api/coder/projects/project-1");
  });

  it("saves the env files, keeping the ones it loaded", async () => {
    const { onSaved, onOpenChange } = setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "Environment" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add file" }));
    fireEvent.change(screen.getAllByLabelText("Env file path")[1]!, {
      target: { value: "apps/web/.env" },
    });
    fireEvent.change(screen.getAllByLabelText("Contents of apps/web/.env")[0]!, {
      target: { value: "API=1\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mocks.patchJson).toHaveBeenCalledWith("/api/coder/projects/project-1", {
      name: "Saale Web",
      defaultBranch: "main",
      chatMode: "worktree",
      envFiles: [
        { path: ".env.local", content: "A=1\n" },
        { path: "apps/web/.env", content: "API=1\n" },
      ],
      setupScript: "npm install",
      toolConfig: {},
      triageEnabled: false,
      triageModel: null,
      triageTimeoutMinutes: 15,
      triageLabels: [],
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("shows the account's project defaults until the project overrides them", async () => {
    mocks.fetchJson.mockImplementation((url: string) => {
      if (url === "/api/settings")
        return Promise.resolve({ settings: { coderToolConfig: { infra: true } } });
      if (url.startsWith("/api/mcp/servers")) return Promise.resolve({ servers: [] });
      return Promise.resolve({ project: PROJECT });
    });
    setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
    expect(await screen.findByRole("switch", { name: "Infrastructure" })).toBeChecked();

    fireEvent.click(screen.getByRole("switch", { name: "Infrastructure" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith(
        "/api/coder/projects/project-1",
        expect.objectContaining({ toolConfig: { infra: false } }),
      ),
    );
  });

  it("moves the chats into the shared checkout when the switch is turned off", async () => {
    setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "Chats" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Separate files for each chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith(
        "/api/coder/projects/project-1",
        expect.objectContaining({ chatMode: "repo" }),
      ),
    );
  });

  it("keeps the box open and shows why the server refused", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.patchJson.mockRejectedValue(new Error("apps/web/.env cannot climb out of the checkout"));
    const { onOpenChange } = setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("apps/web/.env cannot climb out of the checkout"),
    ).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
    error.mockRestore();
  });

  it("sends no script when the field is emptied", async () => {
    setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "Setup" }));
    fireEvent.change(await screen.findByLabelText("Run when a chat starts"), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ setupScript: null }),
      ),
    );
  });
  it("saves the GitHub triage switch, model, labels and time limit", async () => {
    const githubProject = {
      ...PROJECT,
      originUrl: "https://github.com/acme/saale.git",
      triageEnabled: true,
      triageModel: "anthropic:claude-sonnet-4",
      triageTimeoutMinutes: 15,
      triageLabels: ["bug"],
    };
    mocks.fetchJson.mockImplementation((url: string) =>
      url.includes("/api/providers/models")
        ? Promise.resolve({ models: {} })
        : Promise.resolve({ project: githubProject }),
    );
    setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "GitHub" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Auto-triage new issues" }));
    fireEvent.change(screen.getByLabelText("Only issues labelled"), {
      target: { value: "bug, needs triage" },
    });
    fireEvent.change(screen.getByLabelText("Time limit"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith(
        "/api/coder/projects/project-1",
        expect.objectContaining({
          triageEnabled: false,
          triageModel: "anthropic:claude-sonnet-4",
          triageTimeoutMinutes: 30,
          triageLabels: ["bug", "needs triage"],
        }),
      ),
    );
  });

  it("turns a tool category on for the project's chats", async () => {
    setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
    // A category a coder chat starts without is off until the project says so.
    const email = await screen.findByRole("switch", { name: "Email" });
    expect(email).not.toBeChecked();
    fireEvent.click(email);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mocks.patchJson).toHaveBeenCalledWith(
        "/api/coder/projects/project-1",
        expect.objectContaining({ toolConfig: { email: true } }),
      ),
    );
  });

  it("lists the project's MCP servers and leaves out the account's and other projects'", async () => {
    mocks.fetchJson.mockImplementation(async (url: string) => {
      if (url.startsWith("/api/mcp/servers")) {
        return {
          servers: [
            mcpServer({ id: "srv-account", name: "account_one", projectId: null }),
            mcpServer({ id: "srv-here", name: "here", projectId: "project-1" }),
            mcpServer({ id: "srv-there", name: "there", projectId: "project-2" }),
          ],
        };
      }
      return { project: PROJECT };
    });
    setup();
    await screen.findByDisplayValue("Saale Web");

    fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
    expect(await screen.findByText("here")).toBeInTheDocument();
    expect(screen.queryByText("account_one")).not.toBeInTheDocument();
    expect(screen.queryByText("there")).not.toBeInTheDocument();
  });
});

function mcpServer(overrides: Record<string, unknown> = {}) {
  return {
    id: "srv-1",
    name: "server",
    transport: "http",
    url: "https://example.com/mcp",
    command: null,
    cwd: null,
    envNames: [],
    description: "",
    toolPolicy: "ask",
    enabled: true,
    chatEnabled: true,
    coderEnabled: true,
    hasToken: false,
    hasOAuth: false,
    shared: false,
    projectId: null,
    projectName: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}
