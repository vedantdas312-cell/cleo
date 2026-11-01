import { PostgresStore } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';
import { createApp } from '../src/server.ts';
import { LocalStore } from '../src/local-store.ts';
import { MatterContext } from '../src/matter-context.ts';
import { Supermemory } from '../src/supermemory.ts';
import { GoogleMeet } from '../src/google-meet.ts';
import { GoogleRedline } from '../src/google-redline.ts';
import { googleToken } from '../src/google-auth.mjs';
import { existsSync } from 'node:fs';
import { VoiceNotes } from '../src/voice-notes.ts';

const required = (key: string) => { const value = process.env[key]; if (!value) throw new Error(`Set ${key} before starting Cleo.`); return value; };
const config = {
  localOnly: !!process.env.CLEO_LOCAL_DB,
  desktopToken: process.env.CLEO_DESKTOP_TOKEN, desktopSender: process.env.CLEO_DESKTOP_SENDER,
  webhookKey: required('KEIKI_WEBHOOK_KEY'), downloadSecret: required('DOWNLOAD_SIGNING_SECRET'), publicUrl: required('PUBLIC_URL'),
  allowedSenders: required('ALLOWED_IMESSAGE_SENDERS').split(',').map(s => s.trim()).filter(Boolean),
  attachmentOrigins: required('KEIKI_ATTACHMENT_ORIGINS').split(',').map(s => s.trim()).filter(Boolean),
};
const port = Number(required('PORT'));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
const store = process.env.CLEO_LOCAL_DB ? new LocalStore(process.env.CLEO_LOCAL_DB) : new PostgresStore(required('DATABASE_URL'));
const matter = process.env.CLEO_CONTEXT_DB ? new MatterContext(process.env.CLEO_CONTEXT_DB,
  process.env.SUPERMEMORY_API_KEY ? new Supermemory(process.env.SUPERMEMORY_API_KEY) : undefined) : undefined;
const google = matter && (process.env.GOOGLE_ACCESS_TOKEN || (process.env.CLEO_GOOGLE_OAUTH_JSON && process.env.CLEO_GOOGLE_CLIENT_JSON) || existsSync('.local/google-oauth.json')) ? new GoogleRedline(googleToken(), matter) : undefined;
const meet = process.env.CLEO_CONTEXT_DB && (process.env.GOOGLE_ACCESS_TOKEN || (process.env.CLEO_GOOGLE_OAUTH_JSON && process.env.CLEO_GOOGLE_CLIENT_JSON) || existsSync('.local/google-oauth.json')) ? new GoogleMeet(process.env.CLEO_CONTEXT_DB,googleToken()) : undefined;
const voiceNotes = process.env.CLEO_CONTEXT_DB && process.env.OPENAI_API_KEY ? new VoiceNotes(process.env.CLEO_CONTEXT_DB,process.env.OPENAI_API_KEY) : undefined;
const workflow = new Workflow(store, config, fetch, matter, google, meet, voiceNotes);
if (store instanceof PostgresStore) await store.migrate();
const server = createApp(workflow);
server.listen(port, process.env.CLEO_LOCAL_DB ? '127.0.0.1' : '0.0.0.0', () => console.log(`Cleo backend listening on port ${port}.`));
process.on('SIGTERM', () => server.close(() => { voiceNotes?.close(); meet?.close(); matter?.close(); if (store instanceof PostgresStore) void store.pool.end(); else store.db.close(); }));
