// Shows a verdict and each rule behind it. Rule names and keys come from the chain, where anyone who runs
// an account chooses them, so everything here is set as text, never as HTML.
export const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
};

export const amount = (stroops) => {
  const value = BigInt(stroops);
  const fraction = (value % 10000000n).toString().padStart(7, '0').replace(/0+$/, '');
  return `${value / 10000000n}${fraction === '' ? '' : `.${fraction}`}`;
};

/** A decimal typed by a person, as stroops; null when it is not a positive amount. */
export const toStroops = (text) => {
  const match = /^\s*(\d{1,11})(?:\.(\d{1,7}))?\s*$/.exec(text);
  if (match === null) return null;
  const value = BigInt(match[1]) * 10000000n + BigInt((match[2] ?? '').padEnd(7, '0'));
  return value > 0n ? value.toString() : null;
};

export const short = (id) => `${id.slice(0, 6)}…${id.slice(-4)}`;

export const link = (kind, id) => el('a', {
  href: `https://stellar.expert/explorer/testnet/${kind}/${id}`, target: '_blank', rel: 'noreferrer',
  textContent: short(id), title: id,
});

const BADGES = {
  owner: ['good', 'Passkey only'], capped: ['good', 'Capped'], open: ['bad', 'No limit'], expired: ['plain', 'Expired'],
};

const appliesTo = (rule, evidence, label) => {
  if (rule.contextType === 'Default') return el('span', { textContent: 'Everything the account can do' });
  if (rule.contextType !== 'CallContract') return el('span', { textContent: 'Deploying contracts' });
  if (rule.target === evidence.asset) return el('span', { textContent: `Calls on ${label}` });
  if (rule.target === evidence.account) return el('span', { textContent: 'Calls on the account itself' });
  return el('span', {}, 'Calls on ', link('contract', rule.target));
};

const keyName = (key, rule, agentKey) => {
  if (rule.passkeySigners.includes(key)) return 'Passkey';
  const [kind, value] = key.split(':');
  if (kind === 'contract') return `Contract ${short(value)}`;
  const name = key === agentKey ? 'This agent' : 'Key';
  return `${name} ${short(value)}`;
};

/** `actions(rule)` returns buttons for one row; `agentKey` is the key to call "this agent". */
export function renderVerdict(target, { verdict, balance }, { label, actions, agentKey } = {}) {
  const { evidence } = verdict;
  const banner = verdict.ok
    ? el('div', { className: 'verdict good', textContent: 'Served: every rule is capped or passkey-only.' })
    : el('div', { className: 'verdict bad', textContent: `Refused: ${verdict.reason}` },
      el('span', { textContent: verdict.detail }));
  const fact = (name, value) => el('div', {}, el('span', { className: 'muted', textContent: name }), el('b', { textContent: value }));
  const facts = el('div', { className: 'facts' },
    fact('Daily caps, added up', evidence.dailyTotalStroops === null ? 'unknown' : `${amount(evidence.dailyTotalStroops)} ${label}`),
    fact('Seller accepts at most', `${amount(evidence.ceilingStroops)} ${label}`),
    balance === null || balance === undefined ? null : fact('Balance', `${amount(balance)} ${label}`),
    fact('Read at ledger', String(evidence.ledger)));
  const rows = evidence.rules.map((rule) => {
    const [tone, text] = BADGES[rule.status];
    const buttons = actions?.(rule) ?? [];
    return el('tr', {},
      el('td', {}, el('b', { textContent: rule.name }), el('div', { className: 'muted', textContent: `rule ${rule.id}` })),
      el('td', {}, appliesTo(rule, evidence, label),
        rule.validUntil === null ? null : el('div', { className: 'muted', textContent: `until ledger ${rule.validUntil}` })),
      el('td', {}, ...(rule.signerKeys.length === 0 ? ['Nobody: a policy decides']
        : rule.signerKeys.map((key) => el('div', { textContent: keyName(key, rule, agentKey), title: key })))),
      el('td', {}, el('span', { className: `badge ${tone}`, textContent: text }),
        el('div', { className: 'muted', textContent: rule.why })),
      actions === undefined ? null : el('td', {}, el('div', { className: 'row' }, ...buttons)));
  });
  const head = ['Rule', 'Applies to', 'Who can use it', 'Verdict', ...(actions === undefined ? [] : [''])];
  target.replaceChildren(banner, facts, el('div', { className: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, ...head.map((h) => el('th', { textContent: h })))),
    el('tbody', {}, ...rows))));
}
