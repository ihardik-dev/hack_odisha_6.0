# ScopeDiff — HackOdisha 6.0

This file defines the hackathon build and takes precedence over earlier plans. Start with "Summarise a conversation" or "Create an agreement".

## 1. Upload and summarise a voice note

- The client uploads a recorded voice note. Support English, Hindi and Hinglish.
- Gnani Prisma transcribes the audio. Keep the recording and transcript together. Use provider timestamps for playback when available. Otherwise label the playback “Full note”.
- A separate reasoning model summarises the conversation, highlighting decisions, open questions and action items when present. Preserve corrections and uncertainty.
- Without a contract or earlier specifications, show the summary, transcript, playback and an “Ask AI” field. A normal conversation needs no agreement setup. Never turn it into an agreement automatically.

## 2. Create the original agreement (Phase 2)

Offer three equal choices under "Create an agreement".

| Source | Flow |
| --- | --- |
| Voice note | Upload a recording or choose "Create agreement" on an existing summary. Reuse the full Phase 1 transcript and retain the recording for playback. |
| Contract PDF | Extract the text with PyMuPDF and preserve page references. If the PDF is unreadable, offer manual entry. |
| Manual input | Type or paste the agreed terms directly. |

All three paths produce the same editable V1 draft. Qwen extracts the scope, exclusions, financial terms, deadlines and conditions. Python validates the result and assigns stable requirement IDs. Keep each term linked to its source. Leave missing values blank and put questions, tentative requests and conflicts in "Others / Outside agreement".

Let the user review and correct the draft before confirming it as the comparison baseline. Record client approval separately. A voice note used to create V1 supplies the original terms. Compare subsequent notes against that baseline.

## 3. Compare later voice notes (Phase 3)

The reasoning model compares the transcript with the latest approved version, using the confirmed V1 baseline until the first approval. It generates an updated draft and a Git-style comparison. Keep the draft separate until the client approves it.

| Finding | Display and effect |
| --- | --- |
| Addition | Show the proposed clause in green with a + sign. |
| Modification | Show the old wording in red and the replacement in green. |
| Removal | Show the old wording in red with a − sign. Require an explicit removal request. |
| Unchanged | Preserve the original wording. Omission alone changes nothing. |
| Outside agreement | Group unrelated conversation, questions, tentative requests, deferred work and unresolved contradictions under “Others / Outside agreement”. Keep these out of the draft terms. |

An explicit request for new work appears as a proposed addition, even if the old agreement never mentioned it. A price enquiry stays outside the agreement. Link each finding to its transcript excerpt and playable audio. Preserve existing prices and deadlines unless the conversation explicitly proposes a change. Never invent terms.

## 4. Download, share and approve

- Download the agreement as a PDF or share a link to a specific version. Label drafts and approved versions clearly. Keep private recordings and unrelated conversation out of the shared agreement.
- The client can approve the displayed draft with one action. Record the version, time and decision. Opening, sharing or downloading a draft does not count as approval.
- Approval creates a new version and preserves earlier versions. Repeated approval creates only one version. An older draft cannot overwrite a newer approval.
- With no login, the history records approval through a link. It cannot verify who clicked it.

## 5. Ask AI about the conversation or agreement

Answer questions using the relevant recording, transcript, agreement versions and approval history. Cite the evidence beside the answer, with playback for spoken claims. Distinguish what someone said from what was formally approved. If evidence is missing, say what cannot be established.

For “Did the client ever approve Razorpay integration?”, check every approved version and recorded decision. A later removal could hide an earlier approval. Without an agreement, answer from the conversation alone and explain any limits on confirming approval.

## Demo acceptance check

Create the same café agreement from a voice note, a PDF and typed details in separate runs. Verify that each draft includes table booking, mandatory login and email confirmations and excludes online payments. Confirm the baseline, then upload a second note.

> Login hata do, bina account ke booking chahiye. Email ke saath WhatsApp confirmation bhi chahiye. Razorpay ka kitna lagega? Abhi payment add mat karna.

1. The draft replaces mandatory login with guest booking, retains email and adds WhatsApp. The Razorpay enquiry appears under “Others / Outside agreement”. Payments stay excluded.
2. The client can download or share the draft and approve it as V2. V1 remains accessible.
3. Asking about Razorpay returns “The client asked for a price and deferred implementation. No recorded approval includes Razorpay.” Show the clip, transcript excerpt and relevant approval record.
4. Upload a separate casual conversation without any contract. Verify that summary, playback, transcript and questions work independently.

## Build order and limits

1. Test a real uploaded voice note through transcription, summary and playback.
2. Create and review the original agreement from a voice note, PDF or manual input.
3. Compare later notes, generate an updated draft and show the outside-agreement section.
4. Add download, sharing, approval and version history.
5. Verify evidence-backed questions in both modes.

Real-time transcription is optional only after the upload workflow passes and the core features are complete. Skip authentication, accounts, dashboards, pricing calculators, billing and SaaS infrastructure.
