import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { screen } from './card-layout.ts';
import { ownership } from './ownership.ts';
import { InstantExamples, serveCue } from './instant-examples.ts';
import { parseBoard, type Board } from './board-script.ts';
import { EXAMPLE_TOPICS, templateBoard, type ExampleTopic } from './scene-templates.ts';
import { ownershipBoard } from './board-director.ts';
import type { Narration } from '../speech/narration.ts';
import { renderLesson, unlockPage } from './scene-view.ts';
import type { Lesson, Scene } from './scene.ts';

const digest=(s:string)=>createHash('sha256').update(s).digest();
const token=()=>randomBytes(32).toString('base64url');
function line(value:unknown,limit:number):string {
  if(typeof value!=='string'||!value.trim()||value.length>limit||/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value))
    throw Error('Invalid example text.');
  return value.trim();
}
// Illustrations contain hypothetical teaching content only, never document quotations or identifiers.
export function exampleLesson(input:any):Lesson {
  if(!input||!(EXAMPLE_TOPICS as readonly string[]).includes(input.topic)||
    !Array.isArray(input.steps)||input.steps.length<1||input.steps.length>3)throw Error('Invalid example.');
  const scenes:Scene[]=input.steps.map((s:any)=>({kind:'effect',text:line(s.outcome,400),caveat:line(s.assumption,300)}));
  if(input.dilution!==undefined){
    const {holding,existing,added,before,after}=ownership(input.dilution);
    scenes.unshift({kind:'calculation',
      condition:'In this example, your ownership percentage changes from '+before+' to '+after+
        '. This assumes you receive no new shares and all shares have equal rights.',
      issue:{existing,added},steps:['Before: '+holding+' / '+existing+' → '+before,
      'After: '+holding+' / '+(existing+added)+' → '+after]});
  }
  scenes.push({kind:'question',question:line(input.question,300),action:line(input.next,300)});
  return {topic:input.topic,title:line(input.title,120),scenes};
}
// A valid authored script still wins, but scene_script is optional now:
// missing, empty, a template name, or invalid DSL all degrade to the
// server-composed topic template from title/steps instead of failing the
// turn (which previously surfaced as a 422 and no visual at all).
export function exampleBoard(input:any,script:unknown):Board {
  const facts={topic:input.topic as ExampleTopic,title:line(input.title,120),
    steps:input.steps.map((s:any)=>({outcome:line(s.outcome,400),assumption:line(s.assumption,300)})),
    question:line(input.question,300),next:line(input.next,300)};
  if(typeof script==='string'&&script.length<=6000){
    const trimmed=script.trim();
    if(trimmed&&trimmed!=='template'&&trimmed!==facts.topic){
      try{return parseBoard(script);}catch{/* fall through to the template */}
    }
  }
  return templateBoard(facts);
}
export class ExamplePages {
  private entries=new Map<string,{lesson:Lesson;board?:Board;pin:Buffer;expires:number;failures:number;session?:Buffer}>();
  private narration?: Narration;
  private origin:string;
  private instant: InstantExamples;
  constructor(origin:string,narration?: Narration){
    this.origin=origin;
    this.narration=narration;
    this.instant=new InstantExamples(narration);
  }
  issue(input:unknown,channel:any,now=Date.now()) {
    if(channel?.channel!=='imessage'||channel.isDirect!==true||!this.origin.startsWith('https://'))throw Error('Verified direct iMessage required.');
    const rawScript = input && typeof input === 'object' && 'scene_script' in input ? input.scene_script : undefined;
    // An invalid scene_script never fails the turn: dilution falls back to
    // the checked shares board/view, other topics to their template board.
    const script = typeof rawScript === 'string' && rawScript.length <= 6000 ? rawScript : undefined;
    // Only closed numeric content and server vocabulary can cross the PIN-free boundary.
    if(input && typeof input==='object' && 'topic' in input && input.topic==='ownership' && 'dilution' in input && input.dilution!==undefined){
      const data = ownership(input.dilution as Parameters<typeof ownership>[0]);
      return this.instant.issue(data, now, script === undefined ? undefined : ownershipBoard(data,script));
    }
    const lesson=exampleLesson(input);
    // Never publish arbitrary narration or labels through an instant URL:
    // authored and template boards alike stay behind the PIN below.
    const board = exampleBoard(input,script);
    for(const [k,v] of this.entries)if(v.expires<=now)this.entries.delete(k);
    if(this.entries.size>=2000)throw Error('Example capacity reached.');
    const id=token(),pin=String(randomInt(10000000,100000000));
    this.entries.set(id,{lesson,board,pin:digest(pin),expires:now+900000,failures:0});
    return {web_url:'https://pages.teyalaw.com'+'/walk/'+id,unlock_code:pin,
      instruction:'Front agent must use ordinary reply to send the exact web_url alone in the original direct conversation, then unlock_code in a separate private text, then a short explanation. Never use send_widget, a presentation or an app URL. This is hypothetical, not a document finding.'};
  }
  async handle(req:IncomingMessage,res:ServerResponse,url:URL) {
    if(url.pathname.startsWith('/examples/'))return this.instant.handle(req,res,url);
    if(!url.pathname.startsWith('/walk/'))return false;
    const audio = /^\/walk\/([\w-]{43})\/narration$/.exec(url.pathname);
    const id=audio?.[1] ?? url.pathname.slice(6),entry=this.entries.get(id);
    if(!entry)return false;
    const send=(status:number,html:string,policy?:string)=>{
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store, no-transform',
        'Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
        'Content-Security-Policy':policy ?? "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"});
      res.end(html);return true;
    };
    if(!/^[A-Za-z0-9_-]{43}$/.test(id)||!entry||entry.expires<=Date.now()||entry.failures>=5)return send(410,screen('Private walkthrough','<h1>Example unavailable</h1><p>Ask Teya for a fresh link.</p>'));
    const cookie='__Host-teya-'+createHash('sha256').update(id).digest('hex').slice(0,20);
    const session=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1);
    const unlocked = session && entry.session && timingSafeEqual(entry.session,digest(session));
    if (audio) {
      if (!entry.board || !unlocked || url.search || url.hash) return send(403,'Request denied.');
      return serveCue(req,res,this.narration,id,entry.expires,entry.board.beats.map(b=>b.line),this.origin);
    }
    const opened = async () => {
      if (!entry.board) return send(200,renderLesson(entry.lesson,true));
      const {renderBoard} = await import('./board-view.ts');
      if (entry.expires <= Date.now()) return send(410,'Example expired.');
      const {html,policy}=renderBoard(entry.board,entry.expires);
      return send(200,html,policy);
    };
    if(req.method==='GET'){
      if(unlocked)return opened();
      return send(200,unlockPage());
    }
    if(req.method!=='POST'||req.headers.origin!==this.origin||req.headers['content-type']?.split(';')[0]!=='application/x-www-form-urlencoded')return send(403,'Request denied.');
    let body='';for await(const chunk of req){body+=chunk;if(body.length>100)return send(413,'Request too large.');}
    if(entry.expires<=Date.now()||entry.failures>=5)return send(410,screen('Private walkthrough','<h1>Example expired</h1>'));
    if(entry.session)return send(403,screen('Private walkthrough','<h1>Example already opened</h1>'));
    if(!/^pin=\d{8}$/.test(body)||!timingSafeEqual(entry.pin,digest(body.slice(4)))){
      entry.failures++;return send(403,unlockPage(true));
    }
    const value=token();entry.session=digest(value);
    res.setHeader('Set-Cookie',cookie+'='+value+'; Max-Age=900; Path=/; HttpOnly; Secure; SameSite=Strict');
    return opened();
  }
}
