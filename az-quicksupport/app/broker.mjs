import { createApi } from './api.mjs';

const { client, control, dispose } = createApi({
  operatorToken: process.env.AZ_OPERATOR_TOKEN,
  hbbsToken: process.env.AZ_HBBS_TOKEN,
  hbbrToken: process.env.AZ_HBBR_TOKEN,
  trustLocalProxy: true,
  audit(event, sessionId) {
    process.stdout.write(JSON.stringify({ timestamp: new Date().toISOString(), event, sessionId }) + '\n');
  },
});

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', resolve);
});
function stop() {
  dispose();
  client.close();
  control.close();
}

try {
  await Promise.all([listen(client, 8080), listen(control, 8081)]);
} catch (error) {
  stop();
  throw error;
}
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
