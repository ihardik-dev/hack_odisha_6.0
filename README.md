# ScopeDiff

A HackOdisha 6.0 project that turns Hinglish client voice notes into reviewable scope changes. Freelancers compare requests against the approved brief, attach source audio, and send a proposal for client approval.

## Run the voice API

From the repository root in PowerShell, use Python 3.14 and set up the local environment once.

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
if (!(Test-Path .env)) { Copy-Item .env.example .env }
```

Set `GNANI_API_KEY` and `ADAPTION_API_KEY` in `.env`. Start the server with the command below.

```powershell
.\.venv\Scripts\python -m uvicorn api.main:app --reload
```

Open [Swagger](http://127.0.0.1:8000/docs), expand **POST /api/analyze**, click **Try it out**, select a short voice note and click **Execute**. The response includes the transcript, English translation, summary, decisions, action items, questions and unresolved points.

- Upload up to 10 MB and five minutes. FFmpeg converts the audio to mono WAV for Gnani. Adaption receives the transcript for Qwen analysis.
- Select `transliterate` for Latin letters or `codemix` for Hindi script mixed with English. The API splits longer notes at quiet points into clips of up to 30 seconds. Use `timed=true` for Gnani batch processing in codemix mode with timestamps, which can take several minutes.
- Use **POST /api/transcribe** for audio alone or **POST /api/summarize** with a JSON body such as `{"transcript":"Kal milte hain."}` for text alone.
- Run offline checks with `.\.venv\Scripts\python -m unittest discover -s tests`.

## Create and review an agreement

In Swagger, open **POST /api/contracts/create**. Fill exactly one field and leave the others empty.

| Field | Input |
| --- | --- |
| `file` | Upload a voice note or a searchable PDF up to 10 MB. |
| `note_id` | Reuse the full transcript and audio returned by a previous analysis or transcription in this session. |
| `text` | Type the original specifications, including any exclusions, budget and deadline. |

Use **POST /api/contracts/extract** for a PDF preview with page numbers. Locked or scanned documents may require manual entry. The PDF limit is 100 pages and 60,000 extracted characters. For JSON input, **POST /api/contracts/structure** accepts `{"text":"Table booking is included. Online payments are excluded."}`.

1. Check the draft's `terms` and `outside_agreement`. Match each item's `source_ids` to `source.passages`. Replay a recording at `GET /api/notes/{note_id}/audio`.
2. Use **PATCH /api/contracts/{agreement_id}** with the returned `id` and current `revision`. The Swagger example edits R1. Omit a term's ID to add it or put an existing ID in `remove` to delete it. Use kind `outside` to set an item aside.
3. Send the latest revision, for example `{"revision":2}`, to **POST /api/contracts/{agreement_id}/confirm** to freeze V1. Client approval is a separate later step. Reload with **GET /api/contracts/{agreement_id}**.

Run a single server process. It holds the 20 most recent sources, their drafts and any normalized recordings in memory. Older entries expire on eviction. Restarts and development reloads clear all records. Treat IDs as private because anyone with the ID can access the associated record.

## Compare a later voice note

1. After confirming V1, open **POST /api/contracts/{agreement_id}/compare**. Supply either a new audio file or a saved `note_id`. To use timed evidence, first transcribe with `timed=true` and reuse that ID.
2. **GET /api/contracts/{agreement_id}/diff** returns the current comparison. Each row has a stable ID, operation, before and after terms, and review state. Match row and outside-item `source_ids` to `note.passages`. Use `audio_url` to replay the note. Original term citations refer to the baseline.
3. **PATCH /api/contracts/{agreement_id}/diff** accepts the current comparison revision and a list of decisions. For example, if R2 is modified and R7 is added, send the following body.

```json
{
  "revision": 1,
  "changes": [
    {"id": "R2", "action": "edit", "text": "Guests may book without an account."},
    {"id": "R7", "action": "dismiss"}
  ]
}
```

Use `accept` to keep a proposal as written. Editing accepts the revised wording and can correct the proposed `kind`. Dismissal restores the previous clause or drops the addition. A rejected batch of edits leaves every row intact.

4. **GET /api/contracts/{agreement_id}/draft** previews V2. It includes pending and accepted changes. Changing an exclusion requires explicit acceptance or editing. Questions, unresolved conflicts and unrelated remarks stay in `outside_agreement` on the diff. V1 remains the baseline.

There is one active comparison per agreement. Reusing the same note ID reopens it. To replace it with a different note, pass the current diff revision as `replace_revision`. Each comparison starts from V1. If inference fails after transcription, retry with the returned `detail.note_id`.

## Planned layout

- `web/` — React, TypeScript, and Vite
- `api/` — FastAPI, Gnani speech-to-text and extraction, and Neon PostgreSQL
- `fixtures/` — Synthetic café demo data
