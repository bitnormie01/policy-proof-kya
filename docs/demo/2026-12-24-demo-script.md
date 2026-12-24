<!-- demo-script-schema: v2 -->
# Policy-Proof KYA — demo script

## 0 — Production card

| field | value |
|---|---|
| Project | Policy-Proof KYA |
| Event | Stellar Hacks: Full Orbit |
| Target length | 1:30 |
| Resolution / fps | 1920×1080 @ 30 |
| Voice | Kokoro ONNX · af_heart |
| Music | off |
| Wallet on camera | N/A · read-only |
| Upload target | Local review only |
| Layout | framed · 1360×765 |
| Assembly | compose |
| Schema | v2 |

## 1 — Story & time budget

Prove: A second unrestricted key can make a shop refuse credit to a capped agent.
Money shot: scene S2.

| criterion | weight | seconds |
|---|---|---|
| Working product | 30 | 27 |
| Innovation | 25 | 22.5 |
| Market fit | 25 | 22.5 |
| Code quality | 20 | 18 |

## 2 — Pre-flight — set up before recording

| # | item | how to verify | ✓ |
|---|---|---|---|
| 1 | App running | Hosted build, no local server. Open https://bitnormie01.github.io/policy-proof-kya/ and https://github.com/bitnormie01/policy-proof-kya and verify project headings. | ✓ |
| 2 | Demo data | Check the public Testnet example against the README. Confirm the recorded refusal names unbounded_agent and the second key. | ✓ |
| 3 | Wallet state | N/A. Public examples only, no signing or funding. | ✓ |
| 4 | Browser hygiene | New headless context at 1360×765, no login, storage state or extensions. | ✓ |
| 5 | Desktop hygiene | No desktop capture. Check the viewport for private data and notifications. | ✓ |
| 6 | Capture toolchain | See the session card below. Require row 20 before capture. | ✓ |
| 7 | Assets | Text title “Policy-Proof KYA”, Full Orbit outro and QR for https://github.com/bitnormie01/policy-proof-kya. No logo or music. | ✓ |

Session card · 2026-12-24 · Step 2.5. Rows 9, 11, 16 and 19 passed with Node 22.21, npm 10.9, Python 3.13, over 35 GiB free and FFmpeg 8.1.1 with libx264, AAC and subtitles. Rows 5, 6, 8, 10, 12 and 13 are inapplicable for local headless capture with Kokoro. Row 20 subsequently passed with Chromium 161.0.8219.4 and Playwright FFmpeg.

## 3 — Shot list

| id | title | seconds | visual (route/action/window) | narration cue | driver | wallet verbs | gate assertion | retakes | take |
|---|---|---|---|---|---|---|---|---|---|
| S0 | Policy-Proof KYA | 6.7 | showCard title | S0 A buyer shows… | recorder | — | Project and claim visible | 3 | 1 |
| S1 | Credit for an agent | 19.0 | Open the public checker and inspect recorded account choices | S1 Imagine an online… | recorder | — | Account and history fields visible | 3 | 1 |
| S2 | One limit, two keys | 24.3 | Select the recorded account with an unrestricted key and inspect its checks, then README step four | S2 Look at the… | recorder | — | the recorded refusal names unbounded_agent and the second key | 3 | 1 |
| S3 | Three reports on one tab | 19.0 | Show README settlement receipt for three reports, then the revocation case | S3 Compare that with… | recorder | — | Settlement of 0.3 and unpaid 0.1 documented | 3 | 1 |
| S4 | What the shop knows | 13.8 | Return to checker history field and README limits | S4 The shop needs… | recorder | — | History requirement and credit limits visible | 3 | 1 |
| S5 | Try it yourself | 5.2 | showCard outro | S5 Scan for the… | recorder | — | Full Orbit and repository QR visible | 3 | 1 |

## 4 — Narration script

**S0** · words: 14 · planned: 5.8s @ ~2.4 w/s · tone: conversational · gloss: KYA → K Y A
1. A buyer shows you a spending limit.
2. Would you let it run a tab?

**S1** · words: 40 · planned: 16.7s @ ~2.4 w/s · tone: conversational · gloss: KYA → K Y A
1. Imagine an online shop that sells reports to software agents.
2. The buyer wants three reports now and one bill later.
3. A valid signature tells the shop who can authorize a payment.
4. It leaves open who else can empty the account.

**S2** · words: 51 · planned: 21.2s @ ~2.4 w/s · tone: conversational · gloss: KYA → K Y A
1. Look at the two keys in this recorded Testnet example.
2. The first key has a spending cap.
3. A second key can move much more from the very same balance.
4. The shop checks every rule before extending credit.
5. It refuses even the capped key because the other one leaves the shop exposed.

**S3** · words: 40 · planned: 16.7s @ ~2.4 w/s · tone: conversational · gloss: KYA → K Y A
1. Compare that with the earlier purchase in the recorded run.
2. Three reports settled together for three tenths of a test dollar.
3. Later the owner revoked the agent with another bill outstanding.
4. The shop could no longer collect that last tenth.

**S4** · words: 29 · planned: 12.1s @ ~2.4 w/s · tone: conversational · gloss: KYA → K Y A
1. The shop needs enough account history to evaluate previous permissions.
2. Missing evidence can mean declining a sale.
3. Even a passing check cannot guarantee that a future bill will settle.

**S5** · words: 11 · planned: 4.6s @ ~2.4 w/s · tone: conversational · gloss: KYA → K Y A
1. Scan for the account checker and inspect the public examples yourself.

## 5 — Assembly plan

Cut directly from the title through S1, S2, S3 and S4 to the S5 repository card. Use compose with high-contrast sentence captions below the footage and a separate SRT. Music off. Normalize to −14 LUFS with finish.py and export 1080p H.264 to exports/demo-final.mp4 per references/demo-stack.md.

## 6 — QC record

| check | scene(s) | pass/fail | note |
|---|---|---|---|
| money shot visible | S2 | pass | Verified against the public sample or linked Testnet evidence |
| text legible at 1080p | S0–S5 | pass | Reviewed scene frames and browser screenshots |
| captions present + synced | S0–S5 | pass | Sentence clips and SRT checked against the script |
| no capture yellow border | S0–S5 | N/A | Browser capture only |
| no secret / no address that shouldn't be on screen | S0–S5 | pass | Public examples and public identifiers only |
| per-scene duration within budget | S0–S5 | pass | Actual seconds in order: 6.8, 19.1, 24.4, 19.1, 13.9, 5.3 |
| total duration within ±10% | S0–S5 | pass | 88.5 seconds |
| audio present, loudness sane | S0–S5 | pass | AAC 48 kHz, -14.7 LUFS |
| pointer visible at every click | S0–S5 | pass | Recorder pointer used for app interactions |
| title and captions clear of the product | S0–S5 | pass | Framed layout |
| narration matches the recorded result | S0–S5 | pass | Claims checked against the captured results |
| page errors reviewed (each listed with a verdict) | S0–S5 | pass | No page errors |
| Review note | S0–S5 | review | The browser shows selection of the two-key account. The refusal is shown in the recorded Testnet evidence because the full checker verdict is below the viewport. |

## 7 — Publish block

| field | value |
|---|---|
| Upload target + account | Local only, no upload authorized |
| Title | Policy-Proof KYA — One limit, two keys |
| Description | A second unrestricted key can make a shop refuse credit to a capped agent. Try it at https://bitnormie01.github.io/policy-proof-kya/ Source https://github.com/bitnormie01/policy-proof-kya · Public Stellar Testnet examples and prior results; synthetic voice Kokoro af_heart; no sped-up footage. Music attribution is inapplicable. |
| Tags | Stellar, Full Orbit, Testnet, Policy-Proof KYA |
| Disclosures | Public Stellar Testnet examples and prior results; synthetic voice Kokoro af_heart; no sped-up footage |
| Visibility | unlisted |
| URL | TBD |
| Verified logged-out | TBD |
| Resolves | submission-draft demo video URL |

## 8 — Status ledger

| date | event | by |
|---|---|---|
| 2026-12-24 | scripted | demo-studio |
| 2026-12-24 | approved | Project owner in chat, including Kokoro af_heart |
| 2026-12-24 | pre-flight verified | Demo Studio, six headless scene checks passed |
| 2026-12-24 | narrated (kokoro-onnx full, af_heart) | Demo Studio |
| 2026-12-24 | recorded (6/6 scenes) | Demo Studio |
| 2026-12-24 | assembled | Demo Studio |
| 2026-12-24 | finished (I=-14.7 LUFS) | Demo Studio |
| 2026-12-24 | rehearsed (silent preview) | Demo Studio |
| 2026-12-24 | QC passed [residuals: The browser shows selection of the two-key account. The refusal is shown in the recorded Testnet evidence because the full checker verdict is below the viewport. human watch and listening pending] | Demo Studio |
