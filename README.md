# x402-podcasts

x402-podcasts is a TypeScript Express service that searches the Podcast Index for shows and returns each show's newest episode, and resolves a single episode to its audio (enclosure) and transcript URLs, charging $0.002 per call in USDC over x402 (HTTP 402) on Base or Solana. It is a demo with a keyed upstream: it serves a three-show fixture set unless you supply free Podcast Index credentials.

`GET /search?q=` returns matching shows (title, author, description, feed URL, artwork, categories, episode count, language, whether the feed has a Podcasting 2.0 value block), each with its latest episode. `GET /episode/:id` returns one episode: `enclosureUrl`, type and byte length, duration, season and episode numbers, transcripts, GUID.

**Fixtures by default.** With no `PODCAST_INDEX_KEY` and `PODCAST_INDEX_SECRET` the server returns three hard-coded shows (Podcasting 2.0, Linux Unplugged, The Changelog) with one episode each, labelled `source: "fixture"` in every response and on `GET /` and `GET /health`. A query that matches none of them returns all three rather than an empty list. The three shows are real podcasts, but their episode records are samples written for the demo, and one fixture audio URL is a truncated stub, so do not treat fixture audio or transcript links as playable. With both variables set, every call goes to the live [Podcast Index API](https://podcastindex.org) and responses say `source: "podcastindex-live"`.

## Install and run

Needs Node `^22.20.0 || >=24.5.0`.

```bash
git clone https://github.com/nirholas/x402-podcasts && cd x402-podcasts
npm install
cp .env.example .env     # optional, every value has a default
npm run dev              # http://localhost:4028
```

Without a payment header you get the `402` challenge listing both rails (in the `PAYMENT-REQUIRED` header, base64, and as the JSON body):

```bash
curl -i 'http://localhost:4028/search?q=podcasting%202.0'
```

The paid flow from a Base Sepolia wallet holding test USDC ([faucet](https://faucet.circle.com)):

```bash
PRIVATE_KEY=0x... Q="podcasting 2.0" npm run client
```

## Payment requirements

Both paid routes cost `$0.002` (2000 atomic USDC). The service speaks x402 v2. An unpaid request gets `402` with the `PaymentRequired` object (`x402Version: 2`) in the `PAYMENT-REQUIRED` header and as the body: scheme `exact`, `maxTimeoutSeconds: 120`, one `accepts` entry per rail with CAIP-2 network ids, and the route's input and output schemas in `extensions.bazaar`. The buyer retries with `PAYMENT-SIGNATURE` and gets the facilitator's settlement in `PAYMENT-RESPONSE`. A v1 `PAYMENT-SIGNATURE` header is refused with a 402 that says to upgrade. Read from `src/payments.ts` and `src/x402.ts`:

| Rail | Network (default) | Facilitator (default) | Override |
|---|---|---|---|
| EVM | Base Sepolia, `eip155:84532` (testnet) | `https://x402.org/facilitator` | `NETWORK=base`, `FACILITATOR_URL` |
| Solana | Solana Devnet, `solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1` (testnet) | the same facilitator | `SOLANA_NETWORK`, `FACILITATOR_URL` |

Both rails default to test networks. Solana follows `NETWORK` unless `SOLANA_NETWORK` is set: Solana Devnet next to Base Sepolia, Solana mainnet next to Base (`NETWORK=base`). One facilitator settles both rails: `https://x402.org/facilitator` on testnets, `https://facilitator.payai.network` on mainnet (free, no key); a rail the facilitator does not settle is left out of the 402 at startup. `payTo` defaults to the x402 Suite's public receive addresses (`PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS`). The Solana fee payer comes from the facilitator's `/supported` list, so a payer needs USDC but no SOL. The paid routes are mounted after the free ones. A paid request is verified, the route runs, and the payment settles only if the route answered below 400.

## API

| Route | Price | What you get back |
|---|---|---|
| `GET /search?q=&max=` | $0.002 | Shows plus newest episode each, with a `receipt` (rail, network, payer, amount) |
| `GET /episode/:id` | $0.002 | One episode with audio and transcript URLs, with a `receipt` |
| `GET /` | free | Service card: rails, data source, fixture episode ids |
| `GET /health` | free | `{ok, uptime, source}` |
| `GET /skill.md`, `GET /.well-known/x402`, `GET /openapi.json` | free | Agent skill file, discovery manifest, OpenAPI spec |

`q` is required and at most 200 characters. `max` defaults to 5 and is clamped to 1 to 20; a non-numeric `max` is a 400. `:id` must be a positive integer (the `episodeId` from a search result). Field reference: [docs/api.md](docs/api.md), [skill.md](skill.md), [openapi.json](openapi.json).

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `4028` | Listen port |
| `PAY_TO_ADDRESS`, `SOLANA_PAY_TO_ADDRESS` | Suite public receive addresses | Where fees are paid |
| `NETWORK`, `SOLANA_NETWORK` | `base-sepolia`; Solana follows `NETWORK` (Devnet) | Payment networks (v1 names or CAIP-2 ids) |
| `FACILITATOR_URL` | x402.org on testnets, PayAI on mainnet | Facilitator for both rails |
| `PODCAST_INDEX_KEY`, `PODCAST_INDEX_SECRET` | unset (fixtures) | Both required for live data |
| `PUBLIC_BASE_URL` | request host | Base of `resource.url` in the 402 |

## FAQ

### What is x402-podcasts?

A pay-per-call HTTP service for podcast lookup. An agent searches for shows on a topic, gets each show's newest episode, then resolves one episode to its audio file and any transcript files, paying $0.002 per call in USDC. The buyer needs no account and no Podcast Index key.

### Is the data real?

Only with Podcast Index credentials on the server. Without them every response is a fixture, and the `source` field says so. The live upstream is the Podcast Index, an independent open catalogue; keys are free from its signup page. Never present a `fixture` response as a real search result.

### What does a search return, and how many upstream calls does it make?

Up to `max` shows (default 5, ceiling 20), each with its newest episode. In live mode that is one `search/byterm` call plus one `episodes/byfeedid` call per show. If a per-show episode lookup fails, that show is still returned with `latestEpisode: null`; the search answered 200, so you are charged.

### Why would I want the transcript URL?

Feeds that publish Podcasting 2.0 transcripts expose them in `transcripts[]` (url and type). Reading a transcript file is far smaller than downloading and transcribing the audio, so use it when it is present. Many episodes have none.

### Which networks do I pay on, and which are real money?

USDC on Base or Solana. Both default to test networks (Base Sepolia and Solana Devnet), so an unmodified server takes test USDC only. `NETWORK=base` moves both rails to mainnet, which is real money. The default `payTo` addresses belong to the suite, not to you, so set your own before charging anyone.

### Am I charged when a request is rejected?

No. A paid request is verified first, then the route runs, and the payment settles only if the route answered below 400. An empty or over-long `q`, a non-numeric `max`, a non-integer episode id (`400`), an unknown episode (`404 EPISODE_NOT_FOUND`) and any upstream failure (`502`, `504`) settle nothing, and that response carries no `PAYMENT-RESPONSE`. If settlement itself fails you get a `402` instead of the result.

### Why does Podcast Index auth use SHA-1?

The Podcast Index API defines `Authorization` as SHA-1 of key, secret and a timestamp, so the client has to send it. The secret stays on the server and requests go over HTTPS.

### Does it have a test suite?

No. `npm run build` type-checks with `tsc`, and `npm run client` runs the paid search-then-episode flow against a local server.

## More

Agent-facing docs: [skill.md](skill.md), `GET /.well-known/x402` on a running server, [examples/mcp-tool.md](examples/mcp-tool.md), [examples/curl.md](examples/curl.md). Docs site: [nirholas.github.io/x402-podcasts](https://nirholas.github.io/x402-podcasts/) ([tutorial](https://nirholas.github.io/x402-podcasts/tutorial.md), [API](https://nirholas.github.io/x402-podcasts/api.md), [agents](https://nirholas.github.io/x402-podcasts/agents.md)). Part of the [x402 Suite](https://github.com/nirholas/x402-suite). Contact: nichxbt@gmail.com.

## License

[Apache-2.0](LICENSE)

## Star History

[![Star History Chart](https://api.star-history.com/svg?repos=nirholas/x402-podcasts&type=Date)](https://www.star-history.com/#nirholas/x402-podcasts&Date)

<!-- three.ws:growth -->
## Support the project

If x402-podcasts saves you time, **[star it on GitHub](https://github.com/nirholas/x402-podcasts)**. Stars are how other developers and AI agents find the repositories worth trusting, and they cost you one click.

Know someone who would use it? [Post on X](https://twitter.com/intent/tweet?text=x402-podcasts%3A%20Podcast%20search%20and%20episode%20intel%20over%20the%20Podcast%20Index%20API%2C%20per%20query&url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-podcasts) · [Share on Bluesky](https://bsky.app/intent/compose?text=x402-podcasts%3A%20Podcast%20search%20and%20episode%20intel%20over%20the%20Podcast%20Index%20API%2C%20per%20query%20https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-podcasts) · [Share on LinkedIn](https://www.linkedin.com/sharing/share-offsite/?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-podcasts) · [Submit to Hacker News](https://news.ycombinator.com/submitlink?u=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-podcasts&t=x402-podcasts%3A%20Podcast%20search%20and%20episode%20intel%20over%20the%20Podcast%20Index%20API%2C%20per%20query) · [Share on Reddit](https://www.reddit.com/submit?url=https%3A%2F%2Fgithub.com%2Fnirholas%2Fx402-podcasts&title=x402-podcasts%3A%20Podcast%20search%20and%20episode%20intel%20over%20the%20Podcast%20Index%20API%2C%20per%20query)

## Built for AI agents too

Coding agents and LLM tooling can read this repo directly: [AGENTS.md](./AGENTS.md), [llms.txt](./llms.txt), [llms-full.txt](./llms-full.txt). Point an agent at `https://github.com/nirholas/x402-podcasts` and it has the context it needs.

## More from the same author

- [All repositories by nirholas](https://github.com/nirholas/nirholas#readme): the full catalog, grouped by topic
- [three.ws](https://three.ws): the platform for 3D AI agents with Solana wallets, a skill marketplace and x402 payments
- Questions or ideas: [open an issue](https://github.com/nirholas/x402-podcasts/issues) or [start a discussion](https://github.com/nirholas/x402-podcasts/discussions)

## Contributors

[![Contributors](https://contrib.rocks/image?repo=nirholas/x402-podcasts)](https://github.com/nirholas/x402-podcasts/graphs/contributors)

<!-- /three.ws:growth -->

<!-- nirholas:watermark -->

---

<p align="center">
  Built by <a href="https://github.com/nirholas"><b>nirholas</b></a> · <a href="https://x.com/nichxbt">@nichxbt</a> · <a href="https://github.com/nirholas">github.com/nirholas</a>
</p>

<!-- /nirholas:watermark -->
