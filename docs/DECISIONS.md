# Decisions

One line each, newest last: `YYYY-MM-DD: decision. Why.`
- 2026-11-29: Owner chose Next.js on Vercel, the order workflow, a separate session for holdout, and the repair ticket style. The Vercel terms question stays open in the spec.
- 2026-11-29: Holdout is written by a fresh subagent and checked by a second one. Shared rules, "Settled by the owner".
- 2026-11-29: Vercel terms and deployment are owner steps after the build and do not hold it up. Shared rules.
- 2026-11-29: Pass marks stay as drafted. Recommended option, shared rules.
- 2026-11-29: Status stays Draft. The coordinator relayed a go-ahead, but the shared rules do not let it approve a spec and the owner was asked directly.
- 2026-11-29: the owner approved docs/SPEC.md with the recommended options, by running the approval script themselves. For the final score only, once code and prompts are frozen, holdout input files may be sent to Claude once, never the expected answers, with no tuning afterward.
- 2026-11-29: The holdout input permission above is not used. The AI sees only what a run produced, as SPEC.md says.
- 2026-11-29: TypeScript 6.0, not 7, because typescript-eslint 8.74 supports versions below 6.1.
- 2026-11-29: On Windows the Claude program is resolved behind its .cmd shim so no shell is needed.
- 2026-11-29: The first reviewer of the foundation returned no report. Not counted as a review; a fresh one covers tasks 1 to 6.
- 2026-11-29: The code-built new test also runs with other prices and another discount. Check orders share one discount, so a hardcoded value would otherwise pass. Stricter than the spec, no mark changed.
- 2026-11-29: Review of the engine and scorer found seven serious problems. All fixed. They ship as one pull request because the fixes span both.
- 2026-11-29: The first foundation review and its report arrived late: approved, no serious issues. This supersedes the "returned no report" line above.
- 2026-11-29: The owner set the purpose as personal practice, non-commercial and not for sale, possibly shown on YouTube (shared rules, showcase commit 77cb8e9, relayed by the coordinator). In SPEC.md the audience sentence and the Vercel open question were reworded, and one line in BRIEF.md. No requirement, test, mark or limit changed. Vercel terms stay an owner check.
- 2026-11-29: Live n8n turned a missing number into 0 and ran green (failure 1). Each number the workflow reads now fails the step if missing or not a number, which is what SPEC.md and the stand-in runner expect. The live tests and preflight now check n8n's own result. No test, mark or limit weakened.
- 2026-11-29: Docker Desktop on this PC dropped some new container-to-PC connections (14 and 3 of 1,500). Closing each connection, and holding them open on the shop only, did not fix live runs. Through a relay container (docs/docker-relay.js.txt, SHOP_BASE_URL=http://sha-demo-relay:4206): 0 of 6,000, then 5 live test rounds with 0 unexpected aborts in 770 runs. Not yet reviewed or turned into a repo command.
- 2026-11-29: The relay is now `npm run relay` (src/n8n/relay-server.mjs), replacing docs/docker-relay.js.txt. Moving it fixed two faults in that script: a request n8n had given up on while queued was still forwarded, and a reply that broke off partway blocked every later request. Each has a test. The 770 runs above used the old script.
