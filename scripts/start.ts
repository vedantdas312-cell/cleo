import { PostgresStore } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';
import { createApp } from '../src/server.ts';

const required = (key: string) => { const value = process.env[key]; if (!value) throw new Error(`Set ${key} before starting Cleo.`); return value; };
const config = {
  webhookKey: required('KEIKI_WEBHOOK_KEY'), downloadSecret: required('DOWNLOAD_SIGNING_SECRET'), publicUrl: required('PUBLIC_URL'),
  allowedSenders: required('ALLOWED_IMESSAGE_SENDERS').split(',').map(s => s.trim()).filter(Boolean),
  attachmentOrigins: required('KEIKI_ATTACHMENT_ORIGINS').split(',').map(s => s.trim()).filter(Boolean),
};
const port = Number(required('PORT'));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
const store = new PostgresStore(required('DATABASE_URL'));
const workflow = new Workflow(store, config);
await store.migrate();
const server = createApp(workflow);
server.listen(port, '0.0.0.0', () => console.log(`Cleo backend listening on port ${port}.`));
process.on('SIGTERM', () => server.close(() => { void store.pool.end(); }));
