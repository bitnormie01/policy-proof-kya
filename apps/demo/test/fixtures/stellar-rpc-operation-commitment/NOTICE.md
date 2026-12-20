# Stellar Docs RPC example excerpt (historical public data, not a project wallet)

Source: [Stellar Docs `getTransaction` success example](https://github.com/stellar/stellar-docs/blob/55a7d0c36359c01d5cbb4e3f35ee16e9b4473883/docs/data/apis/rpc/api-reference/methods/getTransaction.mdx)
(transaction `32f7e5c3afd281fcaa99c0e990adf62f33e3bb341b1641a5c8b0b4a4dc55c487`).
Pinned upstream document SHA-256: `2a34870f8357f54331d039462b6126c35d9bff149470bba5f09ae44d9e953d13`.

Local extraction: `get-transaction-v4.json` contains only the original example's unchanged
`resultXdr` and `resultMetaXdr` strings, not its signed envelope, RPC wrapper,
or extra standalone fields. XDR-internal public diagnostic data remains unmodified.
Local JSON SHA-256: `c9fb4fe88a13a2b891baaefe4885270c188bbf385020e5dd9d800f564bb2866c`.
These are fixed test inputs, not setup evidence or an input to the live demo.

Upstream excerpt license: Apache-2.0, included as [LICENSE](LICENSE).
Copyright 2014 - 2024 Stellar Development Foundation.
Copyright 2014 - 2024 Stellar Open Source Developers.
The local extraction and test are ours; upstream does not endorse this project.
