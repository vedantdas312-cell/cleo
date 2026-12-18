import { existsSync, readFileSync } from 'node:fs';

const bundled = new URL('./ownership-player.bundle.js', import.meta.url);
export const playerBundle = existsSync(bundled)
  ? readFileSync(bundled, 'utf8')
  : await (await import('./build-player.ts')).buildPlayer();
