# Tasks

## Blocked on owner
- [x] Set `Status: Approved` in `docs/SPEC.md`
- [ ] Start n8n and set `N8N_API_KEY` (only needed from task 10)

## Without n8n
- [x] 1. Foundation: package.json, lockfile, `verify`, `score` ("not scored yet"). Branch from `docs/spec`. Check: CI passes
- [x] 2. Shop: services, calculator, six injections, dev cases. Check: unit tests for rounding and each injection
- [ ] 3. Holdout by fresh subagent, checked by a second one. Check: file names and counts only
- [x] 4. Detector, gate, breaker, policy. Check: each rule has a test that fails when it is removed
- [x] 5. Patch schema, expression parser, allowlist, hashes. Check: hostile patches rejected
- [x] 6. AI call and candidate test runner. Check: planted instructions and edited suite rejected
- [x] 7. Engine: incidents, approval, rollback, with fake runner. Check: stale approval refused
- [x] 8. Scorer. Check: missing, edited and forged recordings fail
- [ ] 9. UI and replay player. Check: browser tests, 375px, no console errors

## With n8n
- [ ] 10. Deploy `print()` output, never the raw text, and URL-encode the sku. n8n runner must return evidence, never throw, when n8n is unreachable. n8n client, workflow definition, preflight, cleanup. Check: foreign IDs refused
- [ ] 11. Live integration tests for all six failures
- [ ] 12. Dev score, freeze, holdout score once
- [ ] 13. Real recordings in the replay, live browser pass
- [ ] 14. REPORT, README, CHANGELOG
