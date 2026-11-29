# Changelog

Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added
- Project folders, rules and brief.
- Draft V1 spec in `docs/SPEC.md`.
- Project foundation: checks, static build and score command.
- Mock shop, order calculator, six failure injections and dev cases.
- Gate, detector, escalation policy, expression parser and patch allowlist.
- AI diagnosis checks, Claude call and candidate tests.
- Engine with incidents, held orders, approval, rollback and a local-only server.
- Scorer that recalculates every mark from raw recordings.
- Repair ticket page and replay player.
- n8n client, workflow, runner, preflight, cleanup, live scoring, integration tests and replay export (not yet run against n8n).
- Hidden holdout cases and report.
- `npm run relay`, for n8n in Docker Desktop.

### Fixed
- A missing number now fails the n8n step instead of running green with 0.
- The shop keeps n8n's connections open.
