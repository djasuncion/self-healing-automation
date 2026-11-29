# Plan

Source: `docs/SPEC.md`. Application code starts when its status is Approved.

Order: foundation, shop, decisions, repair, engine, replay UI, scorer. These need no n8n. Then preflight, live integration, dev score, freeze, holdout score.

- **n8n boundary:** the engine depends on a small `WorkflowRunner` interface. Tests use a fake that evaluates the same editable fields. Fake results are never recorded as scores or shown as replays.
- **Biggest risk:** unverified n8n behavior (publishing, webhook paths, reaching 4206). Only `src/n8n/` may know about it.
- **Second risk:** the expression parser. Build it test first, before the AI call.
- **Recordings:** the replay UI uses clearly named fixtures in tests only; the public build ships no replay until real recordings exist.
- **Checkpoint after each task:** `npm run verify`, fresh reviewer, pull request, auto-merge.
