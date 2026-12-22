import { loadFacilitatorConfig } from './config.js';
import { createFacilitator } from './facilitator.js';

const config = loadFacilitatorConfig();
// Loopback only: it pays network fees, and is meant for the seller beside it.
createFacilitator(config).listen(config.port, '127.0.0.1', () => {
  console.log(`facilitator listening on http://127.0.0.1:${config.port}`);
});
