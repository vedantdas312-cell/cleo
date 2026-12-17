import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/server.ts';
import type { Workflow } from '../src/workflow.ts';

test('public landing serves its built assets without exposing backend files or bypassing tool authentication', async () => {
  const server = createApp({ config: { publicUrl: 'http://localhost', webhookKey: 'test-landing-key', downloadSecret: 'test-landing-secret' } } as Workflow);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    for (const path of ['lawyer', 'payment', 'upload']) {
      const card = await fetch(origin + '/cards/' + path);
      assert.equal(card.status, 200);
      const policy = card.headers.get('content-security-policy')!;
      assert.match(policy, /default-src 'none'/);
      assert.equal(policy.includes('img-src data:'), path === 'lawyer');
      const markup = await card.text();
      assert.equal(markup.includes('data:image/jpeg;base64,'), path === 'lawyer');
      const script = markup.match(/<script>([\s\S]+?)<\/script>/)?.[1];
      if (path === 'lawyer') {
        assert.ok(script?.includes('perspective(1200px)'));
        assert.ok(policy.includes("script-src 'sha256-" + createHash('sha256').update(script!).digest('base64') + "'"));
      } else {
        assert.equal(script, undefined);
        assert.doesNotMatch(policy, /script-src/);
      }
    }
    const profile = await fetch(origin + '/cards/lawyer');
    assert.equal(profile.status, 200);
    assert.equal(profile.headers.get('cache-control'), 'no-store, no-transform');
    assert.match(await profile.text(), /<!--email_off--><a class="contact" href="mailto:Jesse@yourfractionalgc\.com">.*Jesse@yourfractionalgc\.com.*<\/a><!--\/email_off-->/);
    const home = await fetch(origin);
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type')!, /text\/html/);
    assert.match(home.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    const html = await home.text();
    assert.match(html, /Text Teya/);
    const sms = new URL(html.match(/href="(sms:[^"]+)"/)![1]);
    assert.equal(sms.href, 'sms:+14157188445');
    const assets = [...html.matchAll(/(?:src|href)="(\/landing-assets\/[^"]+)"/g)].map(match => match[1]);
    assert.equal(assets.length, 2);
    for (const path of assets) {
      const asset = await fetch(origin + path);
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get('cache-control')!, /immutable/);
      const content = await asset.text();
      assert.ok(content.length > 100);
      if (path.endsWith('.js')) {
        assert.ok(content.includes(sms.href));
        assert.doesNotMatch(content, /sms:\+14157188445\?|K-[A-Z0-9]{6}\)/);
      }
    }
    const head = await fetch(origin, { method: 'HEAD' });
    assert.equal(head.status, 200); assert.equal(await head.text(), '');
    for (const path of ['/package.json', '/src/server.ts', '/web/main.tsx', '/landing-assets/missing.js', '/landing-assets/%2e%2e%2fsrc%2fserver.ts']) {
      assert.equal((await fetch(origin + path)).status, 404, path);
    }
    assert.equal((await fetch(origin + '/tools/redline_contract', { method: 'POST' })).status, 401);
    assert.equal((await fetch(origin + '/health')).status, 200);
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});
