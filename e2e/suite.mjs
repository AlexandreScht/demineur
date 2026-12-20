import { parseArgs } from 'node:util';
import { after } from 'node:test';
import { options, timings } from './protocol.mjs';

const { values } = parseArgs({ options: { latency: { type: 'string', default: '0' } } });
if (!/^\d+$/.test(values.latency) || !Number.isSafeInteger(Number(values.latency))) {
  throw new Error('--latency attend un nombre entier positif ou nul de millisecondes');
}
options.latency = Number(values.latency);

after(() => {
  console.log('Latence artificielle aller-retour (ms) · ' + options.latency);
  console.table(timings);
});

await import('./coop.mjs');
await import('./versus.mjs');
