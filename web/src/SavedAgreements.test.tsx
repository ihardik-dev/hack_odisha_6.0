import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import type { Agreement, AgreementSummary } from "./api";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const savedAgreement: Agreement = {
  id: "agr-prev-1",
  status: "confirmed",
  version: 1,
  revision: 2,
  source: {
    kind: "manual",
    note_id: null,
    transcript: null,
    passages: [{ id: 1, text: "Deliver 5-page website by Jan 12.", start_ms: null, end_ms: null, page: null }],
  },
  terms: [{ id: "R1", kind: "included", text: "Deliver 5-page website by Jan 12.", source_ids: [1], edited: false }],
  outside_agreement: [],
};

describe("Saved agreements reopening", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("recovers from list failure, shows saved agreements after New agreement, and reopens selected agreement", async () => {
    const user = userEvent.setup();
    let failFirstList = true;

    const summaries: AgreementSummary[] = [
      {
        id: "agr-prev-1",
        status: "confirmed",
        version: 1,
        latest_version: 2,
        approved_version: 2,
        source_kind: "manual",
        preview: "Deliver 5-page website by Jan 12.",
        term_count: 1,
        updated_at: "2026-12-12T18:00:00Z",
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/contracts/create") {
        return jsonResponse(savedAgreement);
      }
      if (url.startsWith("/api/contracts?limit=")) {
        if (failFirstList) {
          failFirstList = false;
          return jsonResponse({ detail: "Database temporarily unavailable." }, 503);
        }
        return jsonResponse(summaries);
      }
      if (url === "/api/contracts/agr-prev-1") {
        return jsonResponse(savedAgreement);
      }
      if (url === "/api/contracts/agr-prev-1/versions") {
        return jsonResponse({
          agreement_id: "agr-prev-1",
          latest_approved_version: 2,
          confirmed_baseline_version: 1,
          versions: [
            {
              agreement_id: "agr-prev-1",
              version: 1,
              revision: 2,
              status: "confirmed",
              label: "V1 Confirmed Baseline",
              terms: savedAgreement.terms,
              approval: null,
              created_at: null,
            },
          ],
          approvals: [],
        });
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));
    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Deliver 5-page website.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));
    expect(await screen.findByText("Agreement V1")).toBeInTheDocument();

    // Clicking New agreement clears current workspace; Saved agreements brings it back
    await user.click(screen.getByRole("button", { name: /New agreement/i }));
    expect(screen.queryByText("Agreement V1")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Saved agreements/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Database temporarily unavailable/i);

    await user.click(screen.getByRole("button", { name: /Refresh/i }));
    expect(await screen.findByText("V2 Approved")).toBeInTheDocument();
    expect(screen.getByText("Deliver 5-page website by Jan 12.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Open$/i }));
    expect(await screen.findByText("Agreement V1")).toBeInTheDocument();
    expect(screen.getByText(/against V2 to generate V3/i)).toBeInTheDocument();
  });

  it("places Saved agreements after How V1 works and deletes agreements including active workspace", async () => {
    const user = userEvent.setup();
    let failFirstDelete = true;

    const summaries: AgreementSummary[] = [
      {
        id: "agr-prev-1",
        status: "confirmed",
        version: 1,
        latest_version: 1,
        approved_version: null,
        source_kind: "manual",
        preview: "Deliver 5-page website by Jan 12.",
        term_count: 1,
        updated_at: "2026-12-12T18:00:00Z",
      },
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/contracts/create") {
        return jsonResponse(savedAgreement);
      }
      if (url.startsWith("/api/contracts?limit=")) {
        return jsonResponse(summaries);
      }
      if (url === "/api/contracts/agr-prev-1" && method === "DELETE") {
        if (failFirstDelete) {
          failFirstDelete = false;
          return jsonResponse({ detail: "Delete failed on server." }, 500);
        }
        return new Response(null, { status: 204 });
      }
      if (url === "/api/contracts/agr-prev-1/versions") {
        return jsonResponse({
          agreement_id: "agr-prev-1",
          latest_approved_version: null,
          confirmed_baseline_version: 1,
          versions: [],
          approvals: [],
        });
      }
      return jsonResponse({ detail: "Not found" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<App />);
    await user.click(screen.getByRole("tab", { name: /^Create an agreement/i }));

    const createHeading = screen.getByRole("heading", { name: "Create an agreement" });
    const savedBtn = screen.getByRole("button", { name: /Saved agreements/i });
    expect(savedBtn.compareDocumentPosition(createHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await user.click(screen.getByRole("tab", { name: /^Manual input/i }));
    await user.type(screen.getByLabelText("Agreed specifications"), "Deliver 5-page website.");
    await user.click(screen.getByRole("button", { name: /Create V1 draft/i }));
    expect(await screen.findByText("Agreement V1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Saved agreements/i }));
    const savedPanel = await screen.findByRole("region", { name: "Saved agreements" });
    const deleteBtn = await within(savedPanel).findByRole("button", { name: /Delete agreement agr-prev-1/i });
    await user.click(deleteBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Delete failed on server/i);
    expect(within(savedPanel).getByText("Deliver 5-page website by Jan 12.")).toBeInTheDocument();

    await user.click(within(savedPanel).getByRole("button", { name: /Delete agreement agr-prev-1/i }));
    expect(await within(savedPanel).findByText(/No saved agreements yet/i)).toBeInTheDocument();
    expect(screen.queryByText("Agreement V1")).not.toBeInTheDocument();
  });
});
