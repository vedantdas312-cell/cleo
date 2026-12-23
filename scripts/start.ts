import { noteKey } from '../src/speech/realtime.ts';
import { VoiceNotes } from '../src/speech/voice.ts';
import { Narration } from '../src/speech/narration.ts';
import { ExampleDelivery } from '../src/review/example-delivery.ts';
import { PostgresStore } from '../src/store.ts';
import { Workflow } from '../src/workflow.ts';
import { createApp } from '../src/server.ts';
import { LocalStore } from '../src/local-store.ts';
import { MatterContext } from '../src/matter-context.ts';
import { Supermemory } from '../src/supermemory.ts';
import { GoogleRedline } from '../src/google-redline.ts';
import { googleToken } from '../src/google-auth.mjs';
import { existsSync } from 'node:fs';
import { createHmac } from 'node:crypto';

const required = (key: string) => { const value = process.env[key]; if (!value) throw new Error(`Set ${key} before starting Cleo.`); return value; };
const config = {
  localOnly: !!process.env.CLEO_LOCAL_DB,
  desktopToken: process.env.CLEO_DESKTOP_TOKEN, desktopSender: process.env.CLEO_DESKTOP_SENDER,
  webhookKey: required('KEIKI_WEBHOOK_KEY'), downloadSecret: required('DOWNLOAD_SIGNING_SECRET'), publicUrl: required('PUBLIC_URL'),
  keikiIdentity: process.env.CLEO_LOCAL_DB && !process.env.KEIKI_AGENT_ID ? undefined : {
    agentId:required('KEIKI_AGENT_ID'),line:required('KEIKI_IMESSAGE_LINE'),
  },
  attachmentOrigins: required('KEIKI_ATTACHMENT_ORIGINS').split(',').map(s => s.trim()).filter(Boolean),
};
const voice = VoiceNotes.withKey(noteKey(process.env));
const narration = Narration.withKey(noteKey(process.env));
// Keep the voice credential out of document conversion and other child processes.
delete process.env.CLEO_REALTIME_API_KEY;
const agentsKey=process.env.TEYA_HARNESS_ENABLED==='true'?required('OPENAI_API_KEY'):undefined;
const parallelKey=process.env.PARALLEL_API_KEY?.trim();
delete process.env.OPENAI_API_KEY;
delete process.env.PARALLEL_API_KEY;
const port = Number(required('PORT'));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
const store = process.env.CLEO_LOCAL_DB ? new LocalStore(process.env.CLEO_LOCAL_DB) : new PostgresStore(required('DATABASE_URL'));
const matter = process.env.CLEO_CONTEXT_DB ? new MatterContext(process.env.CLEO_CONTEXT_DB,
  process.env.SUPERMEMORY_API_KEY ? new Supermemory(process.env.SUPERMEMORY_API_KEY) : undefined) : undefined;
// An existing explicit link-sharing preference is independent of desktop pairing.
// New users have no public-link grant; this setting never controls who may use Cleo.
const publicReviewSender=process.env.CLEO_PUBLIC_REVIEW_SENDER;
const publicReviewOwner=publicReviewSender?createHmac('sha256',config.downloadSecret).update(publicReviewSender).digest('hex'):undefined;
const google = matter && (process.env.GOOGLE_ACCESS_TOKEN || (process.env.CLEO_GOOGLE_OAUTH_JSON && process.env.CLEO_GOOGLE_CLIENT_JSON) || existsSync('.local/google-oauth.json')) ? new GoogleRedline(googleToken(), matter, fetch,
  owner => owner === publicReviewOwner) : undefined;
const workflow = new Workflow(store, config, fetch, matter, google);
if (store instanceof PostgresStore) await store.migrate();
let review: import('../src/review/index.ts').Review | undefined;
if (process.env.CLEO_REVIEW_ENABLED==='true') {
  if (!(store instanceof PostgresStore) || !config.keikiIdentity) throw Error('Review needs PostgreSQL and verified Keiki identity.');
  if(required('KEIKI_IDENTITY_SECRET').length<32) throw Error('A valid Keiki signing secret is required for review.');
  for(const name of ['INTAKE_DRIVE_OAUTH_JSON','INTAKE_DRIVE_ADMINS','INTAKE_SECRET',
    'KEIKI_WORKER_KEY','KEIKI_PAGE_AGENT','KEIKI_REVIEW_AGENT','KEIKI_NOTICE_API_KEY']) required(name);
  if(new Set([config.keikiIdentity.agentId,process.env.KEIKI_PAGE_AGENT,process.env.KEIKI_REVIEW_AGENT]).size!==3)
    throw Error('Use independent conversation, page and legal agents.');
  if(process.env.INTAKE_SCAN_MODE!=='clamav'){
    required('INTAKE_SCAN_URL');
    required('INTAKE_SCAN_TOKEN');
  }
  const {Review}=await import('../src/review/index.ts');
  review=new Review(store,config.keikiIdentity,process.env);
  await review.start();
}
const exampleDelivery = review && process.env.KEIKI_NOTICE_API_KEY
  ? new ExampleDelivery(process.env.KEIKI_NOTICE_API_KEY) : undefined;
let harness:import('../src/harness/service.ts').LegalHarness|undefined;
if(agentsKey){
  if(!(store instanceof PostgresStore)||!review?.history||!config.keikiIdentity)throw Error('Enable verified review before legal work.');
  const {LegalHarness}=await import('../src/harness/service.ts');
  const {HarnessLedger}=await import('../src/harness/ledger.ts');
  const {createAgentsRunner}=await import('../src/harness/agents.ts');
  const {parallelResearch}=await import('../src/harness/research.ts');
  const {workerNotices}=await import('../src/harness/worker-notice.ts');
  const {privateMessenger}=await import('../src/harness/transport.ts');
  const {DraftSkillGate}=await import('../src/draft-skill-gate.ts');
  const {LegalSkillLibrary}=await import('../src/legal-skills.ts');
  harness=new LegalHarness({store,ledger:new HarnessLedger(store.pool),history:review.history,memory:review.memory,
    library:new LegalSkillLibrary(),gate:new DraftSkillGate(config.downloadSecret),
    write:createAgentsRunner({apiKey:agentsKey,role:'write',draftTemplateId:process.env.TEYA_LEGAL_TEMPLATE_ID?.trim()||undefined}),
    review:createAgentsRunner({apiKey:agentsKey,role:'review'}),
    research:parallelKey?parallelResearch(parallelKey):undefined,
    send:privateMessenger(review.history,required('KEIKI_NOTICE_API_KEY'),fetch,workerNotices(config.downloadSecret))});
  review.draftReviewer=harness.review;
  await harness.start();
}
const server = createApp(workflow,undefined,review,process.env.KEIKI_IDENTITY_SECRET,voice,narration,exampleDelivery,harness);
server.listen(port, process.env.CLEO_LOCAL_DB ? '127.0.0.1' : '0.0.0.0', () => console.log(`Cleo backend listening on port ${port}.`));
let stopping = false;
async function shutdown() {
  if (stopping) return; stopping = true;
  harness?.stop();
  review?.dispatch.stop();
  server.close(() => { matter?.close(); if (store instanceof PostgresStore) void store.pool.end(); else store.db.close(); });
}
process.on('SIGTERM', () => { void shutdown(); });
process.on('SIGINT', () => { void shutdown(); });
