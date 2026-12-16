import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from 'node:vm';
import { page } from '../src/intake/page.ts';

// Exercise the exact inline script, including user interactions, with no network or disk.
function portal() {
  const elements: any[] = [];
  function element(tag: string) {
    const node: any = {
      tag, attributes: {}, append() {}, replaceChildren() {}, remove() {}, focus() {}, load() {},
      pause() { node.paused=true; }, canPlayType() {return 'probably';},
      removeAttribute(name:string){ delete node[name]; },
      setAttribute(key:string,value:string){ node.attributes[key]=value; },
    };
    elements.push(node);
    return node;
  }
  const ids=new Map<string,any>();
  function get(id:string) {
    if(!ids.has(id))ids.set(id,element(id));
    return ids.get(id);
  }
  const api: any[] = [];
  const issued:string[]=[];
  const revoked:string[]=[];
  const script=page('fixture').split('<script nonce="fixture">')[1].split('</script>')[0];
  const browser = new Script(script+`
    token='';context='session';
    ({ renderFile, showProgress, clear, refresh });
  `).runInNewContext({
    document:{getElementById:get,createElement:element,querySelectorAll:()=>[]},
    location:{hash:'#'+'a'.repeat(43)},history:{replaceState(){}},
    window:{addEventListener(){}},clearTimeout(){},setTimeout(){},
    URL:{createObjectURL:(data:Blob)=>'blob:'+issued.push(data.type),revokeObjectURL:(v:string)=>revoked.push(v)},
    fetch:async(path:string,options:RequestInit)=>{
      api.push({path,options});
      return new Response(path==='/intake/file'?'abc':JSON.stringify({context:'another'}));
    },
  });
  const button=(text:string)=>elements.find(x=>x.tag==='button'&&x.textContent===text);
  return {elements,browser,api,issued,revoked,button,get};
}
const file={id:'approved',name:'Clip.MP4',position:3,size:3,stage:'received',created:Date.now()};

test('preview requests one approved file on demand, clears the previous player and revokes URLs on logout',async()=>{
  const {elements,browser,api,issued,revoked,button,get}=portal();
  browser.renderFile(file,true);
  browser.renderFile({...file,id:'second',name:'interview.m4a'},true);
  assert.equal(api.length,0);
  await button('Preview video').onclick();
  assert.equal(api.length,1);
  assert.equal(api[0].path,'/intake/file');
  assert.equal(api[0].options.method,'POST');
  assert.equal(api[0].options.headers['X-Intake-Context'],'session');
  assert.deepEqual(JSON.parse(api[0].options.body),{id:'approved'});
  const video=elements.find(e=>e.tag==='video');
  assert.equal(video.src,'blob:1');
  assert.equal(video.controls,true);
  assert.equal(video.playsInline,true);
  await button('Preview audio').onclick();
  assert.equal(video.paused,true);
  assert.deepEqual(issued,['video/mp4','audio/mp4']);
  assert.deepEqual(revoked,['blob:1']);
  await get('logout').onclick();
  assert.deepEqual(revoked,['blob:1','blob:2']);
  assert.equal(get('room').hidden,true);
});

test('preview is unavailable to uploaders and unreceived files and closes when sessions change', async()=>{
  const {browser,button,api,revoked,get}=portal();
  browser.renderFile(file,false);
  browser.renderFile({...file,stage:'checking'},true);
  assert.equal(button('Download'),undefined);
  browser.renderFile({...file,name:'clip.mp4.txt'},true);
  assert.equal(button('Preview video'),undefined);
  assert.equal(api.length,0);
  browser.renderFile(file,true);
  await button('Preview video').onclick();
  await browser.refresh();
  assert.deepEqual(revoked,['blob:1']);
  assert.equal(get('room').hidden,true);
});

test('progress separates review coverage, unresolved findings, and blocked material',()=>{
  const {browser,get,elements}=portal();
  browser.showProgress(get('progress'),{
    state:'needs attention',files:5,extracted:4,reviewed:19,units:21,checked:4,verified:3,unreadable:2,blocked:1,
    questions:['When was it signed?'],pendingUploads:[{name:'missing.pdf',stage:'rejected'}],
    issues:[{path:'scan.pdf',page:12,blocked:'Low OCR confidence'}],privateNotes:'secret material',
  });
  const labels=elements.map(e=>e.textContent).join(' ');
  for(const s of ['When was it signed?','missing.pdf · rejected','4 / 5','19 / 21','3 / 4','2 unreadable units','1 blocked review task',
    '1 finding needs human review','scan.pdf · Unit 12 · Low OCR confidence']) assert.ok(labels.includes(s),s);
  assert.ok(!labels.includes('secret material'));
});
