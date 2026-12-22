# Policy-Proof KYA

**A shop that sells to AI agents on credit reads the buyer's on-chain spending rules first.**

**Check any account in your browser (Testnet, read only):** https://bitnormie01.github.io/policy-proof-kya/

[![Watch the 2-minute demo](docs/demo/thumbnail.png)](docs/demo/policy-proof-kya-demo.mp4)

[Demo video](docs/demo/policy-proof-kya-demo.mp4) (2:01, AI voiceover): the real pages and real Testnet transactions, with Chromium's virtual authenticator standing in for a passkey, and a Claude Haiku agent calling the agent's tools.

An AI agent buys from an API with [x402](https://x402.org), from a Stellar smart account that a person funded. When the shop is paid before it delivers, it needs to know nothing about that account. When it delivers first and collects later, it does: an agent that can move the whole balance can leave nothing to collect. A valid signature does not tell the shop whether the agent behind it is held to a limit.

Policy-Proof KYA ("know your agent") is that check, as a TypeScript library and Express middleware for x402 on Stellar, with a working shop, owner console and agent around it. Before each item, it reads the paying account from the chain and serves only if:

- the account runs the pinned OpenZeppelin smart-account code, and every one of its rules can be read;
- **every live rule, whoever holds its keys,** is either passkey-only or a transfer of the payment asset capped by the OpenZeppelin spending-limit policy;
- the daily caps of all those rules **add up** to no more than the shop's ceiling;
- one Default rule with no expiry and no policy is held by passkeys alone, none of which signed this payment (the shop cannot tell who else holds a passkey’s secret);
- since it was created, the account has not been upgraded, and it has no allowance of the payment asset outstanding;
- and, on a tab, the balance covers what is owed even if every cap is spent in full that day.

Otherwise the shop answers `403` with the reason and every rule it read.

## Who it is for, and the evidence of need

For an API seller or platform that bills an agent after delivering: tabs, metered or postpaid plans. It is a credit-risk check, not identity verification. **If you can ask the buyer to deposit first, do that instead**: a [Stellar payment channel](https://developers.stellar.org/docs/build/agentic-payments/mpp/channel-guide) or [x402 batch settlement](https://www.x402.org/writing/x402-batch-settlement) protects the seller more strongly than any check of rules.

**We found no seller, on Stellar or elsewhere, asking to check a buyer's on-chain spending caps.** No merchant was interviewed and the project has no users. What we did find supports the wider problem, not this answer to it:

- The Merchant Advisory Group, a US merchants' association, told a W3C workshop in September 2026 that in agent disputes ["The merchant needs evidence of what the agent was authorized to do"](https://www.w3.org/2026/09/ecommerce-agents/slides/Steve_Cole.pdf), and asked for "know your agent" with cryptographic verification and revocation. Its subject is card payments.
- An article [published by the same group](https://www.merchantadvisorygroup.org/news/mag-insights/article/2026/02/02/merchants-in-agentic-commerce), written by a payments vendor, says merchants cannot see the spending limits a consumer gives an agent.
- A [Cloud Security Alliance note](https://labs.cloudsecurityalliance.org/research/csa-research-note-x402-agent-payment-sdk-flaws-20261025-csa/) reports that the default x402 client had no spending limit until August 2026. The limits added since live in the buyer's software, where a seller cannot check them.
- Cloudflare has [proposed deferred payment](https://blog.cloudflare.com/x402/) for x402: deliver on a signed commitment, settle later.

## Run it

Node.js 22.12 or later, a desktop browser, and something that can hold a passkey (Windows Hello, Touch ID, a phone or a security key; Chrome DevTools' virtual authenticator also works). No `.env`, wallet or funds: everything is created on Testnet.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm demo
```

Without corepack, use `npx pnpm@10.28.0` for `pnpm`. Two pages are served:

| Page | Who uses it |
| --- | --- |
| `http://localhost:4020`, **owner console** (opens by itself) | You: create a passkey account, add a capped rule for the agent, change the cap, revoke |
| `http://localhost:4021`, **seller console** | The shop: terms, open tabs, recent requests, and a check of any account, rule by rule |

In the owner console you press **Create passkey**, then **Add** the agent's 5 a day cap. The agent, a separate process, then buys over MCP while you watch both pages. At the end it asks you to press **Revoke**.

| Step | What must happen |
| --- | --- |
| 1. The agent buys three reports on a tab | Reports handed over, 0.3 owed, nothing on chain yet |
| 2. The shop collects | One transaction pays all three; an earlier authorisation of the same tab is then refused by the chain |
| 3. The agent tries to send 10 elsewhere | The chain refuses: contract error 3221, spending limit exceeded |
| 4. A buyer adds a second, unlimited key beside the capped one | The chain would let that key move ten times the cap; the shop refuses the **capped** key with `403 unbounded_agent`. Removing the key but leaving the allowance it granted gives `403 unproven_history` |
| 5. An agent holding its account's only key pays with plain x402 | x402's facilitator calls the payment valid; the shop answers `403`, nothing moves |
| 6. You revoke the agent | It can authorise nothing more, and the 0.1 already owed cannot be collected |

![The owner console after the passkey approves the agent's cap](docs/screens/owner-capped.png)

The money is **TESTUSD, a test asset the run issues itself**, with no value. Fees are paid in Friendbot XLM. Receipts go to `demo-output/`; the command fails if any step does not behave as above.

`pnpm demo:auto` runs the same with a software passkey in the owner's place and no browser. It is for testing: it does not show that a person approved anything.

A passing run prints two `Simulation error` lines from the x402 library. Those are the two refusals the run is there to provoke: collecting an earlier authorisation again, and collecting after the revoke.

### Be the agent yourself

With `pnpm demo` running, open this folder in an MCP client. [`.mcp.json`](.mcp.json) registers the server for Claude Code; other clients can start it with `pnpm agent:mcp`. It has five tools: `my_wallet`, `shop_terms`, `buy_report`, `settle_tab`, `check_transfer`. The agent holds one capped key and nothing else. After the scripted run has revoked it, add the cap again in the owner console.

### Check any account in the browser

```sh
pnpm build:checker
```

builds `apps/checker/dist`, three static files that any web host can serve (or `npx serve apps/checker/dist`). The page runs the verifier in the browser against public Testnet servers: paste a smart-account address and read the verdict on each rule, or pick one of the accounts from the recorded run. It holds no key and needs no server of ours.

### Check a recorded run, and the tests

```sh
pnpm verify:evidence   # re-reads the committed run below from public Testnet: no keys, no passkey
pnpm typecheck
pnpm lint
pnpm test
```

## Testnet references

A `pnpm demo:auto` run of 2026-12-22, with a software passkey in the owner’s place. All 12 checks passed, and `pnpm verify:evidence` re-checks it. The full receipt is [`docs/evidence/testnet-run.json`](docs/evidence/testnet-run.json).

| What | Contract ID or transaction hash |
| --- | --- |
| Owner’s account: passkey administrator and a capped agent | [`CA3AMBPFQFNADPCRHAX6P4LK3ARXQCQLIB7H5QR4DJX64LTKOGS6Z3HG`](https://stellar.expert/explorer/testnet/contract/CA3AMBPFQFNADPCRHAX6P4LK3ARXQCQLIB7H5QR4DJX64LTKOGS6Z3HG) |
| The passkey approves the agent’s 5 a day cap | [`e0de14113401b65b66bca19fb1943e8fb51f70b40efde49d187c96ba85c1f804`](https://stellar.expert/explorer/testnet/tx/e0de14113401b65b66bca19fb1943e8fb51f70b40efde49d187c96ba85c1f804) |
| One settlement for three reports, 0.3 TESTUSD | [`192cb3e67287e3d0c47cb052aed2a89226cc77c4f1e18eff6d9396289b3e643e`](https://stellar.expert/explorer/testnet/tx/192cb3e67287e3d0c47cb052aed2a89226cc77c4f1e18eff6d9396289b3e643e) |
| The passkey revokes the agent | [`62a17b5a9990611b17f5fdb05959ba03b5bb4e0f302bc1d97512775d1ed5c4a1`](https://stellar.expert/explorer/testnet/tx/62a17b5a9990611b17f5fdb05959ba03b5bb4e0f302bc1d97512775d1ed5c4a1) |
| Account with a capped key and a hidden unlimited one | [`CBAYUYV22AIZMB6YAVVNWTMSPTGT2UUEGXLU35AT36UHWW53OPRGVICX`](https://stellar.expert/explorer/testnet/contract/CBAYUYV22AIZMB6YAVVNWTMSPTGT2UUEGXLU35AT36UHWW53OPRGVICX) |
| Its second, unlimited rule being added | [`9f603fc73d3f3f5b36f7b1df357d402fe1fb40bfee0b512e1c854c919aa46529`](https://stellar.expert/explorer/testnet/tx/9f603fc73d3f3f5b36f7b1df357d402fe1fb40bfee0b512e1c854c919aa46529) |
| Account where the agent holds the only key | [`CAAWXZOAQUXXPTH7UIRVYPBTL7CZLCWOTJHD2RUDCTTTITTL36OIR4W4`](https://stellar.expert/explorer/testnet/contract/CAAWXZOAQUXXPTH7UIRVYPBTL7CZLCWOTJHD2RUDCTTTITTL36OIR4W4) |
| Account with clean rules and an allowance left behind | [`CAWVB4LHA6VFWT3VR5QUXIGXEKKVDNLNNXMZHRWRSR5MM7WTH6JARA4Z`](https://stellar.expert/explorer/testnet/contract/CAWVB4LHA6VFWT3VR5QUXIGXEKKVDNLNNXMZHRWRSR5MM7WTH6JARA4Z) |
| That allowance being granted | [`e286e9420af3a8a829381bc2fe03d89e284875a3cb073e1470051dc56d47db01`](https://stellar.expert/explorer/testnet/tx/e286e9420af3a8a829381bc2fe03d89e284875a3cb073e1470051dc56d47db01) |
| Capped account used as the control | [`CC5SJU45ROGWV64WW7AFEHW45F2S2YQAG5MI6ONYLK23D6PRQCIUIBFO`](https://stellar.expert/explorer/testnet/contract/CC5SJU45ROGWV64WW7AFEHW45F2S2YQAG5MI6ONYLK23D6PRQCIUIBFO) |
| TESTUSD, the test asset of this run | [`CA7LIE4JAFMP757VYX37J3DDBFT2TJGYMI7VSOA5Z732XUTU2A2CL2RC`](https://stellar.expert/explorer/testnet/contract/CA7LIE4JAFMP757VYX37J3DDBFT2TJGYMI7VSOA5Z732XUTU2A2CL2RC) |

Refused requests have no transaction, because a refusal happens before anything is submitted. Testnet is reset from time to time, which removes recorded runs.

Each run deploys fresh accounts from code and policies already on Testnet, which this project did not write:

| What | ID |
| --- | --- |
| Smart-account WASM, OpenZeppelin `stellar-accounts` v0.8.0 (hash) | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| Spending-limit policy | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` |
| WebAuthn (passkey) verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Ed25519 verifier (agent keys) | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |

## How it works

```
agent ──signed x402 authorisation──▶ shop ──▶ check ──▶ x402 facilitator ──▶ Testnet
                                               │
                                               └── account code, every rule, every cap, balance, history
                                                   (Stellar RPC and Horizon; nothing the agent says is trusted)
```

**Tabs.** Each request carries a standard x402 authorisation for the *running total*. All authorisations of one tab use the same Soroban authorisation nonce, so the chain can honour only one of them: the shop keeps the latest and submits it once: when the tab is full, when asked, or when it can no longer wait behind the tabs that expire before it. No contract of ours is involved. `/paid` is ordinary pay-per-request x402 behind the same check.

**The authorisation itself.** It is accepted only if nothing in it can make it fail later for a reason the shop cannot see: one authorisation entry, keys checked by the OpenZeppelin ed25519 or WebAuthn verifier (no delegated or custom signers), no transaction preconditions, and a signing rule that does not expire before the authorisation does.

**History.** A live read of the rules is not enough. An account could have run other code that hid a rule, or granted a token allowance while a loose rule existed and then removed the rule. So a buyer enrols with the transaction that created its account, and the shop follows the account's upgrade and approval events from there.

| Path | What is there |
| --- | --- |
| [`packages/verifier`](packages/verifier) | The check: on-chain reads, history, verdict. No web framework. |
| [`apps/merchant`](apps/merchant) | Gate, tab book, seller console, local facilitator. `pnpm merchant` and `pnpm facilitator` run them alone (both need the same `FACILITATOR_AUTH_TOKEN`); see [`.env.example`](apps/merchant/.env.example). |
| [`apps/owner`](apps/owner) | Owner console: the passkey signs every change in the browser. |
| [`apps/agent`](apps/agent) | The agent's wallet and its MCP server. |
| [`apps/checker`](apps/checker) | The static account checker. |
| [`apps/demo`](apps/demo) | `pnpm demo`, and `verify:evidence`. |

## Limits

What the check does **not** give a seller:

- **Payment is not guaranteed.** The owner can revoke, raise the cap or empty the account after the check, and the passkey holder always can. An agent can also use up its cap paying someone else before the shop collects. The seller's loss is at most the tab limit per account, which is why tabs are small. Accounts are cheap, so someone with many of them can cost the seller that much on each.
- **A buyer can cancel a tab.** All authorisations of a tab share a nonce, and the chain honours a nonce once. Any other authorisation with that nonce, submitted first, voids the tab, whoever it pays: the shop need not be paid anything. The loss is again at most the tab limit for that account.
- **A shop can carry only so many tabs.** Settlements go one at a time from one fee-paying account, and the shop takes on an item only if it could still settle every open tab before it expires: about 40 tabs at once with the 15-minute authorisations here. Someone with that many funded accounts can fill it, and other buyers get a `503`. Three ledgers are allowed for each settlement; a slower network can still leave a tab uncollected.
- **A passkey is not proof of a person.** The chain verifies a WebAuthn signature. An agent that holds a software "passkey" owns its account outright and still passes.
- **One account is checked**, not everything an agent controls, and each shop sees only its own tabs.
- **Balances are read, not reserved.** Several shops can each lend against the same balance.
- **"A day" is a window of 17,280 ledgers**, about 24 hours.

`/api/collect` and `/api/enroll` are open: anyone who can reach the shop can make it collect an open tab early (costing the facilitator a fee) or follow another account. Put the seller console behind your own login before exposing it.

The facilitator pays the network fees. `pnpm facilitator` listens on `127.0.0.1` only, and answers `/verify` and `/settle` only to a caller showing the `FACILITATOR_AUTH_TOKEN` it shares with the seller; `/supported` and `/health` need none. Anyone who has the token can still make it pay fees.

What it has to trust: one Stellar RPC server, Horizon, the facilitator, and the issuer of a non-XLM payment asset, who can move or freeze funds.

What it refuses or cannot do:

- Only this exact account build and this spending-limit policy are accepted. Newer or forked OpenZeppelin accounts are refused.
- Accounts that have used more than 128 rule ids are refused.
- **History needs early enrolment.** Testnet RPC keeps events for about 7 days, so an account must enrol within that time of its creation and the shop must keep following it. A production service would need its own indexer.
- **Fees are high for small payments.** On Testnet, state rent made an account's first payment cost about 53 to 61 XLM in network fees and a later one about 5 XLM (measured 2026-12-22). Mainnet costs were not measured.
- **The facilitator runs locally with a small patch.** x402's Stellar facilitator (2.34.0) rejects the event the spending-limit policy emits; [`policy-event.ts`](apps/merchant/src/policy-event.ts) removes exactly that event before the upstream check. A hosted facilitator would need the same allowance.

What is staged: the goods are a small live report of Testnet fees, the asset is a test asset, and the shop, facilitator and owner console run on your machine. The chain calls are real. The shop is not hosted anywhere, the code is not audited, and it is for Testnet only.

A review of the first version found that an account with a second, uncapped rule for another key passed when it paid with the capped key. That is fixed: every live rule is now checked. It was reproduced on Testnet, and step 4 of the demo repeats the attack.

## Related work

[Settled](https://settled.tools/) offers agents spending limits in their own code and sellers a signed record of a wallet's payment history. Payment channels and batch settlement, linked above, use deposits.

## License

[MIT](LICENSE).
