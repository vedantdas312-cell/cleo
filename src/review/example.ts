import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { screen } from './card-layout.ts';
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
  if(!input||!['timing','ownership','payments','comparison','obligations'].includes(input.topic)||
    !Array.isArray(input.steps)||input.steps.length<1||input.steps.length>3)throw Error('Invalid example.');
  const scenes:Scene[]=input.steps.map((s:any)=>({kind:'effect',text:line(s.outcome,400),caveat:line(s.assumption,300)}));
  if(input.dilution!==undefined){
    const {holding,existing,added}=input.dilution;
    if(![holding,existing,added].every(n=>Number.isSafeInteger(n)&&n>0&&n<=1_000_000_000)||holding>existing)
      throw Error('Invalid share counts.');
    // Round with integer arithmetic. Increase precision when the change would
    // disappear or a positive holding would display as zero.
    const ratio=(denominator:number,precision:number)=>{
      const scale=10n**BigInt(precision), numerator=BigInt(holding)*100n*scale, divisor=BigInt(denominator);
      const rounded=(numerator+divisor/2n)/divisor;
      const whole=rounded/scale, fraction=(rounded%scale).toString().padStart(precision,'0').replace(/0+$/,'');
      const value=whole.toLocaleString('en-US')+(fraction?'.'+fraction:'')+'%';
      return {rounded, label:(rounded*divisor===numerator?'':'≈ ')+value};
    };
    let precision=2, before=ratio(existing,precision), after=ratio(existing+added,precision);
    while((after.rounded===0n||before.rounded===after.rounded)&&precision<18){
      precision++;before=ratio(existing,precision);after=ratio(existing+added,precision);
    }
    scenes.unshift({kind:'calculation',
      condition:(before.rounded===after.rounded
        ? 'In this example, your ownership percentage decreases slightly. Both percentages round to '+before.label
        : 'In this example, your ownership percentage changes from '+before.label+' to '+after.label)
        +'. This assumes you receive no new shares and all shares have equal rights.',
      issue:{existing,added},steps:['Before: '+holding+' / '+existing+' → '+before.label,
      'After: '+holding+' / '+(existing+added)+' → '+after.label]});
  }
  scenes.push({kind:'question',question:line(input.question,300),action:line(input.next,300)});
  return {topic:input.topic,title:line(input.title,120),scenes};
}
export class ExamplePages {
  private entries=new Map<string,{lesson:Lesson;pin:Buffer;expires:number;failures:number;session?:Buffer}>();
  private origin:string;
  constructor(origin:string){this.origin=origin;}
  issue(input:unknown,channel:any,now=Date.now()) {
    if(channel?.channel!=='imessage'||channel.isDirect!==true||!this.origin.startsWith('https://'))throw Error('Verified direct iMessage required.');
    const lesson=exampleLesson(input);
    for(const [k,v] of this.entries)if(v.expires<=now)this.entries.delete(k);
    if(this.entries.size>=2000)throw Error('Example capacity reached.');
    const id=token(),pin=String(randomInt(10000000,100000000));
    this.entries.set(id,{lesson,pin:digest(pin),expires:now+900000,failures:0});
    return {web_url:'https://pages.teyalaw.com'+'/walk/'+id,unlock_code:pin,
      instruction:'Front agent must use ordinary reply to send the exact web_url alone in the original direct conversation, then unlock_code in a separate private text, then a short explanation. Never use send_widget, a presentation or an app URL. This is hypothetical, not a document finding.'};
  }
  async handle(req:IncomingMessage,res:ServerResponse,url:URL) {
    if(!url.pathname.startsWith('/walk/'))return false;
    const id=url.pathname.slice(6),entry=this.entries.get(id);
    if(!entry)return false;
    const send=(status:number,html:string)=>{
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store, no-transform',
        'Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"});
      res.end(html);return true;
    };
    if(!/^[A-Za-z0-9_-]{43}$/.test(id)||!entry||entry.expires<=Date.now()||entry.failures>=5)return send(410,screen('Private walkthrough','<h1>Example unavailable</h1><p>Ask Teya for a fresh link.</p>'));
    const cookie='__Host-teya-'+createHash('sha256').update(id).digest('hex').slice(0,20);
    const session=req.headers.cookie?.split(/;\s*/).find(c=>c.startsWith(cookie+'='))?.slice(cookie.length+1);
    if(req.method==='GET'){
      if(session&&entry.session&&timingSafeEqual(entry.session,digest(session)))return send(200,renderLesson(entry.lesson,true));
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
    return send(200,renderLesson(entry.lesson,true));
  }
}
