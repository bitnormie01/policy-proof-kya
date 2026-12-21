# Policy-Proof KYA

Policy-Proof KYA is a merchant-side policy gate for Stellar Testnet x402 payments. A paid API operator can require a paying smart account to have an explicit agent spending cap within the operator's ceiling and a separate passkey administrator before x402 checks and settles the payment.

The gate reads account policy at a ledger snapshot. It does not verify a person's identity, require a human to approve each purchase, or guarantee that policy stays unchanged after the read.

## Current status

The verifier, merchant gate, and setup safeguards are available to inspect and exercise with offline tests. The live demo is not available: `pnpm demo` exits before attempting payment. This repository does not currently supply verified Testnet setup or settlement evidence or a demo video. Fixtures and locked previews are not live results.

## How to run the offline checks

Use Node.js 22.23.4 or later and pnpm 10.28.0. From the repository root:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm lint
pnpm exec vitest run --pool=threads --maxWorkers=1
```

No wallet, credential, environment variable or funding is needed for these checks. Package installation fetches dependencies; the checks do not submit Testnet transactions. The separate read-only Testnet tests are not part of this offline command.

| Component | What to look at |
| --- | --- |
| [Verifier](packages/verifier) | Reads on-chain policy through Stellar RPC; checks the pinned smart-account implementation, active rules that name the signing agent, and the separate administrator condition. Rejects when required rule state is incomplete. |
| [Merchant](apps/merchant) | Applies that policy gate before x402 payment middleware on `GET /paid`. A missing payment can receive an x402 challenge; a signed payment that fails the policy gate does not reach settlement. |
| [Demo and setup safeguards](apps/demo) | Public proposal and receipt formats, locked setup preview, and offline checks. Not an unattended live setup or payment path. |

The merchant and facilitator scripts have a separate Testnet configuration documented in [the environment template](apps/merchant/.env.example). The merchant needs a Testnet public payee address; the local facilitator needs its own dedicated Testnet signer. Keep credentials local, never in the repository. Starting those services alone is not a complete live demo.

The local facilitator is pinned to x402 Stellar 2.34.0. Its [compatibility helper](apps/merchant/src/policy-event.ts) handles the expected diagnostic from the pinned spending-limit policy during simulation. The remaining payment checks are delegated to the pinned facilitator validator. This is Testnet-only and not presented as production-ready.

## Planned Testnet comparison

At a merchant ceiling of 5 XLM per configured 17,280-ledger window, the intended comparison is an agent capped at 5 XLM and another capped at 6 XLM. Both accounts have caps. The latter is above the merchant ceiling, not uncapped, even though the current generic policy-rejection text is `403: unbounded agent`. The reference request is 0.1 Testnet XLM. These are the intended settings, not observed payment results.

## License

Project code is [MIT-licensed](LICENSE). Preserve the applicable third-party notices when redistributing bundled materials. The historical [Stellar documentation fixture](apps/demo/test/fixtures/stellar-rpc-operation-commitment/NOTICE.md) has separate Apache-2.0 notices and is not evidence for this project.
