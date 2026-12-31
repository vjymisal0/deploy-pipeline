// Stands in for the wrangler CLI and records how it was called.
import { appendFileSync } from 'node:fs';

appendFileSync(
  'calls.log',
  `${JSON.stringify({ type: 'wrangler', args: process.argv.slice(2), cwd: process.cwd() })}\n`
);
