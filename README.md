# Self-Healing Automation

Finds, fixes and tests a broken workflow, then asks before deploying. All data is invented.

This is personal practice in using AI and building apps and automations with it. It is non-commercial and not for sale. It may be used in a YouTube video.

**Status:** not scored yet, so there is no replay. It has run on a local n8n, but not since the latest changes. See [docs/REPORT.md](docs/REPORT.md).

## Problem
Automations break quietly and nobody notices until the damage is done.

## Solution
Plain code detects the failure and holds orders. AI names the cause and suggests a small change. Code tests it on a separate copy. A person approves it, with rollback. For refused access, or a write that may or may not have happened, it asks for a person.

**AI suggests the repair. Plain code decides whether it is safe, and a person decides whether it goes live.**

## Tech stack

| Part | Choice |
|---|---|
| Language | TypeScript, Node 24 |
| UI | Next.js static export |
| Engine | Node HTTP server and mock shop services |
| Workflow | n8n, local |
| AI | Claude Code, local, with tools off |
| Tests | Vitest, Playwright |

## Running it

Node 24 or later. `npm ci`, then:

| Command | Needs | Does |
|---|---|---|
| `npm run verify` | Chrome | Lint, typecheck, tests, build, browser tests |
| `npm run score` | nothing | Recalculates marks from recordings. Says "not scored yet" before the first one |
| `npm run preflight` | n8n | Checks the two demo workflows work |
| `npm run test:n8n` | n8n | Six failures, approval and rollback, with scripted AI answers |
| `npm run dev` | n8n, Claude Code | Live page. Open the printed link |
| `npm run score:live -- --set dev` | n8n, Claude Code | Scored run that writes a recording |
| `npm run replays` | a live session | Builds the public replays from what happened on this computer |
| `npm run cleanup` | n8n | Removes only the demo workflows this project created |
| `npm run relay -- <n8n container>` | n8n in Docker Desktop | Starts the relay below. `npm run relay -- down` removes it |

`score:live` needs everything committed. If n8n does not report its version, set `N8N_VERSION`, which the recording then marks as typed by hand.

The n8n commands need `N8N_API_KEY` in the terminal, with rights to read, create, update, publish and delete workflows and to read executions. n8n is expected at `http://localhost:5678` (`N8N_URL` changes it).

If n8n runs in Docker Desktop, it has to reach the shop on this computer. `SHOP_BASE_URL=http://host.docker.internal:4206` is the direct way. On the build computer, Docker Desktop dropped some new connections made that way, so runs failed at random. The relay works around this: it is a small container beside n8n that sends requests on, one at a time, over one connection that it pings when it opens it, and never sends one twice. Run `npm run relay -- <n8n container>`, then set `SHOP_BASE_URL=http://sha-demo-relay:4206`. It creates the `sha-demo-net` network and connects the n8n container to it without restarting it.

The project creates two workflows named `[SHA-DEMO] ...` and refuses to read or change any other.

## Versioning policy
[Semantic Versioning](https://semver.org/), with changes in [CHANGELOG.md](CHANGELOG.md).

## Project Guidelines for AI Contributors
Follow [AGENTS.md](AGENTS.md). The approved scope is [docs/SPEC.md](docs/SPEC.md). Primary goal: break it on purpose and watch it recover, or refuse and ask for a person. Never open `eval/holdout/`.
