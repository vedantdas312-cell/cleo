import {randomBytes} from 'node:crypto';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
export class VoiceError extends Error {}

export async function synthesize(spoken:string){
  const dir=await mkdtemp(join(tmpdir(),'teya-note-'));
  try{
    return await new Promise<Buffer>((resolve,reject)=>{
      const child=execFile('/opt/teya-voice/venv/bin/python',['-I','/opt/teya-voice/synthesize.py'],{
        cwd:dir,timeout:80_000,killSignal:'SIGKILL',maxBuffer:1024*1024,encoding:'buffer',
        env:{PATH:'/usr/bin:/bin',HOME:dir,TMPDIR:dir,LANG:'C.UTF-8',OMP_NUM_THREADS:'1',OPENBLAS_NUM_THREADS:'1'}
      },(error,stdout)=>error?reject(new Error('Speech unavailable')):resolve(stdout));
      child.stdin?.on('error',()=>reject(new Error('Speech input unavailable')));
      child.stdin?.end(spoken);
    });
  }finally{await rm(dir,{recursive:true,force:true})}
}

export class VoiceNotes {
  private clips=new Map<string,Buffer>();
  private busy=false;
  async render(spoken:unknown,base:string,generate=synthesize){
    if(typeof spoken!=='string'||spoken.trim().length<4||spoken.length>420||spoken.trim().split(/\s+/).length>65||
       /[\p{Cc}\p{Cf}]|https?:|www\.|@/iu.test(spoken))throw new VoiceError('Use one short spoken sentence without links or addresses.');
    if(this.busy||this.clips.size>=32)throw new VoiceError('Speech is busy. Reply once in text.');
    this.busy=true;
    try{
      const data=await generate(spoken.trim());
      if(data.length<1024||data.length>1024*1024||data.toString('ascii',4,8)!=='ftyp')throw new Error('Invalid audio');
      const path='/speech/'+randomBytes(24).toString('base64url')+'.m4a';
      this.clips.set(path,data);
      setTimeout(()=>this.clips.delete(path),180000).unref();
      return {download_url:new URL(path,base).href,filename:'teya-'+randomBytes(8).toString('hex')+'.m4a',
        instruction:'Use download_url immediately with that filename, then send_file with the same path and voice=true here. Do not send the URL or repeat a send.'};
    }finally{this.busy=false}
  }
  get(path:string){return this.clips.get(path)}
}
