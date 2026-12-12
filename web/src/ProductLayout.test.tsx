import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import type { Agreement } from "./api";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const minimalAgreement: Agreement = {
  id: "agr-layout-1",
  version: 1,
  revision: 1,
  status: "draft",
  source: {
    kind: "manual",
    note_id: null,
    transcript: null,
    passages: [{ id: 1, text: "Deliver landing page.", page: null, start_ms: null, end_ms: null }],
  },
  terms: [
    { id: "R1", kind: "included", text: "Deliver landing page", source_ids: [1], edited: false },
  ],
  outside_agreement: [],
};

describe("Notion-inspired layout, centered logo, and Product overview", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.pushState({}, "", "/");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders centered brand, Product nav, hero quote/subtitle, and keeps Create dark & Summarise light across switches", async () => {
    const user = userEvent.setup();
    render(<App />);

    const header = document.querySelector<HTMLElement>("header.topbar")!;
    expect(within(header).getByRole("button", { name: /^Product$/i })).toBeInTheDocument();
    expect(within(header).getByRole("button", { name: /Verbatim home/i })).toBeInTheDocument();
    expect(within(header).getByText("Verbatim")).toBeInTheDocument();
    expect(header.querySelector("svg.brand-svg")).toBeNull();
    expect(header).not.toHaveTextContent(/V1 Draft|Rev \d+|Workspace ready/i);

    expect(
      screen.getByRole("heading", { name: "Turn client conversations into living agreements." }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Capture voice notes, compare scope changes like code, and get versioned client approval—backed by audio and page citations.",
      ),
    ).toBeInTheDocument();

    const startTabs = within(screen.getByRole("tablist", { name: "Start workflow" })).getAllByRole("tab");
    expect(startTabs).toHaveLength(2);
    expect(startTabs[0]).toHaveTextContent("Create an agreement");
    expect(startTabs[0]).toHaveClass("hero-pill-dark");
    expect(startTabs[0]).toHaveAttribute("aria-selected", "false");
    expect(startTabs[1]).toHaveTextContent("Summarise a conversation");
    expect(startTabs[1]).toHaveClass("hero-pill-light");
    expect(startTabs[1]).toHaveAttribute("aria-selected", "false");

    // Pure landing Hero shows 3-step workflow strip and hides workspace forms until a pill is clicked
    expect(screen.getByText("Voice, PDF, or typed specs")).toBeInTheDocument();
    expect(screen.getByText("Git-style scope comparison")).toBeInTheDocument();
    expect(screen.getByText("Versioned sign-off & Ask AI")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Create an agreement" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Summarise a conversation" })).not.toBeInTheDocument();

    // Clicking Summarise opens conversation workspace, slides hero copy shut, and hides workflow strip
    await user.click(startTabs[1]);
    expect(startTabs[0]).toHaveClass("hero-pill-dark");
    expect(startTabs[0]).toHaveAttribute("aria-selected", "false");
    expect(startTabs[1]).toHaveClass("hero-pill-light");
    expect(startTabs[1]).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Summarise a conversation" })).toBeInTheDocument();
    expect(screen.queryByText("Voice, PDF, or typed specs")).not.toBeInTheDocument();
    expect(document.querySelector(".hero-copy-wrap")).toHaveClass("is-collapsed");
    expect(
      screen.queryByRole("heading", { name: "Turn client conversations into living agreements." }),
    ).not.toBeInTheDocument();
  });

  it("collapses hero copy during an active draft, preserves draft across Product/logo navigation, and restores hero on reset", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/contracts/create") {
          return jsonResponse(minimalAgreement);
        }
        if (url === "/api/contracts/agr-layout-1/versions") {
          return jsonResponse({
            agreement_id: "agr-layout-1",
            latest_approved_version: null,
            confirmed_baseline_version: null,
            versions: [],
            approvals: [],
          });
        }
        return jsonResponse({ detail: "Not found" }, 404);
      }),
    );

    render(<App />);

    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Deliver landing page.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));

    expect(await screen.findByText("Agreement V1")).toBeInTheDocument();
    // Hero headline collapses while editing active draft, but workflow tabs stay reachable
    expect(
      screen.queryByRole("heading", { name: "Turn client conversations into living agreements." }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tablist", { name: "Start workflow" })).toBeInTheDocument();

    // Open Product view and filter capabilities
    await user.click(screen.getByRole("button", { name: /^Product$/i }));
    expect(screen.getByRole("heading", { name: "Everything Verbatim can do." })).toBeInTheDocument();
    expect(screen.getByText("9 capabilities")).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Voice & Capture" }));
    expect(screen.getByText("3 capabilities")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Diff & Review" }));
    expect(screen.getByText("2 capabilities")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Share & Ask AI" }));
    expect(screen.getByText("4 capabilities")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "All" }));
    expect(screen.getByText("9 capabilities")).toBeInTheDocument();

    // Clicking centered Verbatim logo returns to pure Hero while preserving active draft in memory
    await user.click(screen.getByRole("button", { name: /Verbatim home/i }));
    expect(
      screen.getByRole("heading", { name: "Turn client conversations into living agreements." }),
    ).toBeInTheDocument();

    // Re-entering Create an agreement resumes the preserved active draft
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    expect(screen.getByText("Agreement V1")).toBeInTheDocument();
  });

  it("jumps from Product capability cards directly to the selected workflow", async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole("button", { name: /^Product$/i }));
    await user.click(screen.getByRole("button", { name: /Summarise a note/i }));

    expect(
      screen.queryByRole("heading", { name: "Everything Verbatim can do." }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /^Summarise a conversation/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("heading", { name: "Summarise a conversation" })).toBeInTheDocument();
  });

  it("does not render workspace topbar or hero on /share/:token routes", async () => {
    window.history.pushState({}, "", "/share/tok-xyz");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse({ detail: "Share link not found" }, 404)),
    );

    render(<App />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Share link not found/i);
    expect(screen.queryByRole("button", { name: /^Product$/i })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Turn client conversations into living agreements." }),
    ).not.toBeInTheDocument();
  });
});
