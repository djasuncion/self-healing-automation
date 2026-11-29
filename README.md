# Self-Healing Automation

Finds, fixes and tests a broken workflow, then asks before deploying.

**Status:** planning, nothing built yet.

## Problem
Automations break quietly and nobody notices until the damage is done.

## Solution
Detect the failure in code, let AI diagnose and propose a fix, require tests to pass, and wait for a person.

## Tech stack

| Part | Choice |
|---|---|
| All | Not chosen yet, decided in `docs/SPEC.md` |

## Versioning policy
[Semantic Versioning](https://semver.org/), with changes in [CHANGELOG.md](CHANGELOG.md).

## Project Guidelines for AI Contributors
Follow [AGENTS.md](AGENTS.md). Scope and architecture limits are in [docs/BRIEF.md](docs/BRIEF.md). Primary goal: Break it on purpose and watch it recover, or refuse and ask for a person.
