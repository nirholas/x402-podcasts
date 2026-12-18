/**
 * examples/agent-client.ts — search, then resolve an episode to audio, paid (x402 v2).
 *
 *   PRIVATE_KEY=0x… Q="podcasting 2.0" npm run client
 *
 * `wrapFetchWithPayment` from the official `@x402/fetch` client catches each
 * 402, reads the `PAYMENT-REQUIRED` header, picks the EVM requirement out of the
 * dual-rail `accepts` array, signs an EIP-3009 authorisation for the exact
 * amount, and retries with `PAYMENT-SIGNATURE`. The payment settles only if the
 * route answers below 400. The Solana rail is shown at the bottom.
 */
import { decodePaymentRequiredHeader, decodePaymentResponseHeader } from "@x402/core/http";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { privateKeyToAccount } from "viem/accounts";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:4028";
const QUERY = process.env.Q ?? "podcasting 2.0";
const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}` | undefined;

async function showChallenge(): Promise<void> {
  const url = `${BASE_URL}/search?q=${encodeURIComponent(QUERY)}`;
  console.log(`\n① Unpaid request → expect a dual-rail 402\n   GET ${url}`);
  const res = await fetch(url);
  console.log(`   HTTP ${res.status}`);
  const header = res.headers.get("PAYMENT-REQUIRED");
  if (!header) return;
  const required = decodePaymentRequiredHeader(header);
  for (const a of required.accepts) {
    console.log(`   accepts: ${a.network.padEnd(42)} ${a.amount} atomic units USDC → ${a.payTo}`);
  }
}

async function main(): Promise<void> {
  // The free service card tells you whether this deployment is live or on fixtures.
  const card = await (await fetch(`${BASE_URL}/`)).json();
  console.log(`data source: ${card.dataSource?.source} — ${card.dataSource?.note}`);

  await showChallenge();

  if (!PRIVATE_KEY) {
    console.log(
      "\nSet PRIVATE_KEY to a funded Base Sepolia wallet to complete the purchase." +
        "\nTestnet USDC faucet: https://faucet.circle.com\n",
    );
    return;
  }

  const account = privateKeyToAccount(PRIVATE_KEY);
  // "eip155:*" covers Base and Base Sepolia: the server's 402 says which one.
  const client = new x402Client().register("eip155:*", new ExactEvmScheme(account));
  const pay = wrapFetchWithPayment(fetch, client);

  console.log(`\n② Paying from ${account.address} — $0.002 per call`);

  // --- search -------------------------------------------------------------
  const found = await pay(`${BASE_URL}/search?q=${encodeURIComponent(QUERY)}&max=3`);
  if (!found.ok) throw new Error(`GET /search failed: ${found.status} ${await found.text()}`);
  const results = await found.json();
  console.log(`\n③ 200 — ${results.count} show(s) for "${results.query}" (source: ${results.source})`);
  for (const show of results.shows ?? []) {
    console.log(`\n   ${show.title} — ${show.author ?? "unknown author"}`);
    console.log(`   feedId ${show.feedId} · ${show.episodeCount ?? "?"} episodes · ${show.categories.join(", ")}`);
    if (show.latestEpisode) {
      const ep = show.latestEpisode;
      console.log(`   latest: #${ep.episodeNumber ?? "?"} ${ep.title}`);
      console.log(`           ${ep.enclosureUrl ?? "(no audio url)"}`);
      if (ep.transcripts?.length) console.log(`           transcript: ${ep.transcripts[0].url}`);
    }
  }

  const receiptHeader = found.headers.get("PAYMENT-RESPONSE");
  if (receiptHeader) console.log(`\n   PAYMENT-RESPONSE:`, decodePaymentResponseHeader(receiptHeader));

  // --- one episode in full ------------------------------------------------
  const episodeId = results.shows?.[0]?.latestEpisode?.episodeId;
  if (!episodeId) {
    console.log("\n④ No episode id in the results — nothing to resolve.");
    return;
  }

  console.log(`\n④ Resolving episode ${episodeId} in full — $0.002`);
  const detail = await pay(`${BASE_URL}/episode/${episodeId}`);
  if (!detail.ok) throw new Error(`GET /episode failed: ${detail.status} ${await detail.text()}`);
  const { episode, source } = await detail.json();
  console.log(`   ${episode.feedTitle} — ${episode.title}   (source: ${source})`);
  console.log(`   published ${episode.datePublished}, ${Math.round((episode.durationSeconds ?? 0) / 60)} min`);
  console.log(`   audio: ${episode.enclosureUrl}`);
  console.log(`   bytes: ${episode.enclosureLength ?? "unknown"} · type: ${episode.enclosureType}`);
  if (episode.transcripts.length) {
    console.log(`   transcripts: ${episode.transcripts.map((t: { url: string }) => t.url).join(", ")}`);
    console.log("   → read the transcript instead of transcribing the audio; it is far cheaper.");
  }
}

main().catch((err) => {
  console.error("\nfailed:", err instanceof Error ? err.message : err);
  process.exit(1);
});

/* ---------------------------------------------------------------------------
 * Paying on the SOLANA rail instead
 * ---------------------------------------------------------------------------
 * The same 402 carries a Solana entry (Solana Devnet next to Base Sepolia,
 * Solana mainnet next to Base). Register the official SVM scheme next to (or
 * instead of) the EVM one; the client picks whichever rail it has a signer for.
 * The facilitator's fee payer (`extra.feePayer`) covers the SOL network fee, so
 * the buyer spends USDC only.
 *
 *   import { ExactSvmScheme } from "@x402/svm/exact/client";
 *   import { createKeyPairSignerFromBytes } from "@solana/kit";
 *   import { base58 } from "@scure/base";
 *
 *   const signer = await createKeyPairSignerFromBytes(base58.decode(process.env.SOLANA_PRIVATE_KEY!));
 *   const client = new x402Client().register("solana:*", new ExactSvmScheme(signer));
 *   const pay = wrapFetchWithPayment(fetch, client);
 *
 * ---------------------------------------------------------------------------
 * The raw dual-rail 402, for reference
 * ---------------------------------------------------------------------------
 *   $ curl -s 'localhost:4028/search?q=linux' | jq '.accepts[] | {network, payTo, amount}'
 *   { "network": "eip155:84532", "payTo": "0x40252CFDF8B20Ed757D61ff157719F33Ec332402", "amount": "2000" }
 *   { "network": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "payTo": "WwwuGbqHrwF5RG89KhUbmRWEvjnRH9k5kVM5p7T3WwW", "amount": "2000" }
 */
