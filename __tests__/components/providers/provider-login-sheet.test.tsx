// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ProviderLoginSheet } from "@/components/providers/provider-login-sheet";
import type { ProviderLoginState } from "@/lib/providers/login";

/**
 * Pi names the option an app may pick without asking (`AuthPrompt.default`), and
 * the sheet offers it first as the step's primary action.
 */

const target = { providerId: "openai-codex", providerName: "OpenAI", authType: "oauth" as const };

function pendingState(overrides: Partial<ProviderLoginState> = {}): ProviderLoginState {
  return {
    id: "login-1",
    providerId: "openai-codex",
    authType: "oauth",
    status: "pending",
    events: [],
    prompt: {
      seq: 1,
      kind: "select",
      message: "How do you want to sign in?",
      options: [
        { id: "headless", label: "Paste a code" },
        { id: "browser", label: "Sign in with a browser", description: "Opens a sign-in page" },
      ],
    },
    error: null,
    updatedAt: "2026-01-01T09:00:00.000Z",
    ...overrides,
  };
}

/** Answer the component's POSTs and GETs with the given sign-in state. */
function mockLogin(state: ProviderLoginState) {
  const answers: unknown[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (url === "/api/providers/login/answer" && method === "POST") {
      answers.push(JSON.parse(String(init?.body)));
      return jsonResponse({ state: { ...state, status: "succeeded", prompt: null } });
    }
    if (url === "/api/providers/login" && method === "POST") {
      return jsonResponse({ id: state.id, state });
    }
    if (url.startsWith("/api/providers/login?id=")) return jsonResponse({ state });
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, answers };
}

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function renderSheet() {
  render(
    <ProviderLoginSheet
      target={target}
      loginEndpoint="/api/providers/login"
      answerEndpoint="/api/providers/login/answer"
      onClose={vi.fn()}
      onConnected={vi.fn()}
    />,
  );
}

/** The buttons in the order they render, by their visible label. */
function optionLabels(): string[] {
  return screen
    .getAllByRole("button")
    .map((button) =>
      (button.querySelector("span")?.textContent ?? button.textContent ?? "").trim(),
    );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ProviderLoginSheet text prompts", () => {
  it("submits an empty answer for an optional field", async () => {
    const state = pendingState({
      prompt: {
        seq: 1,
        kind: "secret",
        message: "API key (optional)",
      },
    });
    const { answers } = mockLogin(state);
    renderSheet();

    expect(await screen.findByText("API key (optional)")).toBeInTheDocument();
    const submit = screen.getByRole("button", { name: "Submit" });
    expect(submit).not.toBeDisabled();

    fireEvent.click(submit);
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toEqual({ id: "login-1", seq: 1, value: "" });
  });
});

describe("ProviderLoginSheet select prompts", () => {
  it("offers the option Pi named as the default first, as the primary action", async () => {
    const state = pendingState();
    state.prompt!.defaultOption = "browser";
    const { answers } = mockLogin(state);
    renderSheet();

    expect(await screen.findByText("How do you want to sign in?")).toBeInTheDocument();
    const labels = optionLabels();
    expect(labels.indexOf("Sign in with a browser")).toBeGreaterThan(-1);
    expect(labels.indexOf("Sign in with a browser")).toBeLessThan(labels.indexOf("Paste a code"));

    const browser = screen.getByRole("button", { name: /Sign in with a browser/ });
    const headless = screen.getByRole("button", { name: /Paste a code/ });
    expect(browser.className).toContain("bg-primary");
    expect(headless.className).not.toContain("bg-primary");

    fireEvent.click(browser);
    await waitFor(() => expect(answers).toHaveLength(1));
    expect(answers[0]).toEqual({ id: "login-1", seq: 1, value: "browser" });
  });

  it("keeps Pi's option order when no default is named", async () => {
    mockLogin(pendingState());
    renderSheet();

    expect(await screen.findByText("How do you want to sign in?")).toBeInTheDocument();
    const labels = optionLabels();
    expect(labels.indexOf("Paste a code")).toBeLessThan(labels.indexOf("Sign in with a browser"));
    for (const button of screen.getAllByRole("button")) {
      expect(button.className).not.toContain("bg-primary");
    }
  });
});
