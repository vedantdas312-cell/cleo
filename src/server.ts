import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, type IncomingMessage } from 'node:http';
import { DocumentError } from './docx.ts';
import { Workflow, equalSecret, type ToolRequest } from './workflow.ts';
import { LegalSkillLibrary } from './legal-skills.ts';
import { voicePlayer, audioRange } from './voice-player.ts';

async function readJson(request: IncomingMessage): Promise<ToolRequest> {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new DocumentError('Tool request is too large.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString()); }
  catch { throw new DocumentError('Send valid JSON.'); }
}

export function createApp(workflow: Workflow, skills = new LegalSkillLibrary()) {
  return createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value));
    };
    try {
      const url = new URL(request.url ?? '/', workflow.config.publicUrl);
      if (request.method === 'GET' && url.pathname === '/health') return json(200, { ok: true, service: 'cleo-redlines', revision: process.env.CLEO_BUILD_SHA ?? 'development' });
      if (['GET','HEAD'].includes(request.method ?? '') && url.pathname.startsWith('/voice/')) {
        const bytes = workflow.voiceDownload(url);
        response.setHeader('Referrer-Policy','no-referrer');
        response.setHeader('X-Robots-Tag','noindex, nofollow');
        if (url.searchParams.get('play') === '1') {
          response.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"});
          response.end(request.method==='HEAD' ? undefined : voicePlayer(url)); return;
        }
        let range;
        try { range = request.method==='HEAD' ? null : audioRange(request.headers.range,bytes.length); }
        catch { response.writeHead(416,{'Content-Range':`bytes */${bytes.length}`});response.end();return; }
        response.writeHead(range ? 206 : 200, {'Content-Type':'audio/wav','Content-Disposition':'inline; filename="Cleo-voice.wav"','Accept-Ranges':'bytes',
          'Content-Length':range ? range.end-range.start+1 : bytes.length,...(range ? {'Content-Range':`bytes ${range.start}-${range.end}/${bytes.length}`} : {})});
        response.end(request.method==='HEAD' ? undefined : range ? bytes.subarray(range.start,range.end+1) : bytes); return;
      }
      if (request.method === 'GET' && (url.pathname.startsWith('/files/') || url.pathname.startsWith('/drafts/') || url.pathname.startsWith('/previews/'))) {
        const file = await workflow.download(url);
        const filename = ['Cleo-draft.docx', 'Cleo-redlined.docx', 'Cleo-converted-redline.docx', 'Cleo-redline-review.pdf'].includes(file.filename) ? file.filename : 'Cleo-document.docx';
        response.writeHead(200, { 'Content-Type': filename.endsWith('.pdf') ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': `attachment; filename="${filename}"` });
        response.end(file.bytes); return;
      }
      if (request.method === 'POST' && ['/desktop/meeting','/desktop/list','/desktop/resolve','/desktop/recall','/desktop/remember'].includes(url.pathname)) {
        const supplied = request.headers['x-cleo-desktop-key'];
        if (!workflow.config.desktopToken || typeof supplied !== 'string' || !equalSecret(supplied,workflow.config.desktopToken)) return json(401,{error:'Unauthorized.'});
        if (!request.headers['content-type']?.startsWith('application/json')) return json(415,{error:'Use application/json.'});
        const body = await readJson(request);
        return json(200,await workflow.desktopContext(url.pathname.slice('/desktop/'.length),body.input));
      }
      if (request.method !== 'POST' || !['/tools/create_voice_note', '/tools/create_meeting_link', '/tools/remember_contract_context', '/tools/recall_contract_context', '/tools/read_contract', '/tools/read_contract_page', '/tools/redline_contract', '/tools/create_legal_draft', '/tools/list_review_skills', '/tools/get_review_skill'].includes(url.pathname)) return json(404, { error: 'Not found.' });
      const supplied = request.headers['x-orchid-api-key'];
      if (typeof supplied !== 'string' || !equalSecret(supplied, workflow.config.webhookKey)) {
        // Keyed fingerprint allows an operator to diagnose a mismatched credential without recording it.
        const diagnostic = JSON.stringify({ event: 'webhook_auth_denied', time: new Date().toISOString(), headerPresent: typeof supplied === 'string', credentialLength: typeof supplied === 'string' ? supplied.length : 0,
          fingerprint: typeof supplied === 'string' ? createHmac('sha256', workflow.config.downloadSecret).update(supplied).digest('hex') : null });
        console.warn(diagnostic);
        // Maritime's event log does not retain application stderr. Keep only the last safe diagnostic.
        try { writeFileSync(join(tmpdir(), 'cleo-last-webhook-auth.json'), diagnostic, { mode: 0o600 }); } catch { /* Authentication must still fail closed. */ }
        return json(401, { error: 'Unauthorized.' });
      }
      if (!request.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'Use application/json.' });
      const body = await readJson(request);
      try { workflow.owner(body); }
      catch (error) {
        const context = body?.context;
        const phone = context?.phone;
        const diagnostic = JSON.stringify({ event: 'webhook_context_denied', time: new Date().toISOString(),
          bodyFields: body && typeof body === 'object' ? Object.keys(body) : [],
          contextFields: context && typeof context === 'object' ? Object.keys(context) : [],
          channel: typeof context?.channel === 'string' && /^[a-zA-Z_-]{1,40}$/.test(context.channel) ? context.channel : typeof context?.channel,
          internal: context?.internal === true, internalType: typeof context?.internal,
          phoneType: typeof phone, phoneLength: typeof phone === 'string' ? phone.length : 0,
          exactSenderMatch: typeof phone === 'string' && workflow.config.allowedSenders.includes(phone),
          numericSenderMatch: typeof phone === 'string' && workflow.config.allowedSenders.some(s => s.replace(/\D/g, '') === phone.replace(/\D/g, '')) });
        try { writeFileSync(join(tmpdir(), 'cleo-last-webhook-context.json'), diagnostic, { mode: 0o600 }); } catch { /* Denial is unchanged. */ }
        throw error;
      }
      if (url.pathname === '/tools/create_meeting_link') return json(200,await workflow.meeting(body));
      if (url.pathname === '/tools/create_voice_note') return json(200,await workflow.voiceNote(body));
      if (url.pathname === '/tools/remember_contract_context' || url.pathname === '/tools/recall_contract_context') {
        return json(200, await workflow.contractContext(body, url.pathname === '/tools/remember_contract_context'));
      }
      if (url.pathname === '/tools/list_review_skills' || url.pathname === '/tools/get_review_skill') {
        workflow.owner(body);
        if (!body.input || typeof body.input !== 'object' || Array.isArray(body.input)) throw new DocumentError('Provide a skill input object.');
        return json(200, url.pathname === '/tools/list_review_skills' ? await skills.list(body.input) : await skills.get(body.input));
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
      const result = url.pathname === '/tools/create_legal_draft' ? await workflow.draft(body)
        : url.pathname === '/tools/read_contract' ? await workflow.read(body)
        : url.pathname === '/tools/read_contract_page' ? await workflow.pageSource(body) : await workflow.revise(body);
      return json(200, result);
    } catch (error) {
      // Do not put contract text, signed download URLs or credentials into logs.
      if (error instanceof DocumentError) return json(422, { error: error.message });
      console.error('Cleo request failed. Check provider availability and deployment configuration.');
      return json(503, { error: 'Operation not confirmed. Retry reading the source before requesting another redline.' });
    }
  });
}
