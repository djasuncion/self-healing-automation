# Self-Healing Automation: brief

Input for `/spec`. Demand and competitors have not been researched.

## Wow moment
Break it on purpose and watch it recover, or refuse and ask for a person.

## V1
- One n8n workflow, as a test copy on the local n8n. Never touch existing workflows.
- 6 failures, including 2 it must not fix alone and one that raises no error.
- Plain code detects the failure and stops unsafe runs.
- A fix must pass the original tests and a new test for that failure. The AI cannot edit the original tests.
- A person approves before it goes live in the product, with rollback.

## Score
Per failure: detected, right cause, fixed, escalated, wrong fix.

## Limits
- Needs the local n8n running, which a person starts before the run.
- Public demo is a replay.

## Cost
$0 beyond the existing Claude plan and PC. Nothing runs unless it is started.

## Finished means
Working demo, case study (`docs/REPORT.md`) with scores and misses.

## To decide in the spec
- Tech stack, and where the public demo is hosted (check that the host's terms allow portfolio use)
- Pass marks for the score
- Who creates `eval/holdout/`, so the builder does not tune on it
- Visual style
