import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const chunkSize = 1024 * 1024;
export const formats = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain', csv: 'text/csv',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime',
};
export type Upload = { id: string; name: string; size: number; mime: string };
// driveId is the receipt's Google file ID. sharedDrive is the tester boundary.
export type Stored = { matterFolder?: string; sharedDrive: string; driveId: string; sha256: string; revision: string; folder: string; size: number };
export type ReadBlock = (offset: number) => Promise<Buffer>;
export class Rejected extends Error {}

function configured(value: unknown): asserts value {
  if (!value) throw new Error('Intake storage unavailable');
}
export function secureOrigin(value = '') {
  const u = new URL(value);
  configured(u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash && u.pathname === '/');
  return u.origin;
}
export function key(env: NodeJS.ProcessEnv) {
  configured(env.INTAKE_SECRET && env.INTAKE_SECRET.length >= 32);
  return createHash('sha256').update('intake-storage:').update(env.INTAKE_SECRET).digest();
}

export async function scan(env: NodeJS.ProcessEnv, file: Upload, block: ReadBlock) {
  if (env.INTAKE_SCAN_MODE === 'clamav') {
    const { localScan } = await import('./local-scan.ts');
    return localScan(file, block);
  }
  configured(!env.INTAKE_SCAN_MODE || env.INTAKE_SCAN_MODE === 'remote');
  const url = new URL(env.INTAKE_SCAN_URL ?? '');
  configured(url.protocol === 'https:' && !url.username && !url.password && !url.hash && !url.search && env.INTAKE_SCAN_TOKEN);
  const digest = createHash('sha256');
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (offset === file.size) return controller.close();
      const bytes = await block(offset);
      configured(bytes.length === Math.min(chunkSize, file.size - offset));
      digest.update(bytes);
      offset += bytes.length;
      controller.enqueue(bytes);
    },
  });
  const init: RequestInit & { duplex: 'half' } = {
    method: 'POST', redirect: 'error', body, duplex: 'half', signal: AbortSignal.timeout(120_000),
    headers: { Authorization: 'Bearer ' + env.INTAKE_SCAN_TOKEN, 'Content-Type': 'application/octet-stream',
      'Content-Length': String(file.size), 'X-Expected-Mime': file.mime },
  };
  const result = await fetch(url, init);
  configured(result.status === 200 && offset === file.size);
  const verdict = await result.json();
  const sha = digest.digest('hex');
  configured(verdict?.sha256 === sha);
  if (verdict.clean === false || verdict.encrypted === true || verdict.safeStructure === false ||
      (typeof verdict.mime === 'string' && verdict.mime !== file.mime)) throw new Rejected();
  configured(verdict.clean === true && verdict.encrypted === false && verdict.safeStructure === true && verdict.mime === file.mime);
  return sha;
}

const api = 'https://www.googleapis.com/drive/v3/files';
const uploadApi = 'https://www.googleapis.com/upload/drive/v3/files';
const drives = 'https://www.googleapis.com/drive/v3/drives';
const oauth = 'https://oauth2.googleapis.com/token';
const fields = 'id,parents,driveId,trashed,mimeType,size,sha256Checksum,headRevisionId,appProperties';
const folderMime = 'application/vnd.google-apps.folder';
function id(value: string) {
  configured(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(value));
  return value;
}
export class Vault {
  private env: NodeJS.ProcessEnv;
  private access?: { token: string; until: number; email: string };
  constructor(env: NodeJS.ProcessEnv) { this.env = env; }

  private account() {
    const { client_id,client_secret,refresh_token,email } = JSON.parse(this.env.INTAKE_DRIVE_OAUTH_JSON || '{}');
    configured([client_id,client_secret,refresh_token,email].every(v => typeof v === 'string' && v && !/\s/.test(v)));
    const approved = (this.env.INTAKE_DRIVE_ADMINS ?? '').split(',').map(x => x.trim().toLowerCase());
    configured(approved.includes(email.toLowerCase()) && !/@(?:gmail|googlemail)\.com$/i.test(email));
    return { client_id,client_secret,refresh_token,email:email.toLowerCase() as string };
  }

  principal() { return this.account().email; }

  private async token() {
    const { client_id,client_secret,refresh_token,email } = this.account();
    if (this.access && this.access.email === email && Date.now() < this.access.until) return this.access.token;
    const result = await fetch(oauth, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
      body: new URLSearchParams({ grant_type: 'refresh_token',client_id,client_secret,refresh_token }) });
    configured(result.ok);
    const data = await result.json();
    configured(typeof data.access_token === 'string' && data.access_token);
    // Verify the identity behind the refresh token before reading or writing any Drive resource.
    const about = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {
      headers: { Authorization: 'Bearer ' + data.access_token }, redirect: 'error', signal: AbortSignal.timeout(15_000)
    });
    configured(about.ok && (await about.json()).user?.emailAddress?.toLowerCase() === email);
    this.access = { email,token:data.access_token,until:Date.now() + (Math.min(3600, Number(data.expires_in)) - 120) * 1000 };
    return this.access.token;
  }

  private async request(url: string, init: RequestInit = {}) {
    const target = new URL(url);
    configured(target.origin === 'https://www.googleapis.com' && !target.username && !target.password &&
      (target.pathname === '/drive/v3/drives' || target.pathname === '/drive/v3/files' || target.pathname.startsWith('/drive/v3/files/') || target.pathname === '/upload/drive/v3/files'));
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + await this.token());
    const response = await fetch(target, { ...init, headers, redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    if (response.status === 401) this.access = undefined;
    return response;
  }

  private async privateAccess(file: string, root = false) {
    const response = await this.request(api + '/' + id(file) +
      '/permissions?supportsAllDrives=true&pageSize=100&fields=nextPageToken,permissions(type,emailAddress,deleted,role)');
    configured(response.ok);
    const acl = await response.json();
    const [p] = acl.permissions ?? [];
    configured(!acl.nextPageToken && acl.permissions?.length === 1 && p.type === 'user' && !p.deleted &&
      p.emailAddress?.toLowerCase() === this.principal() && (!root || p.role === 'organizer'));
  }

  async createDrive(requestId: string) {
    configured(/^[a-f0-9-]{36}$/.test(requestId));
    const name = 'Intake ' + requestId;
    const result = await this.request(drives + '?requestId=' + requestId + '&fields=id,name', {
      method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({name})
    });
    let sharedDrive: string;
    if (result.status === 409) {
      // Google can return 409 after a successful creation and a lost acknowledgement.
      // Only recover one exact opaque name, scoped to this user, never domain-wide.
      const candidates: string[] = [];
      let pageToken = '';
      for (let page = 0; page < 50; page++) {
        const query = new URLSearchParams({pageSize:'100',fields:'nextPageToken,drives(id,name)'});
        if (pageToken) query.set('pageToken',pageToken);
        const response = await this.request(drives + '?' + query);
        configured(response.ok);
        const list = await response.json();
        for (const drive of list.drives ?? []) if (drive.name === name) candidates.push(id(drive.id));
        pageToken = list.nextPageToken;
        if (!pageToken) break;
      }
      configured(!pageToken && candidates.length === 1);
      sharedDrive = candidates[0];
    } else {
      configured(result.ok);
      const drive = await result.json();
      configured(drive.name === name);
      sharedDrive = id(drive.id);
    }
    await this.privateAccess(sharedDrive,true);
    return sharedDrive;
  }

  private async inspect(sharedDrive: string, file: string, missingOk = false) {
    const response = await this.request(api + '/' + id(file) + '?supportsAllDrives=true&fields=' + fields);
    if (missingOk && response.status === 404) return null;
    configured(response.ok);
    const info = await response.json();
    configured(info.id === file && info.trashed === false && info.driveId === id(sharedDrive));
    await this.privateAccess(file);
    return info;
  }

  async folder(sharedDrive: string, folder: string, create = false, matterFolder?:string, name=folder):Promise<string> {
    const parent = matterFolder ? await this.folder(sharedDrive,matterFolder) : sharedDrive;
    if (!matterFolder) await this.privateAccess(sharedDrive,true);
    if (create) {
      // Persist the pre-allocated folder ID first. A retry after a crash can
      // return 409. Validate the existing resource before accepting it.
      const result = await this.request(api + '?supportsAllDrives=true&fields=id', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id:id(folder),name,mimeType:folderMime,parents:[parent] }),
      });
      configured(result.status === 409 || (result.ok && (await result.json()).id === folder));
    }
    const info = await this.inspect(sharedDrive,folder);
    configured(info.parents?.length === 1 && info.parents[0] === parent && info.mimeType === folderMime);
    return folder;
  }

  async allocate() {
    const result = await this.request(api + '/generateIds?count=1&space=drive');
    configured(result.ok);
    return id((await result.json()).ids?.[0]);
  }

  async check(file: Omit<Stored, 'revision'> & { revision?: string }, missingOk = false) {
    const info = await this.inspect(file.sharedDrive, file.driveId, missingOk);
    if (!info) return null;
    configured(info.parents?.length === 1 && info.parents[0] === file.folder && Number(info.size) === file.size && info.sha256Checksum === file.sha256 &&
      (!file.revision || info.headRevisionId === file.revision));
    return id(info.headRevisionId);
  }

  // A resumable URI is a credential. Bind the encrypted value to one Google file.
  private seal(uri: string, driveId: string) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(this.env), iv);
    cipher.setAAD(Buffer.from(driveId));
    const bytes = Buffer.concat([cipher.update(uri), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64');
  }
  private open(value: string, driveId: string) {
    const data = Buffer.from(value, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key(this.env), data.subarray(0,12));
    cipher.setAAD(Buffer.from(driveId));
    cipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
  }

  async transfer(file: Upload & Omit<Stored, 'revision'>, block: ReadBlock, sealed: string | null, save: (value: string) => Promise<void>) {
    await this.folder(file.sharedDrive,file.folder,false,file.matterFolder);
    const existing = await this.check(file, true);
    if (existing) return existing;
    let uri = sealed ? this.open(sealed, file.driveId) : '';
    let offset = 0;
    const put = async (range: string, bytes?: Buffer) => {
      const result = await this.request(uri, { method: 'PUT', body: bytes ? new Uint8Array(bytes) : '',
        headers: { 'Content-Range': 'bytes ' + range + '/' + file.size, 'Content-Type': file.mime } });
      if (result.status === 404 || result.status === 410) {
        uri = '';
        return 0;
      }
      if (result.ok) return file.size;
      configured(result.status === 308);
      const rangeHeader = result.headers.get('range');
      if (!rangeHeader) return 0;
      const end = /^bytes=0-(\d+)$/.exec(rangeHeader);
      configured(end && Number(end[1]) < file.size);
      return Number(end[1]) + 1;
    };
    if (uri) offset = await put('*');
    if (!uri) {
      const result = await this.request(uploadApi + '?uploadType=resumable&supportsAllDrives=true&keepRevisionForever=true', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Length': String(file.size), 'X-Upload-Content-Type': file.mime },
        body: JSON.stringify({ id: file.driveId, name: file.name, parents: [file.folder], mimeType: file.mime }),
      });
      configured(result.ok);
      uri = result.headers.get('location') ?? '';
      configured(uri);
      await save(this.seal(uri, file.driveId));
    }
    while (offset < file.size) {
      const start = offset - offset % chunkSize;
      let bytes = (await block(start)).subarray(offset - start);
      if (bytes.length < chunkSize && offset + bytes.length < file.size) {
        bytes = Buffer.concat([bytes, await block(start + chunkSize)]).subarray(0, chunkSize);
      }
      const next = await put(offset + '-' + (offset + bytes.length - 1), bytes);
      configured(next > offset && next <= offset + bytes.length);
      offset = next;
    }
    const revision = await this.check(file);
    configured(revision);
    return revision;
  }

  async download(file: Stored): Promise<ReadableStream<Uint8Array>> {
    await this.folder(file.sharedDrive,file.folder,false,file.matterFolder);
    await this.check(file);
    const result = await this.request(api + '/' + id(file.driveId) + '/revisions/' + id(file.revision) + '?alt=media');
    configured(result.status === 200 && result.body);
    return result.body;
  }
}
