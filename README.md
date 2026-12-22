# Policy-Proof KYA

**A merchant that reads a payer's on-chain spending rules before it takes an AI agent's money.**

[![Watch the demo video, 1 min 43 s](docs/demo/thumbnail.png)](docs/demo/policy-proof-kya-demo.mp4)

[Demo video](docs/demo/policy-proof-kya-demo.mp4) (1:43, AI voiceover). Its live-run footage was recorded with Chromium's virtual authenticator, as a banner on those frames says. The run under [On-chain references](#on-chain-references-testnet) was approved with a real passkey.

AI agents now pay for APIs with [x402](https://x402.org), often from a smart account that a person funded. The seller sees a valid payment. It cannot tell whether the agent behind it is held to a limit that person set, or holds the only key to the account and can spend all of it.

Policy-Proof KYA ("know your agent") is Express middleware for that seller, in front of x402 on Stellar. Before the payment is verified or settled, it reads the paying OpenZeppelin smart account's context rules from the chain and serves the agent only if:

- the account runs the pinned OpenZeppelin smart-account code, and every one of its rules can be read;
- every live rule the agent can use is scoped to XLM transfers and carries the spending-limit policy;
- the daily caps of those rules **add up** to no more than the merchant's ceiling;
- a separate Default rule holds a passkey that the agent does not share.

Otherwise it answers `403` with the reason and the rules it read, and no money moves.

**Who it is for:** API sellers and platforms that carry risk for what a buyer's agent does, such as post-paid or credit billing, refundable purchases, or a marketplace that answers for the agents on it. It is a risk check, not identity verification.

## How to run

You need Node.js 22.12 or later, a desktop browser, and something that can hold a passkey: Windows Hello, Touch ID, a phone, or a security key. There is nothing to configure: no `.env`, no wallet, no funds.

```sh
corepack enable
pnpm install --frozen-lockfile
pnpm demo
```

(Without corepack, use `npx pnpm@10.28.0` in place of `pnpm`.)

A page opens on `http://localhost:4020`. You play the account owner and do two things:

1. **Create passkey.** It becomes the administrator of a new Testnet smart account.
2. **Approve the agent's cap.** Your passkey signs the on-chain rule "this agent key may move at most 5 XLM a day".

The rest runs by itself, against Stellar Testnet, in a few minutes:

| Step | Expected result |
| --- | --- |
| The capped agent buys a 0.1 XLM report | `200`, and the payment settles on Testnet |
| An agent that holds its account's only key tries to buy | The x402 facilitator accepts the payment as valid; the merchant answers `403 unbounded_agent` |
| It retries with the older `X-PAYMENT` header | `403`, nothing moves |
| The capped agent buys from a merchant whose ceiling is 1 XLM | `403`: same account, stricter seller |
| The capped agent tries to move 6 XLM directly | The chain itself rejects it: contract error 3221, spending limit exceeded |

Receipts (contract IDs, transaction hashes, public keys) are written to `demo-output/`. The command exits non-zero if any step does not behave as above.

`DEMO_PORT` changes the port; `NO_OPEN=1` stops the browser opening by itself. No passkey hardware to hand? Chrome DevTools has a virtual authenticator (More tools → WebAuthn), and the chain accepts it, which is one of the limits below.

### Check a recorded run without a passkey

```sh
pnpm verify:evidence                              # the committed run below
pnpm verify:evidence demo-output/<your-run>.json  # or one of yours
```

It re-reads every transaction from Horizon, confirms the 0.1 XLM moved from the capped account to the merchant, and runs the verifier against both accounts on chain.

### Offline checks

```sh
pnpm typecheck
pnpm lint
pnpm test
```

## On-chain references (Testnet)

A full `pnpm demo` run from 2026-12-22, approved with a real passkey (synced, with user verification). All five checks passed; the run file is [`docs/evidence/testnet-run.json`](docs/evidence/testnet-run.json), and `pnpm verify:evidence` re-checks it.

| What | Contract ID or transaction hash |
| --- | --- |
| Capped smart account (passkey administrator) | [`CD5GFIYGUZLDEQGEWH2XG6WEJVQB3SVV2YRSCMQBRLM6WFBBCMJWTOKN`](https://stellar.expert/explorer/testnet/contract/CD5GFIYGUZLDEQGEWH2XG6WEJVQB3SVV2YRSCMQBRLM6WFBBCMJWTOKN) |
| Uncapped smart account (agent holds the only key) | [`CABLRKGKKXGVHEHY5SAGCXENW3HJ4Z7UYE5HXBT4VTX3FKQ73O7ELJ2Q`](https://stellar.expert/explorer/testnet/contract/CABLRKGKKXGVHEHY5SAGCXENW3HJ4Z7UYE5HXBT4VTX3FKQ73O7ELJ2Q) |
| Passkey approves the agent's 5 XLM daily cap | [`baae50ff2b88705bba444d535578c2ff987c10a1eef991d5676e6e65ed23aea1`](https://stellar.expert/explorer/testnet/tx/baae50ff2b88705bba444d535578c2ff987c10a1eef991d5676e6e65ed23aea1) |
| Capped agent's x402 settlement, 0.1 XLM | [`dcf674e7bf66ac40da2a1e31750e9aa3874e1494bae46cfd65848970661f0af9`](https://stellar.expert/explorer/testnet/tx/dcf674e7bf66ac40da2a1e31750e9aa3874e1494bae46cfd65848970661f0af9) |
| Deploy the capped account | [`41e6286f6a82d63b3560f1c3e1b94cf87b7310a3987080fc689c1506a2203d77`](https://stellar.expert/explorer/testnet/tx/41e6286f6a82d63b3560f1c3e1b94cf87b7310a3987080fc689c1506a2203d77) |
| Deploy the uncapped account | [`55141aa2ae156918d28e6b08234cca18e5a8502e15ed7f4b8e031f875dd0a9e7`](https://stellar.expert/explorer/testnet/tx/55141aa2ae156918d28e6b08234cca18e5a8502e15ed7f4b8e031f875dd0a9e7) |

The refused requests have no transaction, because a refusal happens before anything is submitted.

### Contracts it builds on

The demo deploys fresh account contracts each run, from code and policies that are already on Testnet. This project did not write or deploy them:

| What | ID |
| --- | --- |
| Smart-account WASM, OpenZeppelin `stellar-accounts` v0.8.0 (hash) | `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1` |
| Spending-limit policy | `CC3CEYQAP6NPNFIYSWL5MVZRCPJZGWX4XO7WDEJOUVGO2FZX5OONYPA5` |
| WebAuthn (passkey) verifier | `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F` |
| Ed25519 verifier (agent keys) | `CAAVTMCBXEIBPR64EAASKFXERVPYFZA2JYP5A3BG6PESWEFUJX5IHKN4` |
| XLM Stellar Asset Contract | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |

## How it works

```
agent ──X-PAYMENT / PAYMENT-SIGNATURE──▶ gate ──▶ x402 middleware ──▶ facilitator ──▶ Testnet
                                          │
                                          └── reads account code, every context rule, each spending limit (Stellar RPC)
```

The gate decodes the payer, the signing keys and the chosen rule ids from the signed transaction. The verifier then reads the account's state itself; nothing the agent says about its limits is trusted. The rules the payment signed with must be among the rules that passed the check. The gate reads the same headers, in the same order, as the x402 middleware behind it, so a payment cannot reach settlement unchecked.

| Path | What is there |
| --- | --- |
| [`packages/verifier`](packages/verifier) | On-chain reads and the verdict. Reusable without Express. |
| [`apps/merchant`](apps/merchant) | The gate, the x402 resource server, and a local facilitator. `pnpm merchant` and `pnpm facilitator` run them on their own; see [`.env.example`](apps/merchant/.env.example). |
| [`apps/demo`](apps/demo) | `pnpm demo`: throwaway accounts, the passkey page, the agent's signing, and the five checks. |

## What is mocked, limited or unfinished

- **The agent is a script with a key**, not a language model, and the thing it buys is a placeholder JSON report. Merchant, facilitator, agent and owner page all run in one process on your machine. The chain calls are real; nothing about them is simulated or stubbed.
- **A passkey is not proof of a human.** The chain verifies a WebAuthn signature with the user-verified flag. It cannot tell a hardware key from a software one, and nothing here identifies anyone.
- **The verdict is a snapshot.** The owner can change the rules right after the check. The merchant reads again on every payment, over a few ledgers.
- **Only one account build is accepted.** Any other WASM hash, including newer or forked OpenZeppelin accounts, is refused as untrusted.
- **Only XLM** and the pinned spending-limit policy count as a cap. Daily means a window of 17,280 ledgers.
- **The check covers one account.** It says nothing about other accounts the same agent may control.
- **Fees are high for small payments.** On Testnet, state rent made an account's first payment cost about 53 to 61 XLM in network fees and the next about 5 XLM (measured 2026-12-22). The demo's facilitator raises its fee ceiling to cover this with Friendbot XLM. At these prices a 0.1 XLM payment from a smart account is not economical; mainnet costs were not measured.
- **The facilitator is run locally with a small patch.** x402's Stellar facilitator (2.34.0) rejects any event other than the transfer in its simulation, and the spending-limit policy emits one. [`policy-event.ts`](apps/merchant/src/policy-event.ts) removes exactly that policy's event before the upstream validator runs, so a hosted facilitator would need the same allowance.
- **Testnet only and unaudited.** Testnet is reset from time to time, which removes recorded runs.

## License

[MIT](LICENSE).
