# Report

## Result

**Not finished.** The parts that could be built without a running n8n are merged, apart from the minor page fixes listed under "Blocked or skipped". Nothing has run against a live n8n, so there is **no score**, no recorded run and no replay.

The idea: an invented shop's order workflow is broken on purpose. Plain code detects it and holds orders. AI suggests a small change. Code tests it. A person approves it, or the system refuses and asks for a person.

## Scores (command, date, output)

2026-11-29, on `main` at `10bc2d3` (the commit that adds this report also adds three expression tests):

| Command | Result |
|---|---|
| `npm run verify` | exit 0: lint, typecheck, 341 unit tests, static build, 14 browser tests |
| `npm run score` | exit 0, output `dev: not scored yet` and `holdout: not scored yet` |

`score` exits 0 before the first recording, as the spec says. **That is not a pass.** No pass mark has been measured.

One real Claude call was made on dev case 1 as a smoke check, using the test stand-in instead of n8n. Its repair passed the tests. It was repeated after the code that reads Claude's reply changed. It is not a score or a success rate.

## What the tests show, and what they do not

The unit and browser tests use a **fake runner** that evaluates the same editable fields without n8n. With scripted AI answers, they show that the gate, policy, patch limits, approval, rollback and scorer behave as written. They say nothing about how well the AI diagnoses, or how n8n behaves.

The n8n client, workflow definition and runner are tested with a fake API and real local HTTP, and the scored-run guard and replay export have unit tests. **No test runs `preflight`, `cleanup`, the n8n setup code, `score:live` (which will run the one-time holdout) or the `replays` command.** The live view of the page and `npm run dev` have never run and have no automated test: the browser tests cover the replay only. n8n-mcp's offline validator accepted the generated workflow (12 nodes, 11 connections, 10 expressions, 0 errors). It does not run the workflow.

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
| 1 | Six failures from the UI | Written, never run. The live view has no automated test |
| 2 | Silent failure: green run, wrong total, no invoice | Shown with the fake runner only |
| 3 | No order written twice or lost | Unit tests only. Integration tests written, not run |
| 4 | Approval, stale approval, rollback to the same hash | Unit tests only. Not run on n8n |
| 5 | Client refuses IDs it did not create | Met, with a fake API |
| 6 | Suite edits, patches outside the allowlist and planted instructions rejected | Met, by test |
| 7 | `verify` passes and `score` meets every mark | `verify` passes. Not scored |
| 8 | Replay from a static build, desktop and 375px | Player tested with test fixtures. The shipped replay list is empty |
| 9 | Report, README | This report. Numbers to follow |

## Misses and false alarms

None measured. No scored run has happened.

## Blocked or skipped

- **The "conflicting evidence" refusal is narrow.** Besides a write for another order, code cross-checks the AI's cause only against a retired-address reply and the two unsafe causes. For the other causes it relies on the AI's own confidence, or its refusal. The tests and the approval step still apply to every repair.
- **n8n was not running** at any point during the build, so `preflight`, `test:n8n`, `score:live`, recordings, replays and the live browser pass have not run.
- **Unverified about n8n:** its version; API permissions; publishing a new version changing what the webhook runs; the node settings behaving like the fake runner (above all, how a missing field behaves); whether n8n adds settings when reading a workflow back, which would change the hash; and whether it can reach port 4206.
- **Unverified about Claude:** how the command-line tool reports a usage limit. Unknown errors are treated as outages, so a case can be resumed and the interruption is recorded.
- **Page, minor:** no lasting warning when a rollback is unconfirmed; a replay file that fails to load shows "Loading"; the live view does not announce stamp changes or manage focus; "This repair did not go live" also shows when no repair was proposed.
- Test fixtures stand in for recordings in browser tests. They are never shipped.

## What a person should check

1. **The look.** The builder checked screenshots of the page with test fixtures at desktop and 375px. No person has judged it.
2. **Screen reader and keyboard** use on a real browser. Keyboard use of the replay is tested; the live view is not.
3. **The hidden cases**, if you want an independent view: open them only after the holdout run.
4. **Vercel:** its Hobby terms say "personal or non-commercial use". Confirm that a client-winning portfolio is allowed, then import the repo with no environment variables.
5. **Live pass:** approve and roll back by hand. Only a person's approvals appear as approved in replays.

## Limits

Six cases per set is a small sample. A result, once there is one, will not be a general success rate. The shop, its orders and its failures are invented, and the failure types were known when the workflow's editable fields were chosen.
