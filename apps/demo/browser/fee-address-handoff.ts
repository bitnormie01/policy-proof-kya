/** Public display and manual acknowledgment only; this creates no account, RPC, or proof. */
export function createFeeAddressHandoff(onConfirmation: (confirmed: boolean) => void, signal: AbortSignal) {
  const panel = document.createElement('fieldset'), heading = document.createElement('legend');
  const label = document.createElement('label'), address = document.createElement('input');
  const select = document.createElement('button'), confirmation = document.createElement('input');
  const confirmationLabel = document.createElement('label');
  panel.hidden = true;
  heading.textContent = 'Public Testnet fee account';
  address.readOnly = true;
  address.size = 58;
  address.spellcheck = false;
  label.append('Fee address (public): ',address);
  select.type = 'button';
  select.textContent = 'Select fee address (then Ctrl+C)';
  confirmation.type = 'checkbox';
  confirmationLabel.append(confirmation,' I shared the public fee address and the reviewer confirmed it. ');
  panel.append(heading,label,select,document.createElement('br'),confirmationLabel);
  // This intentionally survives cancellation: the displayed G-address is public reconciliation data.
  select.addEventListener('click',event => {
    if (!event.isTrusted || panel.hidden) return;
    address.focus(); address.select();
  });
  let shown: string | undefined;
  let confirmed = false;
  confirmation.addEventListener('change',event => {
    if (!event.isTrusted || confirmation.disabled || panel.hidden || signal.aborted) return;
    confirmed = confirmation.checked;
    onConfirmation(confirmed);
  },{signal});
  function seal() {
    confirmed = false;
    confirmation.checked = false;
    confirmation.disabled = true;
  }
  signal.addEventListener('abort',seal,{once:true});
  return {
    panel,
    show(value: string) {
      if (shown !== undefined || signal.aborted || !/^G[A-Z2-7]{55}$/.test(value)) {
        throw new Error('Public fee address unavailable');
      }
      shown = value; address.value = value; panel.hidden = false;
    },
    approvedFor(value: string) {
      return !signal.aborted && confirmed && confirmation.checked && !confirmation.disabled && shown === value && address.value === value;
    },
    seal,
  };
}
