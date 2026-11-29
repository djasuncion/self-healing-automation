# Report

## Result

**Not finished.** There is **no score**, no recorded run and no replay. The workflow ran on a local n8n in an earlier session. It has not run there since the relay was changed, because n8n rejected the API key in this session's terminal (see Blocked or skipped).

The idea: an invented shop's order workflow is broken on purpose. Plain code detects it and holds orders. AI suggests a small change. Code tests it. A person approves it, or the system refuses and asks for a person.

## Scores (command, date, output)

2026-11-29, on the code of commit `d0d5a4e` on branch `fix/n8n-missing-values` (later commits on that branch change only documents):

| Command | Result |
|---|---|
| `npm run verify` | exit 0: lint, typecheck, unit tests, static build, 28 browser tests |
| `npx vitest run` | 361 unit tests passed |
| `npm run score` | exit 0, output `dev: not scored yet` and `holdout: not scored yet` |

`score` exits 0 before the first recording, as the spec says. **That is not a pass.** No pass mark has been measured.

One real Claude call was made on dev case 1 as a smoke check, using the test stand-in instead of n8n. Its repair passed the tests. It was repeated after the code that reads Claude's reply changed. It is not a score or a success rate.

## What the tests show, and what they do not

The unit and browser tests use a **fake runner** that evaluates the same editable fields without n8n. With scripted AI answers, they show that the gate, policy, patch limits, approval, rollback and scorer behave as written. They say nothing about how well the AI diagnoses, or how n8n behaves.

The n8n client, workflow definition and runner are tested with a fake API and real local HTTP, and the scored-run guard and replay export have unit tests. **No automated test runs `preflight`, `cleanup`, `score:live` (which will run the one-time holdout) or the `replays` command, and `verify` does not run the n8n setup code** (only the live tests do). No test runs `npm run dev`, and there is no record of anyone running it. The live view has browser tests of approval, rejection, rollback warnings, resolving and focus against a stand-in engine. The real engine behind it is untested in a browser. Its "Rollback not confirmed" warning is lost if the page is reloaded. n8n-mcp's offline validator accepted an earlier version of the generated workflow (12 nodes, 11 connections, 10 expressions, 0 errors). It does not run the workflow.

## Live n8n

**From an earlier session on 2026-11-29. No log of it was kept, and it was not rerun for this report.** It used a separate demo n8n (image 2.32.7) in Docker Desktop.

- n8n turned a missing number into 0 and ran green on failure 1. Each number the workflow reads now fails its step instead.
- Docker Desktop dropped some new connections from the container to this computer: 14 and 3 of 1,500.
- Through a relay container: 0 of 6,000 dropped, then 5 rounds of the live tests with 0 unexpected aborts in 770 runs.

The relay then became `npm run relay`, which fixed two faults: it could forward a write after n8n had given up on it, and one broken reply could block every later request. So the figures above are for the old script.

**This session, 2026-11-29, commit `d0d5a4e`:** a temporary script (not in the repo) sent 6,000 requests from inside the n8n container through the new relay to a stand-in server on this computer, pausing 7 seconds after every 500. Output: `{"ok":6000,"bad":0,"slow":0}` and `{"received":6000,"duplicates":0}`. This tests the connection only, not the workflow.

Rules were removed one at a time to confirm that a test then fails. On 2026-11-29 this was done for 33 rules in the gate, detector, policy, patch limits and expression parser: 32 made a test fail. The one that did not (unknown names in expressions) now has tests, and a rerun failed all 33. Selected approval, server and scorer rules were checked the same way. The scripts were temporary and are not in the repo, and the list of rules was chosen by the builder.

## Reviews and what they caught

A fresh subagent reviewed each part before it merged. Serious problems found and fixed before merging:

- **Expressions:** names such as `length` would have meant one thing in tests and another in n8n.
- **Engine and scorer:** orders could be lost, a candidate could stay live without approval, a crash could run an order twice, the scorer accepted some edited recordings and rejected one honest case, and four tests passed with their rule removed.
- **Page:** the replay showed approval and rollback results that no run had recorded, some ticket text was false, and keyboard focus was lost.
- **n8n:** a web page could crash the engine, the live hash missed changes that alter behaviour, a rejected run could replay as approved, and the one-time holdout could have been run twice or used up by a usage limit.

The first review of the foundation returned its report late. It found no serious issues.

## Holdout

A subagent of this build wrote `eval/holdout/` from the spec only, in its own worktree, and a second one checked all six files against the spec (6 of 6 passed). The builder has not opened them. The repo is public, so this is a rule and not a lock. Both subagents and the product's AI are Claude models.

The owner's approval allowed sending holdout inputs to Claude once. That permission is not used: the AI sees only what a run produced.

## Success criteria

| # | Criterion | State |
|---|---|---|
| 1 | Six failures from the UI | Live tests ran them through the engine in an earlier session. Not tried from the page |
| 2 | Silent failure: green run, wrong total, no invoice | Fake runner. A live test covers it; not rerun on this code |
| 3 | No order written twice or lost | Unit tests. Integration tests not rerun on this code |
| 4 | Approval, stale approval, rollback to the same hash | Unit tests. Live tests not rerun on this code |
| 5 | Client refuses IDs it did not create | Met, with a fake API |
| 6 | Suite edits, patches outside the allowlist and planted instructions rejected | Met, by test |
| 7 | `verify` passes and `score` meets every mark | `verify` passes. Not scored |
| 8 | Replay from a static build, desktop and 375px | Player tested with test fixtures. The shipped replay list is empty |
| 9 | Report, README | This report. Numbers to follow |

## Misses and false alarms

None measured. No scored run has happened.

## Blocked or skipped

- **The "conflicting evidence" refusal is narrow.** Besides a write for another order, code cross-checks the AI's cause only against a retired-address reply and the two unsafe causes. For the other causes it relies on the AI's own confidence, or its refusal. The tests and the approval step still apply to every repair.
- **The API key was rejected.** On 2026-11-29 `npm run preflight` reached the demo n8n and stopped at `n8n GET /workflows/<id> answered 401`. A new key is the owner's step. So `preflight` and `test:n8n` have not passed on this code, and `score:live`, recordings, replays and the live browser pass have not run.
- **A missing item code may behave differently live.** Only numbers fail their step when missing. If a renamed `sku` reaches live n8n as empty, the run should fail one step later, at Get price, where the fake runner fails at Normalise order. The run still fails, but the AI would see a different step. A reviewer inferred this from the code; it has not been run. Check it on dev before freezing.
- **n8n version:** it does not report one to preflight, so `score:live` needs `N8N_VERSION` typed by hand.
- **Unverified about Claude:** how the command-line tool reports a usage limit. Unknown errors are treated as outages, so a case can be resumed and the interruption is recorded.
- Test fixtures stand in for recordings in browser tests. They are never shipped.

## What a person should check

1. **The look.** The builder checked screenshots of the page with test fixtures at desktop and 375px. No person has judged it.
2. **Screen reader and keyboard** use on a real browser. Keyboard use of the replay is tested, and parts of the live view with a stand-in engine.
3. **The hidden cases**, if you want an independent view: open them only after the holdout run.
4. **Vercel:** its Hobby terms say "personal or non-commercial use". Confirm that this project's use (personal practice, not for sale, possibly shown in a YouTube video) is allowed, then import the repo with no environment variables.
5. **Live pass:** approve and roll back by hand. Only a person's approvals appear as approved in replays.

## Limits

Six cases per set is a small sample. A result, once there is one, will not be a general success rate. The shop, its orders and its failures are invented, and the failure types were known when the workflow's editable fields were chosen.
