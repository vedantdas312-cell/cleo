import { textFormats } from '../evidence/text.ts';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const chunkSize = 1024 * 1024;
export const formats = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', ...textFormats,
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', mp4: 'video/mp4', mov: 'video/quicktime',
};
export type Upload = { id: string; name: string; size: number; mime: string };
// driveId is the receipt's Google file ID. sharedDrive is the tester boundary.
export type Stored = { matterFolder?: string; sharedDrive: string; driveId: string; sha256: string; revision: string; folder: string; size: number };
export type ReadBlock = (offset: number) => Promise<Buffer>;
export class Rejected extends Error {}
export class DriveNotReady extends Error {}
function checkDriveResponse(response:Response) {
  // A just-created shared drive or folder can still be invisible to a subsequent
  // request. Invalid metadata, 403s and ACL failures must still fail closed.
  if ([404,408,429,500,502,503,504].includes(response.status))
    throw new DriveNotReady('Drive setup temporarily unavailable.');
  configured(response.ok);
}

function configured(value: unknown): asserts value {
  if (!value) throw new Error('Intake storage unavailable');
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
type Permission={id:string;type:string;emailAddress?:string;role:string;deleted?:boolean;expirationTime?:string};
const expired=(p:Permission)=>!!p.expirationTime&&Date.parse(p.expirationTime)<=Date.now();
type InputFile={id:string;name:string;size:number;mime:string;sha256:string;revision:string;folder:boolean};
type Scope={client:string; uploads:string;lawyer?:string;until?:Date|null};
export async function matterVault(pool:import('pg').Pool|import('pg').PoolClient,env:NodeJS.ProcessEnv,owner:string,matter:string){
  const {rows:[scope]}=await pool.query(`SELECT r.client_email AS client,s.folder AS uploads,g.email AS lawyer,g.expires AS until
    FROM intake_rooms r JOIN intake_sections s ON s.room=r.id AND s.category='client'
    LEFT JOIN drive_grants g ON g.room=r.id AND g.revoked IS NULL AND NOT g.removed AND (g.expires IS NULL OR g.expires>clock_timestamp())
    WHERE r.owner=$1 AND r.matter=$2`,[owner,matter]);
  return new Vault(env,scope);
}
export class Vault {
  private scope?:Scope;
  private env: NodeJS.ProcessEnv;
  private access?: { token: string; until: number; email: string };
  constructor(env: NodeJS.ProcessEnv,scope?:Scope) { this.env = env;this.scope=scope; }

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

  private async permissions(file:string):Promise<Permission[]>{
    const response=await this.request(api+'/'+id(file)+'/permissions?supportsAllDrives=true&pageSize=100&fields=nextPageToken,permissions(id,type,emailAddress,deleted,role,expirationTime)');
    checkDriveResponse(response);
    const list=await response.json();
    configured(!list.nextPageToken&&Array.isArray(list.permissions));
    return list.permissions;
  }
  private async privateAccess(file:string,root=false,writable=false){
    const acl=await this.permissions(file);
    configured(acl.some(p=>p.emailAddress?.toLowerCase()===this.principal()&&(!root||p.role==='organizer')));
    for(const p of acl){
      configured(p.type==='user'&&!p.deleted&&p.emailAddress);
      const email=p.emailAddress.toLowerCase();
      if(email===this.principal())continue;
      configured(!root&&this.scope);
      if(email===this.scope.client){
        configured(p.role==='reader'||(p.role==='writer'&&(writable||file===this.scope.uploads)));
      }else{
        configured(email===this.scope.lawyer&&p.role==='reader'&&
          (this.scope.until===null?(!p.expirationTime||expired(p)):p.expirationTime&&this.scope.until&&
            Date.parse(p.expirationTime)<=this.scope.until.getTime()+1000));
      }
    }
  }

  async share(file:string,email:string,role:'writer'|'reader',until?:Date|null){
    configured(email!==this.principal()&&this.scope);
    if(until===null)configured(role==='reader'&&email===this.scope.lawyer&&this.scope.until===null);
    else if(until)configured(role==='reader'&&email===this.scope.lawyer&&until>new Date()&&until.getTime()===this.scope.until?.getTime());
    else configured(email===this.scope.client&&(role==='reader'||file===this.scope.uploads));
    const find=async()=> (await this.permissions(file)).find(p=>p.type==='user'&&!p.deleted&&p.emailAddress?.toLowerCase()===email&&p.role===role);
    let existing=await find();
    // Only a newly authorized ongoing grant can replace a retained, expired
    // reader permission. Never extend an unexpired or malformed timed grant.
    if(until===null&&existing&&expired(existing)){
      const removed=await this.request(api+'/'+id(file)+'/permissions/'+id(existing.id)+'?supportsAllDrives=true',{method:'DELETE'});
      configured(removed.ok||removed.status===404);
      existing=await find();
    }
    if(!existing){
      const response=await this.request(api+'/'+id(file)+'/permissions?supportsAllDrives=true&sendNotificationEmail=false&fields=id',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({type:'user',emailAddress:email,role,...(until?{expirationTime:until.toISOString()}:{})})
      });
      configured(response.ok);
    }
    const grant=existing??await find();
    configured(grant?.id);
    if(until===null)configured(!grant.expirationTime);
    if(until&&(!grant.expirationTime||Math.abs(Date.parse(grant.expirationTime)-until.getTime())>1000||!Number.isFinite(Date.parse(grant.expirationTime)))){
      if(!existing)await this.remove(file,email);
      throw Error('Drive could not confirm expiring access.');
    }
    await this.privateAccess(file);
    return id(grant.id);
  }

  async remove(file:string,email:string){
    configured(email!==this.principal());
    const find=async()=> (await this.permissions(file)).find(p=>p.type==='user'&&p.emailAddress?.toLowerCase()===email);
    const grant=await find();
    if(!grant)return;
    const r=await this.request(api+'/'+id(file)+'/permissions/'+id(grant.id)+'?supportsAllDrives=true',{method:'DELETE'});
    configured((r.ok||r.status===404)&&!(await find()));
  }
  async listInputs(sharedDrive:string,folder:string){
    let token='';
    const inputs:InputFile[]=[];
    do{
      const query=new URLSearchParams({corpora:'drive',driveId:id(sharedDrive),supportsAllDrives:'true',includeItemsFromAllDrives:'true',
        q:"'"+id(folder)+"' in parents and trashed=false",pageSize:'100',fields:'nextPageToken,incompleteSearch,files(name,'+fields+')'});
      if(token)query.set('pageToken',token);
      const response=await this.request(api+'?'+query);
      configured(response.ok);
      const data=await response.json();
      configured(Array.isArray(data.files)&&!data.incompleteSearch);
      for(const f of data.files){
        configured(f.driveId===sharedDrive&&f.parents?.length===1&&f.parents[0]===folder&&f.trashed===false&&typeof f.name==='string');
        inputs.push({id:id(f.id),name:f.name,size:Number(f.size),mime:f.mimeType,sha256:f.sha256Checksum,revision:f.headRevisionId,folder:f.mimeType===folderMime});
      }
      token=data.nextPageToken;
      configured(inputs.length<=2000);
    }while(token);
    return inputs;
  }
  async validatePath(sharedDrive:string,root:string,parents:string[]){
    configured(this.scope?.uploads===parents[0]);
    await this.folder(sharedDrive,root);
    let parent=root;
    for(const folder of parents){
      const f=await this.inspect(sharedDrive,folder,false,true);
      configured(f.mimeType===folderMime&&f.parents?.length===1&&f.parents[0]===parent);
      parent=folder;
    }
  }
  async source(file:Stored,root:string,parents:string[]){
    await this.validatePath(file.sharedDrive,root,parents);
    configured(parents.at(-1)===file.folder);
    const info=await this.inspect(file.sharedDrive,file.driveId,false,true);
    configured(info.parents?.length===1&&info.parents[0]===file.folder);
    // Ordinary Drive uploads are not marked keepForever. Read the head directly.
    // Never silently substitute the latest bytes for an older revision.
    const head=info.headRevisionId===file.revision;
    if(head)configured(info.sha256Checksum===file.sha256&&Number(info.size)===file.size);
    const r=await this.request(api+'/'+id(file.driveId)+(head?'?alt=media&supportsAllDrives=true':'/revisions/'+id(file.revision)+'?alt=media'));
    configured(r.status===200&&r.body);
    return r.body;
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

  private async inspect(sharedDrive: string, file: string, missingOk = false,writable=false) {
    const response = await this.request(api + '/' + id(file) + '?supportsAllDrives=true&fields=' + fields);
    if (missingOk && response.status === 404) return null;
    checkDriveResponse(response);
    const info = await response.json();
    configured(info.id === file && info.trashed === false && info.driveId === id(sharedDrive));
    await this.privateAccess(file,false,writable);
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
      if (result.status !== 409) {
        checkDriveResponse(result);
        configured((await result.json()).id === folder);
      }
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
    return this.uploadBytes(file,block,sealed,save);
  }

  // Only for a newly allocated, unpublished output, serialized by intake_outputs.
  // The shared drive root admits the service principal alone, unlike a matter folder.
  async releaseDraft(file: Upload & Omit<Stored,'revision'>, block:ReadBlock, current:()=>Promise<boolean>){
    const root=file.sharedDrive;
    configured(file.matterFolder && this.scope?.client && !this.scope.lawyer && file.folder!==root);
    await this.privateAccess(root,true);
    const staged={...file,folder:root,matterFolder:undefined};
    const existing=await this.inspect(root,file.driveId,true);
    const visible=existing?.parents?.[0]===file.folder;
    const revision=visible?await this.check(file):await this.uploadBytes(staged,block,null,async()=>{});
    configured(revision);
    const move=async(from:string,to:string)=>{
      const params=new URLSearchParams({supportsAllDrives:'true',removeParents:id(from),addParents:id(to),fields:'id'});
      const result=await this.request(api+'/'+id(file.driveId)+'?'+params,{
        method:'PATCH',headers:{'Content-Type':'application/json'},body:'{}'});
      checkDriveResponse(result);
    };
    let exposed=visible;
    try{
      if(!visible)await this.privateAccess(file.driveId,true);
      await this.folder(root,file.folder,false,file.matterFolder);
      configured(await current());
      if(!visible){
        exposed=true; // a lost response may still mean the move succeeded
        await move(root,file.folder);
      }
      configured(await this.check({...file,revision}) && await current());
      return revision;
    }catch(error){
      if(exposed){
        // Never move another file, changed content, or a previously published output.
        const info=await this.inspect(root,file.driveId);
        if(info.parents?.[0]===file.folder){
          configured(await this.check({...file,revision}));
          await move(file.folder,root);
        }
        configured(await this.check({...staged,revision}));
        await this.privateAccess(file.driveId,true);
      }
      throw error;
    }
  }

  private async uploadBytes(file: Upload & Omit<Stored, 'revision'>, block: ReadBlock, sealed: string | null, save: (value: string) => Promise<void>) {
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
