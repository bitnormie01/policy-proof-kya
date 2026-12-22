// The verifier, run in the browser: paste an account and see what a shop would decide, rule by rule.
import { StrKey } from '@stellar/stellar-sdk';
import {
  DEFAULT_RPC_URL, XLM_SAC, createHistorySource, createRpc, inspectAccount, openHistory, extendHistory, readBalance,
  refuseHistory,
} from '@ppkya/verifier';
// @ts-expect-error plain browser module, shared with the two consoles
import { el, renderVerdict, toStroops } from '../../../packages/ui/rules.js';
import run from '../../../docs/evidence/testnet-run.json';

const field = (id: string): HTMLInputElement => document.getElementById(id) as HTMLInputElement;
const result = document.getElementById('result') as HTMLElement;
const history = document.getElementById('history') as HTMLElement;
const output = document.getElementById('output') as HTMLElement;

const labelFor = (asset: string): string =>
  (asset === run.asset.contract ? run.asset.code : asset === XLM_SAC ? 'XLM' : 'units');

/** What the history has against the account, or null when it is clean. */
async function checkHistory(account: string, asset: string, createdBy: string): Promise<string | null> {
  const source = createHistorySource();
  let found = await openHistory(source, account, asset, createdBy);
  if (found.ok) {
    found = await extendHistory(source, found.record, await createRpc(DEFAULT_RPC_URL, 10_000).latestLedger());
  }
  return found.ok ? null : found.detail;
}

let latest = 0;
async function check(): Promise<void> {
  const mine = ++latest;
  const account = field('account').value.trim();
  const asset = field('asset').value.trim();
  const createdBy = field('createdBy').value.trim();
  const ceiling = toStroops(field('ceiling').value) as string | null;
  output.hidden = false;
  history.textContent = '';
  if (!StrKey.isValidContract(account) || !StrKey.isValidContract(asset) || ceiling === null) {
    result.textContent = 'Give a smart-account address (C…), a token contract (C…) and a ceiling above zero.';
    return;
  }
  result.textContent = 'Reading the chain…';
  try {
    const verdict = await inspectAccount(account, { asset, ceilingStroops: BigInt(ceiling), timeoutMs: 15_000 });
    const balance = verdict.evidence.wasmHash === null ? null : (await readBalance(asset, account)).toString();
    if (mine !== latest) return;
    const show = (shown: typeof verdict): void => renderVerdict(result, { verdict: shown, balance }, { label: labelFor(asset) });
    show(verdict);
    if (createdBy === '') {
      history.textContent = 'History not checked: a shop also needs the transaction that created the account.';
      return;
    }
    history.textContent = 'Following the account’s history…';
    const against = await checkHistory(account, asset, createdBy);
    if (mine !== latest) return;
    // As a shop does: rules that pass are not enough when the history does not.
    if (against !== null && verdict.ok) show(refuseHistory(verdict.evidence, against));
    history.textContent = against === null
      ? 'History: no code upgrade and no outstanding allowance since the account was created.'
      : `History: refused. ${against}`;
  } catch (err) {
    if (mine === latest) result.textContent = `Could not read the chain: ${err instanceof Error ? err.message : String(err)}`;
  }
}

const EXAMPLES = [
  ['Every rule capped', run.contracts.cappedAccount, run.transactions.control_deploy],
  ['A second key with no limit', run.contracts.spareKeyAccount, run.transactions.trap_deploy],
  ['The agent holds the only key', run.contracts.soleKeyAccount, run.transactions.sole_deploy],
  ['Clean rules, old allowance', run.contracts.allowanceAccount, run.transactions.leftover_deploy],
] as const;

field('asset').value = run.asset.contract;
(document.getElementById('examples') as HTMLElement).replaceChildren(...EXAMPLES.map(([name, account, createdBy]) =>
  el('button', {
    type: 'button',
    textContent: name,
    onclick: () => {
      field('account').value = account;
      field('asset').value = run.asset.contract;
      field('createdBy').value = createdBy;
      void check();
    },
  })));
(document.getElementById('check') as HTMLFormElement).onsubmit = (event) => {
  event.preventDefault();
  void check();
};
