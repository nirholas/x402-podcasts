# The raw 402 → pay → 200 walkthrough

No SDK — just HTTP, so you can see exactly what the protocol does.

```bash
npm install && npm run dev     # http://localhost:4028
```

## 0. Discover the service for free

```bash
curl -s localhost:4028/ | jq '{name, dataSource, endpoints}'
curl -s localhost:4028/.well-known/x402 | jq '.resources[] | {resource, price}'
```

```
{ "resource": "GET /search",        "price": "$0.002" }
{ "resource": "GET /episode/:id",   "price": "$0.002" }
```

`dataSource` tells you whether this deployment is live or on fixtures — check it before you
spend anything:

```json
{
  "source": "fixture",
  "live": false,
  "note": "Fixture mode: PODCAST_INDEX_KEY / PODCAST_INDEX_SECRET are unset…",
  "fixtureEpisodeIds": [16795090960, 16795091422, 16795092001]
}
```

## 1. Search without paying → 402 with **both** rails

```bash
curl -i -s 'localhost:4028/search?q=podcasting%202.0'
```

```http
HTTP/1.1 402 Payment Required
Content-Type: application/json
PAYMENT-REQUIRED: eyJ4NDAyVmVyc2lvbiI6Miwi…
```

The `PAYMENT-REQUIRED` header is the base64 of the same object the body carries (x402 v2):

```jsonc
{
  "x402Version": 2,
  "error": "PAYMENT-SIGNATURE header is required",
  "resource": {
    "url": "http://localhost:4028/search",
    "description": "Podcast search: matching shows with metadata and each one's latest episode",
    "mimeType": "application/json",
    "serviceName": "x402-podcasts"
  },
  "accepts": [
    {
      "scheme": "exact",
      "network": "eip155:84532",         // Base Sepolia
      "amount": "2000",                  // 2000 atomic units = $0.002 USDC (6 dp)
      "asset": "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
      "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "maxTimeoutSeconds": 120,
      "extra": { "name": "USDC", "version": "2" }
    },
    {
      "scheme": "exact",
      "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",   // Solana Devnet
      "amount": "2000",
      "asset": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
      "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW",
      "maxTimeoutSeconds": 120,
      "extra": { "feePayer": "<the facilitator's fee payer>" }
    }
  ],
  "extensions": { "bazaar": { "info": { "input": { … }, "output": { … } }, "schema": { … } } }
}
```

Networks are CAIP-2 ids. With `NETWORK=base` they are `eip155:8453` (Base) and
`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp` (Solana mainnet).

Just the rails:

```bash
curl -s 'localhost:4028/search?q=linux' | jq '.accepts[] | {network, asset, payTo, amount}'
```

Note `resource.url` is the path without the query string — the price does not depend on what you
search for.

## 2. Build the payment

`PAYMENT-SIGNATURE` is base64 of an x402 v2 `PaymentPayload` proving you authorised exactly
`amount` to `payTo` on the rail you chose. It echoes the `accepts` entry you picked in
`accepted`.

**EVM rail** — an EIP-3009 `transferWithAuthorization` signature over
`{ from, to: payTo, value: amount, validAfter, validBefore, nonce }`, signed for
the USDC contract in `asset`:

```jsonc
{
  "x402Version": 2,
  "resource": { "url": "http://localhost:4028/search", … },
  "accepted": { "scheme": "exact", "network": "eip155:84532", "amount": "2000", … },
  "payload": {
    "signature": "0x…",
    "authorization": {
      "from": "0xYourWallet",
      "to": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402",
      "value": "2000",
      "validAfter": "0",
      "validBefore": "1791234567",
      "nonce": "0x…"
    }
  }
}
```

**Solana rail** — a signed SPL `transferChecked` transaction, base64, in the same envelope,
with `extra.feePayer` as the fee payer. `ExactSvmScheme` from `@x402/svm/exact/client` builds
and signs it for you.

```bash
PAYMENT_SIGNATURE=$(printf '%s' "$PAYLOAD_JSON" | base64 -w0)
```

Worth doing by hand once. After that:

```bash
PRIVATE_KEY=0xyourTestnetKey npm run client
```

## 3. Retry with the header → 200 + the artifact

```bash
curl -i -s 'localhost:4028/search?q=podcasting%202.0&max=2' -H "PAYMENT-SIGNATURE: $PAYMENT_SIGNATURE"
```

```http
HTTP/1.1 200 OK
PAYMENT-RESPONSE: eyJzdWNjZXNzIjp0cnVlLCJ0cmFuc2FjdGlvbiI6…
```

```json
{
  "query": "podcasting 2.0",
  "source": "podcastindex-live",
  "count": 1,
  "shows": [
    {
      "feedId": 920666,
      "title": "Podcasting 2.0",
      "author": "Podcast Index LLC",
      "url": "https://mp3s.nashownotes.com/pc20rss.xml",
      "categories": ["Technology", "News"],
      "episodeCount": 180,
      "hasValueBlock": true,
      "latestEpisode": {
        "episodeId": 16795090960,
        "title": "Episode 180: The Namespace Grows Up",
        "enclosureUrl": "https://op3.dev/e/mp3s.nashownotes.com/PC20-180.mp3",
        "enclosureType": "audio/mpeg",
        "durationSeconds": 4920,
        "transcripts": [{ "url": "https://…/PC20-180.srt", "type": "application/srt" }]
      }
    }
  ],
  "searchedAt": "2026-08-07T12:00:00.000Z",
  "receipt": { "success": true, "rail": "evm", "network": "eip155:84532", "transaction": null,
               "payer": "0xYourWallet", "amount": "2000", "asset": "0x036CbD…",
               "resource": "http://localhost:4028/search" }
}
```

The payment settled because the route answered 200; a 4xx or 5xx answer settles nothing and
carries no `PAYMENT-RESPONSE`. The inline `receipt` is written before settlement, so its
`transaction` is `null`. Decode the header for the transaction hash:

```bash
echo "$RESPONSE_HEADER" | base64 -d | jq
# { "success": true, "transaction": "0xabc…", "network": "eip155:84532", "payer": "0xYourWallet" }
```

## 4. One episode in full

```bash
curl -s localhost:4028/episode/16795090960 -H "PAYMENT-SIGNATURE: $PAYMENT_SIGNATURE_2" | jq .episode
```

```json
{
  "episodeId": 16795090960,
  "feedTitle": "Podcasting 2.0",
  "title": "Episode 180: The Namespace Grows Up",
  "datePublished": "2026-07-31T18:00:00.000Z",
  "durationSeconds": 4920,
  "enclosureUrl": "https://op3.dev/e/mp3s.nashownotes.com/PC20-180.mp3",
  "enclosureType": "audio/mpeg",
  "enclosureLength": 78720000,
  "transcripts": [{ "url": "https://…/PC20-180.srt", "type": "application/srt" }],
  "guid": "PC20-180-2026-07-31"
}
```

Each paid call needs its own payment — the `PAYMENT-SIGNATURE` header is not a session.

Then the audio is just a file:

```bash
curl -sL -o episode.mp3 "$(jq -r .episode.enclosureUrl < episode.json)"
```

## 5. Live vs fixture

Without credentials the server still answers, from deterministic samples:

```bash
curl -s 'localhost:4028/search?q=linux' -H "PAYMENT-SIGNATURE: $PAYMENT_SIGNATURE" | jq '{source, count}'
# { "source": "fixture", "count": 1 }
```

Turn on live data:

```bash
# free key, issued instantly: https://api.podcastindex.org/signup
export PODCAST_INDEX_KEY=...
export PODCAST_INDEX_SECRET=...
npm run dev
curl -s localhost:4028/health | jq .source     # "podcastindex-live"
```

## Errors you may hit

| what you sent | you get |
|---|---|
| no header | 402, `error: "PAYMENT-SIGNATURE header is required"` |
| a v1 `PAYMENT-SIGNATURE` header | 402, `error: "x402 v1 PAYMENT-SIGNATURE header is not accepted: …"` |
| garbage header | 402, `error: "invalid PAYMENT-SIGNATURE header: …"` |
| a rail we don't take | 402, `error: "unsupported rail: …"` |
| short-paid or expired authorisation | 402, `error:` the facilitator's `invalidReason` |
| valid payment, but settlement fails | 402, `error:` the facilitator's `errorReason`, no content |
| `/search` with no `q` | 400, `BAD_REQUEST` |
| `/episode/abc` | 400, `BAD_REQUEST` |
| `/episode/999999999` | 404, `EPISODE_NOT_FOUND` |
| too many upstream calls | 502, `PODCAST_INDEX_RATE_LIMITED` |
| bad credentials on the server | 502, `PODCAST_INDEX_AUTH_FAILED` |

Every 4xx and 5xx other than the 402 is answered without settling: you are not charged for it.
