// Preloaded with `node --import` so the deploy scripts run unchanged, but no
// request leaves the machine. Replies come from MOCK_ROUTES, a JSON object of
// "METHOD /path" -> body; every request is appended to calls.log in
// the temporary folder the script runs in.
import { appendFileSync } from 'node:fs';

const routes = JSON.parse(process.env.MOCK_ROUTES);

globalThis.fetch = async (url, options = {}) => {
  const { host, pathname, search } = new URL(url);
  const method = options.method ?? 'GET';
  appendFileSync(
    'calls.log',
    `${JSON.stringify({
      type: 'fetch',
      method,
      host,
      path: pathname + search,
      auth: options.headers?.Authorization,
      body: options.body ? JSON.parse(options.body) : undefined,
    })}\n`
  );
  const reply = routes[`${method} ${pathname}`];
  if (reply === undefined) throw new Error(`Unexpected request: ${method} ${url}`);
  // { sequence: [...] } answers repeated requests in order.
  return Response.json(reply.sequence ? reply.sequence.shift() : reply);
};
