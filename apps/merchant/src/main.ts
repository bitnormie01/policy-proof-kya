import { loadConfig } from './config.js';
import { createShop } from './server.js';

const config = loadConfig();
const { app, maintain } = createShop(config);
app.listen(config.port, () => {
  console.log(`seller listening on http://localhost:${config.port}`);
});
setInterval(() => {
  maintain().catch((err: unknown) => console.error('upkeep failed:', err));
}, 30_000).unref();
