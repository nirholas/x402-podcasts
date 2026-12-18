# AGENTS.md

Operating notes for AI coding agents working in this repository. Everything here is read from the files in the tree; update it when the facts change.

## What this repository is

A TypeScript Express service that sells Podcast Index search and episode lookup for $0.002 per call behind an x402 paywall (USDC on Base or Solana). Without `PODCAST_INDEX_KEY` and `PODCAST_INDEX_SECRET` it serves three fixture shows labelled `source: "fixture"`.

- Source: https://github.com/nirholas/x402-podcasts
- Site: https://nirholas.github.io/x402-podcasts/ (GitHub Pages, legacy build from `/docs` on `main`)
- License: Apache-2.0 (see `LICENSE`)

## Layout

- `src/server.ts`: Express app: free routes (`/`, `/health`, `/skill.md`, `/.well-known/x402`, `/openapi.json`), paywall mount, `GET /search` and `GET /episode/:id` handlers, error mapping
- `src/payments.ts`: x402 v2 paywall: both rails, 402 challenge, facilitator verify, then settle after the route handler answers below 400
- `src/x402.ts`: x402 v2 protocol layer shared across the suite (headers, CAIP-2 networks, env defaults, facilitator client); do not edit it per repo
- `src/podcastindex.ts`: Podcast Index client (SHA-1 header auth), response mapping, fixture shows and episodes, `source` mode
- `src/schemas.ts`: Input and output schemas used for the discovery manifest and OpenAPI
- `public/`: Files the app serves: index.html, openapi.json, `.well-known/x402`, favicon, og.png
- `docs/`: GitHub Pages site (legacy build from `/docs` on `main`, `.nojekyll`): index.html, tutorial.md, api.md, agents.md, sitemap.xml, llms.txt
- `examples/`: `agent-client.ts` (paid flow), `curl.md`, `mcp-tool.md`
- `plugins/x402-podcasts/`: Claude Code plugin skill
- `skill.md, openapi.json`: Agent-facing contract at the repo root

## Commands

Node ^22.20.0 || >=24.5.0. Install with `npm install` (the lockfile is `package-lock.json`).

| Task | Command |
|---|---|
| dev | `npm run dev` |
| build | `npm run build` |
| start | `npm start` |
| client | `npm run client` |

There is no test suite. `npm run build` type-checks with `tsc`; `npm run client` runs the paid flow against a running server (needs `PRIVATE_KEY`).

## Rules

- The paywall verifies the payment, runs the route handler, and settles only if the handler answered below 400. 400, 404, 502 and 504 responses on a paid request are not charged. The `receipt` in the 200 body has no transaction hash; the hash is in the `PAYMENT-RESPONSE` header.
- Both rails default to test networks: Base Sepolia and Solana Devnet. Solana follows `NETWORK` unless `SOLANA_NETWORK` is set, so `NETWORK=base` puts both rails on mainnet. Networks are CAIP-2 ids on the wire.
- Fixture mode returns every fixture show when a query matches none. Keep `source` in every response.
- GitHub Pages serves `docs/*.md` raw (`.nojekyll`), so link them with the `.md` extension.
- Keep `README.md`, `skill.md`, `openapi.json`, `public/.well-known/x402` and `docs/` in step with `src/` when prices, routes, fields or networks change.
- Do not create or edit anything under `.github/workflows/`.
- Never commit `.env`, keys or a real `SIGNING_SECRET`. Security issues go through `SECURITY.md`, never a public issue.
- No TODO comments, stubs or placeholder data. Commit messages describe the change.
