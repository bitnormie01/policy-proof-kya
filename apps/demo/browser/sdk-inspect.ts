import { previewContext } from './review.js';
import { sdkImportSummary } from './sdk-profile.js';
const button = document.querySelector<HTMLButtonElement>('#inspect');
const text = document.querySelector<HTMLOutputElement>('#result');
function safe(): boolean {
  return previewContext(location.origin, location.pathname, window.isSecureContext, window === window.top) &&
    location.search === '' && location.hash === '';
}
if (button && text && safe()) {
  button.disabled = false;
  button.addEventListener('click', () => {
    if (!safe()) return;
    text.textContent = sdkImportSummary();
    button.disabled = true;
  });
}
