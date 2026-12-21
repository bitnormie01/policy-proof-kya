import assert from 'node:assert/strict';
import { createFeeAddressHandoff } from '../browser/fee-address-handoff.ts';

class FixtureElement {
  parts = [];
  listeners = new Map();
  hidden = false;
  disabled = false;
  checked = false;
  focused = false;
  selected = false;
  constructor(tag) { this.tag = tag; }
  append(...parts) { this.parts.push(...parts); }
  addEventListener(name, cb, options) {
    this.listeners.set(name, cb);
    options?.signal?.addEventListener('abort', () => this.listeners.delete(name), { once:true });
  }
  event(name, trusted) { this.listeners.get(name)?.({ isTrusted:trusted }); }
  focus() { this.focused = true; }
  select() { this.selected = true; }
}
function find(root, check) {
  if (check(root)) return root;
  for (const el of root.parts) {
    if (typeof el !== 'string') {
      const found = find(el,check);
      if (found) return found;
    }
  }
}
const previous = globalThis.document;
try {
  globalThis.document = { createElement: tag => new FixtureElement(tag) };
  const controller = new AbortController();
  const changes = [];
  const ui = createFeeAddressHandoff(value => changes.push(value),controller.signal);
  const address = 'G' + 'A'.repeat(55);
  const wrongAddress = 'G' + 'B'.repeat(55);
  const input = find(ui.panel,e => e.tag === 'input' && e.readOnly);
  const select = find(ui.panel,e => e.tag === 'button');
  const check = find(ui.panel,e => e.type === 'checkbox');
  assert.equal(ui.panel.hidden,true);
  assert.throws(() => ui.show('not-public'));
  ui.show(address);
  assert.equal(input.value,address);
  assert.equal(ui.approvedFor(address),false);
  assert.throws(() => ui.show(wrongAddress));
  select.event('click',true);
  assert.equal(input.focused && input.selected,true);
  check.checked = true;
  check.event('change',false);
  assert.equal(ui.approvedFor(address),false);
  check.event('change',true);
  assert.equal(ui.approvedFor(address),true);
  assert.equal(ui.approvedFor(wrongAddress),false);
  check.checked = false;
  assert.equal(ui.approvedFor(address),false);
  check.event('change',true);
  assert.deepEqual(changes,[true,false]);
  check.checked = true;
  check.event('change',true);
  ui.seal();
  assert.equal(check.disabled,true);
  assert.equal(ui.approvedFor(address),false);
  controller.abort();
  assert.equal(ui.approvedFor(address),false);
  assert.equal(input.value,address);
  assert.equal(ui.panel.hidden,false);
} finally {
  if (previous === undefined) delete globalThis.document;
  else globalThis.document = previous;
}
console.log('PASS: offline handoff logic, exact address, approval, seal, cancel and retained public address');
