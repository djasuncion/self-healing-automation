# Tasks

## Blocked on owner
- [x] Set `Status: Approved` in `docs/SPEC.md`
- [ ] Start n8n and set `N8N_API_KEY` (needed for tasks 11 to 14)

## Without n8n
- [x] 1. Foundation: package.json, lockfile, `verify`, `score` ("not scored yet"). Branch from `docs/spec`. Check: CI passes
- [x] 2. Shop: services, calculator, six injections, dev cases. Check: unit tests for rounding and each injection
- [x] 3. Holdout written by one subagent and checked by a second (PR 8)
- [x] 4. Detector, gate, breaker, policy. Check: each rule has a test that fails when it is removed
- [x] 5. Patch schema, expression parser, allowlist, hashes. Check: hostile patches rejected
- [x] 6. AI call and candidate test runner. Check: planted instructions and edited suite rejected
- [x] 7. Engine: incidents, approval, rollback, with fake runner. Check: stale approval refused
- [x] 8. Scorer. Check: missing, edited and forged recordings fail
- [x] 9. UI and replay player

## With n8n
- [x] 10. Code merged, preflight not run: n8n client, workflow definition, preflight, cleanup. Check: foreign IDs refused
- [ ] 11. Run preflight, then the live integration tests (written, not run)
- [ ] 12. Dev score, freeze, holdout score once
- [ ] 13. Real recordings in the replay, live browser pass. The browser test that expects an empty shipped list must then check the recorded runs instead (log it in DECISIONS)
- [ ] 14. After scoring: update REPORT, README, CHANGELOG with the results
- [ ] UI minors from review: warn when a restore or rollback is unconfirmed; show an error if replays.json fails to load; announce stamp changes and manage focus in the live view; word "did not go live" correctly when no repair was proposed.
