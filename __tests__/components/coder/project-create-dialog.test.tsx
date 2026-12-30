// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

/**
 * The setup flow, which is also the coder module's onboarding.
 *
 * What it has to get right: every answer from the steps reaches the create call
 * in one request, a documents project is never asked about a checkout, and a
 * first prompt comes back to the caller to start a chat with.
 */

const mocks = vi.hoisted(() => ({ postJson: vi.fn(), fetchJson: vi.fn() }));

vi.mock("@/lib/http", () => ({ postJson: mocks.postJson, fetchJson: mocks.fetchJson }));

import { ProjectCreateDialog } from "@/components/coder/project-create-dialog";

const PROJECT = { id: "project-1", name: "Saale Web", defaultBranch: "main", chatMode: "worktree" };

function setup(onCreated = vi.fn()) {
  render(<ProjectCreateDialog open onOpenChange={vi.fn()} onCreated={onCreated} />);
  return onCreated;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.postJson.mockResolvedValue({ project: PROJECT });
  mocks.fetchJson.mockResolvedValue({ settings: { coderToolConfig: null } });
});

describe("ProjectCreateDialog", () => {
  it("sends the repo, the checkout choice and the script in one create", async () => {
    const onCreated = setup();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Saale Web" } });
    fireEvent.change(await screen.findByLabelText("Clone URL"), {
      target: { value: "https://github.com/owner/repo.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    fireEvent.click(await screen.findByRole("switch", { name: "Separate files for each chat" }));
    fireEvent.change(screen.getByLabelText("Default branch"), { target: { value: "develop" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    // The tools step, untouched: the create carries no categories.
    expect(await screen.findByRole("switch", { name: "Email" })).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    fireEvent.change(await screen.findByLabelText("Setup script"), {
      target: { value: "npm install" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    await waitFor(() =>
      expect(mocks.postJson).toHaveBeenCalledWith("/api/coder/projects", {
        name: "Saale Web",
        kind: "code",
        cloneUrl: "https://github.com/owner/repo.git",
        chatMode: "repo",
        defaultBranch: "develop",
        setupScript: "npm install",
      }),
    );
    expect(onCreated).toHaveBeenCalledWith({ project: PROJECT, prompt: null });
  });

  it("skips the checkout questions for a documents project", async () => {
    setup();

    fireEvent.click(screen.getByRole("button", { name: /Documents/ }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "2026 quarterly reviews" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    // The tools step, then the start: nothing about worktrees, branches or a
    // setup script anywhere in a documents project.
    expect(await screen.findByRole("switch", { name: "Email" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByLabelText("First prompt")).toBeInTheDocument();
    expect(
      screen.queryByRole("switch", { name: "Separate files for each chat" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Default branch")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Setup script")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    await waitFor(() =>
      expect(mocks.postJson).toHaveBeenCalledWith("/api/coder/projects", {
        name: "2026 quarterly reviews",
        kind: "docs",
      }),
    );
  });

  it("shows a skeleton while the repositories load", async () => {
    let resolveRepos: (value: unknown) => void = () => {};
    mocks.fetchJson.mockImplementation((url: string) =>
      url.includes("/repositories")
        ? new Promise((resolve) => {
            resolveRepos = resolve;
          })
        : Promise.resolve({ settings: { coderToolConfig: null } }),
    );
    setup();

    expect(
      await screen.findByRole("status", { name: "Loading GitHub repositories" }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText("Clone URL")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Pick a repository" })).not.toBeInTheDocument();

    // The URL field stays reachable while the list is still loading.
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    expect(await screen.findByLabelText("Clone URL")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    expect(
      await screen.findByRole("status", { name: "Loading GitHub repositories" }),
    ).toBeInTheDocument();

    resolveRepos({
      repositories: [
        {
          id: "10",
          name: "saale",
          fullName: "acme/saale",
          cloneUrl: "https://github.com/acme/saale.git",
          htmlUrl: "https://github.com/acme/saale",
          isPrivate: false,
          defaultBranch: "main",
        },
      ],
    });

    expect(await screen.findByRole("button", { name: "Pick a repository" })).toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Loading GitHub repositories" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the URL field when the load finishes after opting in", async () => {
    let resolveRepos: (value: unknown) => void = () => {};
    mocks.fetchJson.mockImplementation((url: string) =>
      url.includes("/repositories")
        ? new Promise((resolve) => {
            resolveRepos = resolve;
          })
        : Promise.resolve({ settings: { coderToolConfig: null } }),
    );
    setup();

    await screen.findByRole("status", { name: "Loading GitHub repositories" });
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    const url = await screen.findByLabelText("Clone URL");
    fireEvent.change(url, { target: { value: "https://github.com/acme/other.git" } });

    resolveRepos({
      repositories: [
        {
          id: "10",
          name: "saale",
          fullName: "acme/saale",
          cloneUrl: "https://github.com/acme/saale.git",
          htmlUrl: "https://github.com/acme/saale",
          isPrivate: false,
          defaultBranch: "main",
        },
      ],
    });

    // The load landing must not swap the field back to the picker.
    expect(await screen.findByLabelText("Clone URL")).toHaveValue(
      "https://github.com/acme/other.git",
    );
    expect(screen.getByRole("checkbox", { name: "Use a URL instead" })).toBeChecked();
    expect(screen.queryByRole("button", { name: "Pick a repository" })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("status", { name: "Loading GitHub repositories" }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    expect(await screen.findByRole("button", { name: "Pick a repository" })).toHaveTextContent(
      "No repository",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    expect(await screen.findByLabelText("Clone URL")).toHaveValue(
      "https://github.com/acme/other.git",
    );
  });

  it("picks a GitHub repository instead of pasting a URL", async () => {
    mocks.fetchJson.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("/repositories")
          ? {
              repositories: [
                {
                  id: "10",
                  name: "saale",
                  fullName: "acme/saale",
                  cloneUrl: "https://github.com/acme/saale.git",
                  htmlUrl: "https://github.com/acme/saale",
                  isPrivate: false,
                  defaultBranch: "main",
                },
              ],
            }
          : { settings: { coderToolConfig: null } },
      ),
    );
    const onCreated = setup();

    fireEvent.click(await screen.findByRole("button", { name: "Pick a repository" }));
    fireEvent.click(await screen.findByRole("option", { name: /acme\/saale/ }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    await waitFor(() =>
      expect(mocks.postJson).toHaveBeenCalledWith("/api/coder/projects", {
        name: "saale",
        kind: "code",
        cloneUrl: "https://github.com/acme/saale.git",
        chatMode: "worktree",
      }),
    );
    expect(onCreated).toHaveBeenCalledWith({ project: PROJECT, prompt: null });
  });

  it("clears a pick when the URL is typed by hand", async () => {
    mocks.fetchJson.mockImplementation((url: string) =>
      Promise.resolve(
        url.includes("/repositories")
          ? {
              repositories: [
                {
                  id: "10",
                  name: "saale",
                  fullName: "acme/saale",
                  cloneUrl: "https://github.com/acme/saale.git",
                  htmlUrl: "https://github.com/acme/saale",
                  isPrivate: false,
                  defaultBranch: "main",
                },
              ],
            }
          : { settings: { coderToolConfig: null } },
      ),
    );
    setup();

    fireEvent.click(await screen.findByRole("button", { name: "Pick a repository" }));
    fireEvent.click(await screen.findByRole("option", { name: /acme\/saale/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    fireEvent.change(await screen.findByLabelText("Clone URL"), {
      target: { value: "https://github.com/acme/other.git" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));

    // The typed URL stays, and the trigger no longer claims the picked repo.
    expect(screen.getByRole("button", { name: "Pick a repository" })).toHaveTextContent(
      "No repository",
    );
    fireEvent.click(screen.getByRole("checkbox", { name: "Use a URL instead" }));
    expect(await screen.findByLabelText("Clone URL")).toHaveValue(
      "https://github.com/acme/other.git",
    );
  });

  it("names the remote's default branch before the project exists", async () => {
    mocks.postJson.mockImplementation((url: string) =>
      Promise.resolve(
        url.endsWith("/default-branch") ? { branch: "develop" } : { project: PROJECT },
      ),
    );
    setup();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Saale Web" } });
    fireEvent.change(await screen.findByLabelText("Clone URL"), {
      target: { value: "https://github.com/owner/repo.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByLabelText("Default branch")).toHaveAttribute(
      "placeholder",
      "develop",
    );
    expect(mocks.postJson).toHaveBeenCalledWith("/api/coder/projects/default-branch", {
      cloneUrl: "https://github.com/owner/repo.git",
    });
  });

  it("offers main when the remote does not answer", async () => {
    mocks.postJson.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith("/default-branch") ? { branch: null } : { project: PROJECT }),
    );
    setup();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Saale Web" } });
    fireEvent.change(await screen.findByLabelText("Clone URL"), {
      target: { value: "https://github.com/owner/private.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByLabelText("Default branch")).toHaveAttribute("placeholder", "main");
  });

  it("hands a first prompt back to the caller to start a chat with", async () => {
    const onCreated = setup();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Saale Web" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(await screen.findByLabelText("First prompt"), {
      target: { value: "  Read the repo and tell me what it does.  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create and start" }));

    await waitFor(() =>
      expect(onCreated).toHaveBeenCalledWith({
        project: PROJECT,
        prompt: "Read the repo and tell me what it does.",
      }),
    );
  });

  it("creates the project with the categories the flow turned on", async () => {
    setup();

    fireEvent.click(screen.getByRole("button", { name: /Documents/ }));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Reviews" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    fireEvent.click(await screen.findByRole("switch", { name: "Email" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create project" }));

    await waitFor(() =>
      expect(mocks.postJson).toHaveBeenCalledWith("/api/coder/projects", {
        name: "Reviews",
        kind: "docs",
        toolConfig: { email: true },
      }),
    );
  });

  it("stays on the first step until the project has a name", async () => {
    setup();

    fireEvent.change(await screen.findByLabelText("Clone URL"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText("Give the project a name.")).toBeInTheDocument();
    expect(mocks.postJson).not.toHaveBeenCalled();
  });

  it("names the project after the clone URL when the name is left empty", async () => {
    const onCreated = setup();

    fireEvent.change(await screen.findByLabelText("Clone URL"), {
      target: { value: "https://github.com/owner/saale-web.git" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create project" }));

    await waitFor(() =>
      expect(mocks.postJson).toHaveBeenCalledWith(
        "/api/coder/projects",
        expect.objectContaining({ name: "saale-web", chatMode: "worktree" }),
      ),
    );
    expect(onCreated).toHaveBeenCalled();
  });

  it("keeps the flow open with the server's reason", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.postJson.mockRejectedValue(new Error("The branch develop is not in this repo"));
    setup();

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Saale Web" } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create project" }));

    expect(await screen.findByText("The branch develop is not in this repo")).toBeInTheDocument();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    error.mockRestore();
  });
});
