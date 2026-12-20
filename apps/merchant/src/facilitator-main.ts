import { loadFacilitatorConfig } from './config.js';
import { createFacilitator } from './facilitator.js';

const config = loadFacilitatorConfig();
createFacilitator(config).listen(config.port, () => {
  console.log(`facilitator listening on http://localhost:${config.port}`);
});
