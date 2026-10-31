import { createHmac, timingSafeEqual } from 'node:crypto';
import { DocumentError, inspectDocx, MAX_FILE_BYTES, redlineDocx, sha256, type Replacement } from './docx.ts';
import type { Store, Source } from './store.ts';
import { importDocument, SUPPORTED_EXTENSIONS } from './import-document.ts';
import { extname } from 'node:path';
import { createDraftDocx, validateDraft } from './draft-docx.ts';
import { createReviewPdf } from './review-pdf.ts';

export type ToolAttachment = { filename?: string | null; url?: string; sha256?: string; mime_type?: string };
const MIME_EXTENSIONS: Record<string, string> = {
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'text/html': '.html', 'text/plain': '.txt', 'text/markdown': '.md',
};
export function attachmentFilename(file: ToolAttachment) {
  const filename = typeof file.filename === 'string' ? file.filename.trim() : '';
  const extension = extname(filename).toLowerCase();
  if (SUPPORTED_EXTENSIONS.includes(extension)) return filename;
  // Keiki explicitly allows a null filename. A declared MIME type can select a parser;
  // that parser still validates the actual bytes, and the download origin stays restricted.
  const mime = typeof file.mime_type === 'string' ? file.mime_type.split(';')[0].trim().toLowerCase() : '';
  const inferred = Object.hasOwn(MIME_EXTENSIONS, mime) ? MIME_EXTENSIONS[mime] : undefined;
  if (!extension && inferred) return (filename || 'attachment') + inferred;
  throw new DocumentError('The attachment format could not be identified. Supported files: DOCX, DOC, PDF, HTML, HTM, PPTX, PPT, TXT and MD.');
}
export type ToolRequest = {
  input: { attachment_id?: string; source_id?: string; source_sha256?: string; offset?: number; changes?: Replacement[]; query?: string; skill_id?: string; draft?: unknown };
  context: { phone?: string; channel?: string | { channel?: string; isDirect?: boolean }; internal?: boolean; attachments?: Record<string, ToolAttachment> };
};
export type Config = { webhookKey: string; downloadSecret: string; publicUrl: string; allowedSenders: string[]; attachmentOrigins: string[] };
export function equalSecret(a: string, b: string) {
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export class Workflow {
  store: Store; config: Config; fetch: typeof fetch;
  constructor(store: Store, config: Config, fetchImpl = fetch) {
    if (config.webhookKey.length < 24 || config.downloadSecret.length < 32 || !config.allowedSenders.length || !config.attachmentOrigins.length) throw new Error('Configure webhook authentication, download secret, allowed sender and attachment origins before starting.');
    const base = new URL(config.publicUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('PUBLIC_URL must be an HTTPS origin.');
    for (const origin of config.attachmentOrigins) {
      const url = new URL(origin);
      if (url.protocol !== 'https:' || url.origin !== origin) throw new Error('Attachment origins must be exact HTTPS origins.');
    }
    this.store = store; this.config = config; this.fetch = fetchImpl;
  }
  owner(request: ToolRequest) {
    const context = request?.context;
    // Keiki's current ChannelEnvelope nests its channel name; older webhooks used a string.
    const envelope = context?.channel;
    const channel = typeof envelope === 'string' ? envelope : envelope?.channel;
    if (context?.internal || !['imessage', 'sms'].includes(channel ?? '') || (typeof envelope === 'object' && envelope?.isDirect === false)
      || !context?.phone || !this.config.allowedSenders.includes(context.phone)) throw new DocumentError('This tool is restricted to the configured iMessage tester.');
    return createHmac('sha256', this.config.downloadSecret).update(context.phone).digest('hex');
  }
  async read(request: ToolRequest) {
    const owner = this.owner(request);
    const input = request.input;
    if (!input || typeof input.attachment_id !== 'string') throw new DocumentError('Choose a current conversation attachment.');
    const attachments = request.context.attachments;
    const file = attachments && Object.hasOwn(attachments, input.attachment_id) ? attachments[input.attachment_id] : undefined;
    if (!file || typeof file !== 'object') throw new DocumentError('Keiki did not supply the selected attachment to the document reader. Use the attachment ID from this conversation; if it is unavailable, ask the user to reattach the file. This is not a PDF conversion failure.');
    if (typeof file.url !== 'string' || !file.url.trim()) throw new DocumentError('Keiki supplied no download link for this attachment. Ask the user to reattach the file.');
    const filename = attachmentFilename(file);
    let url: URL;
    try { url = new URL(file.url); } catch { throw new DocumentError('The attachment download link is invalid. Ask the user to reattach the file.'); }
    if (url.protocol !== 'https:' || url.username || url.password || !this.config.attachmentOrigins.includes(url.origin)) throw new DocumentError('Attachment storage origin is not configured.');
    const response = await this.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!response.ok || !response.body) throw new DocumentError('Attachment download failed; resend the file if its link expired.');
    const chunks: Uint8Array[] = []; let length = 0;
    for await (const chunk of response.body) {
      length += chunk.length;
      if (length > MAX_FILE_BYTES) throw new DocumentError('Documents must be at most 10 MB.');
      chunks.push(chunk);
    }
    const originalBytes = Buffer.concat(chunks), originalSha256 = sha256(originalBytes);
    if (file.sha256 && file.sha256 !== originalSha256) throw new DocumentError('Attachment checksum mismatch.');
    const id = extname(filename).toLowerCase() === '.docx' ? originalSha256 : sha256(JSON.stringify(['text-import-v2', extname(filename).toLowerCase(), originalSha256]));
    let source = await this.store.getSource(id, owner);
    if (!source) {
      const imported = await importDocument(originalBytes, filename);
      await this.store.saveSource({ id, owner, bytes: imported.bytes, filename, originalBytes: imported.metadata.converted ? originalBytes : undefined, metadata: imported.metadata });
      source = await this.store.getSource(id, owner);
    }
    if (!source) throw new Error('Source persistence verification failed.');
    return this.sourcePage(source, input.offset);
  }
  async pageSource(request: ToolRequest) {
    const owner = this.owner(request);
    if (!request.input || typeof request.input.source_id !== 'string') throw new DocumentError('Provide the source_id returned by read_contract.');
    const source = await this.store.getSource(request.input.source_id ?? '', owner);
    if (!source) throw new DocumentError('Source not found in this conversation owner’s records.');
    return this.sourcePage(source, request.input.offset);
  }
  async sourcePage(source: Source, offset = 0) {
    const inspected = await inspectDocx(source.bytes);
    if (source.metadata?.converted) {
      inspected.coverage.scope = source.metadata.warnings.join(' ');
      inspected.paragraphs.slice(0, 3).forEach(p => { p.editable = false; });
    }
    return { ...this.page(source.id, inspected, offset), import: source.metadata ?? { format: 'docx', converted: false } };
  }
  page(id: string, inspected: Awaited<ReturnType<typeof inspectDocx>>, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > inspected.paragraphs.length) throw new DocumentError('Invalid paragraph offset.');
    const paragraphs = []; let count = 0, cursor = offset;
    while (cursor < inspected.paragraphs.length && paragraphs.length < 40) {
      const p = inspected.paragraphs[cursor];
      if (p.text.length > 16_000) throw new DocumentError('A paragraph is too long for this first slice.');
      if (count + p.text.length > 16_000) break;
      paragraphs.push(p); count += p.text.length; cursor++;
    }
    return { source_id: id, source_sha256: inspected.sourceSha256, coverage: inspected.coverage, paragraphs, total_paragraphs: inspected.paragraphs.length, next_offset: cursor < inspected.paragraphs.length ? cursor : null };
  }
  async revise(request: ToolRequest) {
    const owner = this.owner(request), input = request.input;
    if (!input || typeof input.source_id !== 'string') throw new DocumentError('Provide the source_id returned by read_contract.');
    const source = await this.store.getSource(input.source_id ?? '', owner);
    if (!source) throw new DocumentError('Source not found in this conversation owner’s records.');
    if (source.metadata?.converted && input.changes?.some(c => /^p[0-2]$/.test(c.paragraphId))) throw new DocumentError('Keep the conversion disclosure intact.');
    const plan = { sourceSha256: input.source_sha256 ?? '', changes: input.changes ?? [] };
    const id = sha256(JSON.stringify(['precise-redline-v2', source.id, plan]));
    let output = await this.store.getOutput(id, owner);
    if (!output) {
      const result = await redlineDocx(source.bytes, plan);
      const previewBytes = await createReviewPdf(result.bytes);
      await this.store.saveOutput({ id, owner, sourceId: source.id, filename: source.metadata?.converted ? 'Cleo-converted-redline.docx' : 'Cleo-redlined.docx', bytes: result.bytes, plan, outputSha256: result.outputSha256, previewBytes, previewSha256: sha256(previewBytes) });
      output = await this.store.getOutput(id, owner);
    }
    if (!output || sha256(output.bytes) !== output.outputSha256) throw new Error('Output persistence verification failed.');
    if (!output.previewBytes || sha256(output.previewBytes) !== output.previewSha256) throw new Error('Preview persistence verification failed.');
    const expires = Math.floor(Date.now() / 1000) + 900;
    const signature = this.sign(id, owner, expires);
    return { status: 'verified_tracked_changes', import: source.metadata ?? { format: 'docx', converted: false }, filename: output.filename, output_sha256: output.outputSha256, change_count: output.plan.changes.length, comment_count: output.plan.changes.length,
      download_url: `${this.config.publicUrl.replace(/\/$/, '')}/files/${id}?owner=${owner}&expires=${expires}&signature=${signature}`,
      preview_filename: 'Cleo-redline-review.pdf', preview_sha256: output.previewSha256,
      preview_download_url: `${this.config.publicUrl.replace(/\/$/, '')}/previews/${id}?owner=${owner}&expires=${expires}&signature=${this.sign('preview:' + id, owner, expires)}`,
      delivery_status: 'not_sent', instruction: 'Return BOTH files to this same conversation: Word for accepting/rejecting edits and comments; PDF for visibly marked text review on a phone. Prefer send_file attachments if supported. If the line reports direct uploads unsupported, send both exact signed download URLs instead; do not retry an unsupported upload or claim attachments were sent. The PDF is a text comparison, not a format-preserving copy.' };
  }
  sign(id: string, owner: string, expires: number) { return createHmac('sha256', this.config.downloadSecret).update(JSON.stringify([id, owner, expires])).digest('hex'); }
  async draft(request: ToolRequest) {
    const owner = this.owner(request), input = validateDraft(request.input?.draft);
    const id = sha256(JSON.stringify(['draft-v1', input]));
    let output = await this.store.getDraft(id, owner);
    if (!output) {
      const result = await createDraftDocx(input);
      await this.store.saveDraft({ id, owner, input, bytes: result.bytes, filename: 'Cleo-draft.docx', outputSha256: result.outputSha256 });
      output = await this.store.getDraft(id, owner);
    }
    if (!output || sha256(output.bytes) !== output.outputSha256) throw new Error('Draft persistence verification failed.');
    const expires = Math.floor(Date.now() / 1000) + 900;
    return { status: 'generated_draft', filename: output.filename, output_sha256: output.outputSha256,
      download_url: `${this.config.publicUrl.replace(/\/$/, '')}/drafts/${id}?owner=${owner}&expires=${expires}&signature=${this.sign('draft:' + id, owner, expires)}`,
      checks: { text_roundtrip: true, persisted_checksum: true, legal_accuracy: 'not_verified', visual_layout: 'not_reviewed' },
      delivery_status: 'not_sent', instruction: 'This is a new draft, not a redline, signed document or legal clearance. Review layout if rendering is available. Return this exact file only to the requesting conversation, using send_file if supported or the exact signed download link when uploads are unsupported. Do not claim an attachment was sent when sharing a link.' };
  }
  async download(url: URL) {
    const id = url.pathname.split('/').at(-1) ?? '', owner = url.searchParams.get('owner') ?? '';
    const draft = url.pathname.startsWith('/drafts/');
    const preview = url.pathname.startsWith('/previews/');
    const expires = Number(url.searchParams.get('expires')), signature = url.searchParams.get('signature') ?? '';
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isSafeInteger(expires) || expires <= now || expires > now + 900 || !equalSecret(signature, this.sign(draft ? 'draft:' + id : preview ? 'preview:' + id : id, owner, expires))) throw new DocumentError('Download link is invalid or expired.');
    const output = draft ? await this.store.getDraft(id, owner) : await this.store.getOutput(id, owner);
    if (!output) throw new DocumentError('File not found.');
    if (preview) {
      const review = output as import('./store.ts').Output;
      if (!review.previewBytes || !review.previewSha256 || sha256(review.previewBytes) !== review.previewSha256) throw new Error('Saved preview checksum mismatch.');
      return { ...output, bytes: review.previewBytes, filename: 'Cleo-redline-review.pdf', outputSha256: review.previewSha256 };
    }
    if (sha256(output.bytes) !== output.outputSha256) throw new Error('Saved file checksum mismatch.');
    return output;
  }
}
