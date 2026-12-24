import { ExamplePages } from './review/example.ts';
import type { ExampleDelivery } from './review/example-delivery.ts';
import { cardPolicy } from './review/card-layout.ts';
import { VoiceError, type VoiceNotes } from './speech/voice.ts';
import type { Narration } from './speech/narration.ts';
import { ReviewCards, routeVisual } from './review/cards.ts';
import type { Review } from './review/index.ts';
import { draftGaps, repairDraft, revisit } from './draft-readiness.ts';
import { prepareDraftSave, privateDraftTurn } from './review/draft-auto-save.ts';
import { validateDraft } from './draft-docx.ts';
import { createHmac } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, type IncomingMessage } from 'node:http';
import { DocumentError } from './docx.ts';
import { Workflow, equalSecret, type ToolRequest } from './workflow.ts';
import { LegalSkillLibrary } from './legal-skills.ts';
import { DraftSkillGate, draftSkillRoute, type DraftSkillCaller } from './draft-skill-gate.ts';
import { voiceConversation } from './speech/conversation.ts';
import {authenticateKeikiTool,authenticateExample,authenticateExampleSender,verifyKeikiIdentity,verifySignedToolBody} from './keiki-auth.ts';
import { serveLanding } from './landing.ts';
import { harnessUnverifiedReasons, type HarnessUnverifiedReason } from './harness/reasons.ts';

async function readJson(request: IncomingMessage): Promise<{body: ToolRequest; raw: string}> {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new DocumentError('Tool request is too large.');
    chunks.push(chunk);
  }
  try { const raw = Buffer.concat(chunks).toString(); return {body: JSON.parse(raw), raw}; }
  catch { throw new DocumentError('Send valid JSON.'); }
}

export function createApp(workflow: Workflow, skills = new LegalSkillLibrary(), review?: Review, identitySecret?:string, voice?: VoiceNotes, narration?: Narration, exampleDelivery?: ExampleDelivery, harness?: import('./harness/service.ts').LegalHarness) {
  const identity=identitySecret&&workflow.config.keikiIdentity?{...workflow.config.keikiIdentity,secret:identitySecret}:undefined;
  // Keiki signs the body and timestamp, independent of the route. Consume a
  // signed delivery once across all tools on this process. Private decisions are
  // also consumed durably in PostgreSQL, including across restarts.
  const examples = new ExamplePages(new URL(workflow.config.publicUrl).origin,narration);
  const cards = new ReviewCards(workflow.config.publicUrl,workflow.config.downloadSecret);
  const draftSkills = new DraftSkillGate(workflow.config.downloadSecret);
  // The host's event log does not include app stderr. Retain only recent
  // authenticated routing outcomes inside a private, ephemeral directory.
  let attempt=0;
  const routes:{time:string;stage:string;attempt?:number;reason?:HarnessUnverifiedReason}[]=[];
  const safeReasons=new Set<string>(harnessUnverifiedReasons);
  let routeDir:string|undefined;
  const noteRoute=(stage:string,reason?:HarnessUnverifiedReason,attempt?:number)=>{
    try{
      routeDir??=mkdtempSync(join(tmpdir(),'teya-routing-'));
      routes.push({time:new Date().toISOString(),stage,attempt,
        ...(stage==='unverified'&&reason&&safeReasons.has(reason)?{reason}:{})});
      if(routes.length>128)routes.shift();
      writeFileSync(join(routeDir,'recent.json'),JSON.stringify(routes),{mode:0o600});
    }catch{ /* Diagnostic failures cannot affect authorization or delivery. */ }
  };
  const deliveries = new Map<string,number>();
  const consumeDelivery=(signature:string)=>{
    const now=Date.now();
    for(const [key,until] of deliveries){if(until>=now)break;deliveries.delete(key);}
    if(deliveries.has(signature))return 409;
    if(deliveries.size>=50000)return 503;
    deliveries.set(signature,now+600000);
    return 0;
  };
  const reviewTools = new Set(['/tools/open_review', '/tools/review_invitation', '/tools/revoke_handoff', '/tools/review_uploads', '/tools/review_status', '/tools/review_findings', '/tools/show_review_card', '/tools/review_evidence', '/tools/review_answer', '/tools/review_updates']);
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value));
    };
    try {
      const url = new URL(request.url ?? '/', workflow.config.publicUrl);
      if (request.method === 'GET' && url.pathname === '/health') return json(200, { ok: true, service: 'cleo-redlines', ...(harness ? {legalHarness:true} : {}), revision: process.env.CLEO_BUILD_SHA ?? 'development', ...(review?.handoff ? {historyReadable:review.historyReadable} : {}), ...(voice && identity ? { realtimeVoice: true } : {}) });
      if (identity&&request.method==='POST'&&['/keiki/identity','/meeting/identity'].includes(url.pathname)){
        const {raw}=await readJson(request);
        let verified;
        try{
          verified=verifyKeikiIdentity({...identity,rawBody:raw,
            timestamp:String(request.headers['x-keiki-timestamp']??''),signature:String(request.headers['x-keiki-signature']??''),
            resolveOwner:phone=>/^\+[1-9]\d{7,14}$/.test(phone)?workflow.ownerForSender(phone):undefined});
        }catch{return json(401,{error:'Unverified identity.'});}
        await workflow.registerSender({input:{},context:{phone:verified.phone,agentId:identity.agentId,
          channel:{channel:'imessage',provider:'photon',teamId:identity.line,userId:verified.phone,isDirect:true}}});
        return json(200,{userId:verified.owner,role:'owner',scopes:['cleo:contracts'],ttlSeconds:0});
      }
      if (await examples.handle(request,response,url)) return;
      if (review && await review.handle(request,response,url)) return;
      if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname.startsWith('/speech/')) {
        const bytes = voice?.get(url.pathname);
        if (!bytes) return json(404, { error: 'Recording unavailable.' });
        response.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': bytes.length,
          'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
        response.end(request.method === 'HEAD' ? undefined : bytes);
        return;
      }
      if (request.method==='GET' && url.pathname.startsWith('/cards/')) {
        const html=cards.get(url.pathname.slice(7));
        // Preserve the exact email link without loading a proxy's decoding script.
        response.setHeader('Cache-Control','no-store, no-transform');
        response.setHeader('Referrer-Policy','no-referrer');
        response.setHeader('X-Robots-Tag','noindex, nofollow');
        response.setHeader('Content-Security-Policy',cardPolicy(url.pathname.slice(7)));
        response.writeHead(html?200:404,{'Content-Type':'text/html; charset=utf-8'});
        response.end(html??'This snapshot has expired. Ask Teya for a fresh update in Messages.');
        return;
      }
      if (await serveLanding(request, response, url)) return;
      if (request.method === 'GET' && (url.pathname.startsWith('/files/') || url.pathname.startsWith('/drafts/') || url.pathname.startsWith('/previews/'))) {
        const file = await workflow.download(url);
        const filename = ['Cleo-draft.docx', 'Cleo-redlined.docx', 'Cleo-converted-redline.docx', 'Cleo-redline-review.pdf'].includes(file.filename) ? file.filename : 'Cleo-document.docx';
        response.writeHead(200, { 'Content-Type': filename.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': `attachment; filename="${filename}"` });
        response.end(file.bytes); return;
      }
      if (request.method === 'POST' && ['/desktop/list','/desktop/resolve','/desktop/recall','/desktop/remember','/desktop/read_document','/desktop/suggest_document'].includes(url.pathname)) {
        const supplied = request.headers['x-cleo-desktop-key'];
        if (!workflow.config.desktopToken || typeof supplied !== 'string' || !equalSecret(supplied,workflow.config.desktopToken)) return json(401,{error:'Unauthorized.'});
        if (!request.headers['content-type']?.startsWith('application/json')) return json(415,{error:'Use application/json.'});
        const {body} = await readJson(request);
        return json(200,await workflow.desktopContext(url.pathname.slice('/desktop/'.length),body.input));
      }
      if (request.method !== 'POST' || !reviewTools.has(url.pathname) && !(harness&&url.pathname==='/tools/manage_legal_work') && !['/tools/show_context_example', '/tools/render_voice_note', '/tools/remember_contract_context', '/tools/recall_contract_context', '/tools/read_contract', '/tools/read_contract_page', '/tools/redline_contract', '/tools/create_legal_draft', '/tools/list_review_skills', '/tools/get_review_skill'].includes(url.pathname)) return json(404, { error: 'Not found.' });
      const supplied = request.headers['x-orchid-api-key'];
      const legacyAuthenticated = typeof supplied === 'string' && equalSecret(supplied, workflow.config.webhookKey);
      const voiceRequest = url.pathname === '/tools/render_voice_note';
      const exampleRoute=url.pathname==='/tools/show_context_example';
      const exampleDenied=(reason:'authentication'|'sender'|'marker')=>{
        const diagnostic=JSON.stringify({event:'example_denied',reason,time:new Date().toISOString()});
        console.warn(diagnostic);
        try{writeFileSync(join(tmpdir(),'cleo-last-example-denial.json'),diagnostic,{mode:0o600});}
        catch{/* Diagnostics must not change authorization. */}
        return json(401,{error:'Unauthorized.'});
      };
      // A legacy key must never mask a partial or mixed signed request.
      if(exampleRoute&&supplied!==undefined&&
        (!legacyAuthenticated||request.headers['x-keiki-signature']!==undefined||
          request.headers['x-keiki-timestamp']!==undefined))return exampleDenied('authentication');
      const signedCandidate = supplied === undefined && identity && typeof request.headers['x-keiki-signature'] === 'string' && typeof request.headers['x-keiki-timestamp'] === 'string';
      const denied = () => {
        // Keyed fingerprint allows an operator to diagnose a mismatched credential without recording it.
        const diagnostic = JSON.stringify({ event: 'webhook_auth_denied', time: new Date().toISOString(), headerPresent: typeof supplied === 'string', credentialLength: typeof supplied === 'string' ? supplied.length : 0,
          fingerprint: typeof supplied === 'string' ? createHmac('sha256', workflow.config.downloadSecret).update(supplied).digest('hex') : null });
        console.warn(diagnostic);
        // Maritime's event log does not retain application stderr. Keep only the last safe diagnostic.
        try { writeFileSync(join(tmpdir(), 'cleo-last-webhook-auth.json'), diagnostic, { mode: 0o600 }); } catch { /* Authentication must still fail closed. */ }
        return json(401, { error: 'Unauthorized.' });
      };
      if (!legacyAuthenticated && !signedCandidate) return exampleRoute?exampleDenied('authentication'):denied();
      if (!request.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Use application/json.' });
      const {body,raw} = await readJson(request);
      const harnessRoute=url.pathname==='/tools/manage_legal_work';
      if(harnessRoute!==((body.input as any)?.workflow==='legal-v1')||
        (harnessRoute&&(!identity||request.headers['x-orchid-internal']==='true'||
          legacyAuthenticated&&(request.headers['x-keiki-signature']!==undefined||request.headers['x-keiki-timestamp']!==undefined))))return denied();
      const exampleMarker=(body.input as any)?.example_version;
      // Keiki signs the body independently of the URL. Reserve a marker for
      // examples and reject it on every other tool before authentication or binding.
      if(!exampleRoute&&exampleMarker!==undefined)return denied();
      if(exampleRoute){
        const configured=workflow.config.keikiIdentity;
        if(!configured)return exampleDenied('authentication');
        if(exampleMarker!=='hypothetical-v1')return exampleDenied('marker');
        if(legacyAuthenticated){
          if(!authenticateExampleSender(body,configured,true))return exampleDenied('sender');
        }else{
          if(!signedCandidate||!identity||!authenticateExample(raw,request,body,identity))
            return exampleDenied('sender');
          const replay=consumeDelivery(String(request.headers['x-keiki-signature']));
          if(replay)return json(replay,{error:replay===409?'Duplicate signed delivery.':'Retry later.'});
        }
        const current=++attempt;
        noteRoute('example_submitted',undefined,current);
        let page;
        try{page=examples.issue(body.input,{channel:'imessage',isDirect:true});}
        catch{
          noteRoute('example_invalid_or_unavailable',undefined,current);
          console.warn('example_delivery: invalid_or_unavailable');
          return json(422,{error:'Example unavailable. Answer in the selected reply format.'});
        }
        const result=exampleDelivery ? await exampleDelivery.deliver(body,configured,page).catch(error=>{
          noteRoute('example_failed',undefined,current);
          throw error;
        }) : page;
        const outcome='delivery' in result ? result.delivery : 'protected';
        const stage=['accepted','queued','unknown','front','protected'].includes(outcome)?outcome:'unknown';
        noteRoute('example_'+stage,undefined,current);
        console.info('example_delivery:',stage);
        return json(200,result);
      }
      if (voiceRequest && legacyAuthenticated &&
          (request.headers['x-keiki-signature'] !== undefined || request.headers['x-keiki-timestamp'] !== undefined))
        return denied();
      if (!legacyAuthenticated) {
        if (!identity || !(voiceRequest
          ? verifySignedToolBody(raw, request, identity.secret)
          : authenticateKeikiTool(raw, request, body, identity, workflow))) return denied();
        const replay=consumeDelivery(String(request.headers['x-keiki-signature']));
        if(replay)return json(replay,{error:replay===409?'Duplicate signed delivery.':'Retry later.'});
      }
      // Voice consumes only a script. Never register a group or a resumed turn
      // as a private sender, or reuse voice eligibility for any other tool.
      if (voiceRequest) {
        const conversation = identity && voiceConversation(body?.context, identity);
        if (!conversation || request.headers['x-orchid-internal'] === 'true')
          return json(403, { error: 'A valid iMessage conversation is required.' });
        if (!voice) return json(503, { error: 'Voice is unavailable. Reply once in text.' });
        const input = body.input as { spoken?: unknown } | undefined;
        try { return json(200, await voice.render(input?.spoken, conversation, workflow.config.publicUrl)); }
        catch (error) {
          if (error instanceof VoiceError) return json(422, { error: error.message });
          return json(503, { error: 'Voice generation failed. Reply once in text.' });
        }
      }
      let owner: string;
      try { owner = await workflow.registerSender(body); }
      catch (error) {
        const context = body?.context;
        const phone = context?.phone;
        const diagnostic = JSON.stringify({ event: 'webhook_context_denied', time: new Date().toISOString(),
          bodyFields: body && typeof body === 'object' ? Object.keys(body) : [],
          contextFields: context && typeof context === 'object' ? Object.keys(context) : [],
          channel: typeof context?.channel === 'string' && /^[a-zA-Z_-]{1,40}$/.test(context.channel) ? context.channel : typeof context?.channel,
          internal: context?.internal === true, internalType: typeof context?.internal,
          phoneType: typeof phone, phoneLength: typeof phone === 'string' ? phone.length : 0 });
        try { writeFileSync(join(tmpdir(), 'cleo-last-webhook-context.json'), diagnostic, { mode: 0o600 }); } catch { /* Denial is unchanged. */ }
        throw error;
      }
      // Only after webhook authentication and sender verification. Keiki labels
      // direct iMessage worker turns as sms on the pinned iMessage gateway.
      // Keep plain SMS without that gateway out of cards and approvals.
      const source = body.context?.channel;
      const context = identity && typeof source === 'object' && source?.channel === 'sms' &&
        source.isDirect === true && source.gateway === identity.line
        ? { ...body.context, channel: { ...source, channel: 'imessage' } }
        : body.context;
      const draftCaller = (): DraftSkillCaller => ({
        owner, agent: workflow.config.keikiIdentity?.agentId ?? '',
        line: workflow.config.keikiIdentity?.line ?? '',
        auth: legacyAuthenticated ? 'webhook' : 'signed',
        messageId: typeof source === 'object' && typeof source?.messageId === 'string' && source.messageId
          ? source.messageId : null,
      });
      if(harnessRoute&&harness){
        if(!privateDraftTurn(context)){noteRoute('private_turn_rejected');return denied();}
        const current=++attempt;
        noteRoute('submitted',undefined,current);
        let reason:HarnessUnverifiedReason|undefined;
        const result=await harness.submit(draftCaller(),body.input,typeof source==='object'?source?.inboundText:undefined,
          value=>{reason=value;}).catch(error=>{noteRoute('submission_failed',undefined,current);throw error;});
        const status=String(result.status);
        noteRoute(['queued','recorded','clarify','unverified','resolve_work','failed','acknowledgment'].includes(status)?status:'status_check',reason,current);
        return json(200,result);
      }
      if (url.pathname==='/tools/create_legal_draft') {
        const input=body.input as Record<string,unknown>;
        if(input?.destination==='matter'){
          if(!review||!identity||!input.matter_id)return json(200,revisit('Resolve the verified private Drive matter first.'));
          return json(200,await review.tool(workflow.owner(body),'review_draft',input,context));
        }
        if(harness){
          noteRoute('legacy_standalone_rejected');
          return json(200,revisit('No work started. Call manage_legal_work with workflow legal-v1 now for verified standalone drafting and revisions.'));
        }
        if(input?.matter_id!==undefined||input?.draft_token!==undefined||input?.sources!==undefined
          ||(identity&&input?.destination!=='standalone'))
          return json(200,revisit('Use destination=matter for a Drive review or standalone only for a separate new document.'));
        const draft=validateDraft(input?.draft);
        const blocked=draftSkills.check(input?.draft_type,draft.title,input?.draft_skill_receipts,draftCaller());
        if(blocked)return json(200,blocked);
        const gaps=draftGaps(draft);
        if(gaps.length)return json(200,repairDraft(gaps));
      }
      if (reviewTools.has(url.pathname)) {
        if (!review) return json(200,{status:'not_configured',instruction:'Private review is unavailable. Do not request confidential uploads in chat.'});
        if (!body.input || typeof body.input!=='object' || Array.isArray(body.input)) return json(400,{error:'Expected review input.'});
        const owner=workflow.owner(body),action=url.pathname.slice(7);
        if(review.web&&!identity)return json(403,{error:'Direct identity required.'});
        const result=await review.tool(owner,action,body.input,context);
        if(result&&'approval_input' in result){
          if(!review.web)return json(503,{error:'Private page unavailable.'});
          const input=result.approval_input;
          return json(200,await review.web.offer(await review.db.owned(owner,input.matter_id),input,context));
        }
        // Drive destinations and setup status must never be packaged as a public checklist.
        if(result&&'connected' in result)return json(200,result);
        const visual=cards.attach(action,result,context?.channel,owner);
        return json(200,routeVisual(visual,workflow.config.publicUrl,body.input.delivery,context?.channel));
      }
      if (url.pathname === '/tools/remember_contract_context' || url.pathname === '/tools/recall_contract_context') {
        return json(200, await workflow.contractContext(body, url.pathname === '/tools/remember_contract_context'));
      }
      if (url.pathname === '/tools/list_review_skills' || url.pathname === '/tools/get_review_skill') {
        if (!body.input || typeof body.input !== 'object' || Array.isArray(body.input)) throw new DocumentError('Provide a skill input object.');
        if (url.pathname === '/tools/list_review_skills') {
          if (Object.hasOwn(body.input,'draft_type')) return json(200,draftSkillRoute((body.input as Record<string,unknown>).draft_type));
          return json(200,await skills.list(body.input));
        }
        return json(200,await draftSkills.retrieve(body.input.skill_id,draftCaller(),()=>skills.get(body.input)));
      }
      if (url.pathname === '/tools/read_contract') {
        const attachments = body.context?.attachments;
        const id = body.input?.attachment_id;
        const file = attachments && typeof id === 'string' && Object.hasOwn(attachments, id) ? attachments[id] : undefined;
        // Last-request shape only: never retain names, IDs, signed URLs, text or phone numbers.
        const diagnostic = JSON.stringify({ event: 'attachment_intake', time: new Date().toISOString(),
          attachmentsPresent: !!attachments, attachmentCount: attachments ? Object.keys(attachments).length : 0,
          selectedAttachmentPresent: !!file, filenamePresent: typeof file?.filename === 'string' && !!file.filename.trim(),
          mimeTypePresent: typeof file?.mime_type === 'string' && !!file.mime_type.trim(),
          downloadUrlPresent: typeof file?.url === 'string' && !!file.url.trim(), checksumPresent: !!file?.sha256 });
        try { writeFileSync(join(tmpdir(), 'cleo-last-attachment-intake.json'), diagnostic, { mode: 0o600 }); } catch { /* Intake continues without diagnostics. */ }
      }
      if(harness&&url.pathname==='/tools/redline_contract'){
        if(!privateDraftTurn(context)||request.headers['x-orchid-internal']==='true')return denied();
        const original=await workflow.store.getSource(body.input?.source_id??'',owner);
        if(!original||!await harness.reviewRedline(draftCaller(),original.bytes,
          {sourceSha256:body.input?.source_sha256??'',changes:body.input?.changes??[]}))
          return json(200,revisit('Independent redline verification failed. Check the original file and requested edits.'));
      }
      const draftOrRedline=url.pathname==='/tools/create_legal_draft'||url.pathname==='/tools/redline_contract';
      const drive=draftOrRedline&&identity&&request.headers['x-orchid-internal']!=='true'
        ?await prepareDraftSave(review,workflow.owner(body),body.input?.drive_scope,body.input?.skip_drive,context,
          url.pathname==='/tools/redline_contract'&&!!workflow.google):undefined;
      const result = url.pathname === '/tools/create_legal_draft' ? await workflow.draft(body,drive)
        : url.pathname === '/tools/read_contract' ? await workflow.read(body)
        : url.pathname === '/tools/read_contract_page' ? await workflow.pageSource(body) : await workflow.revise(body,drive);
      return json(200, result);
    } catch (error) {
      // Do not put contract text, signed download URLs or credentials into logs.
      if (error instanceof DocumentError) return json(422, { error: error.message });
      console.error('Cleo request failed. Check provider availability and deployment configuration.');
      return json(503, { error: 'Operation not confirmed. Retry reading the source before requesting another redline.' });
    }
  });
  return server;
}
