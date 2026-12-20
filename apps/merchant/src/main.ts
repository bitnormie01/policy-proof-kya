import { loadConfig } from './config.js';
import { createApp } from './server.js';

const config = loadConfig();
createApp(config).listen(config.port, () => {
  console.log(`merchant listening on http://localhost:${config.port}`);
});
