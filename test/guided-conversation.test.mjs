import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {agentId, revisionConfig, syncKeiki} from '../scripts/sync-keiki.mjs';
import {target} from '../scripts/deploy-maritime.mjs';

// Exercise the real release bundler against an in-memory Keiki API. No provider
// calls, local credentials or customer content are used.
async function deployedInstructions(legalHarness) {
  const commit='a'.repeat(40);
  const desired=revisionConfig(commit,path=>readFileSync(path,'utf8'));
  const original=structuredClone(desired);
  const features={memory:true,dynamicUi:true,media:true,auto:true,sandbox:true};
  const config={agent_id:agentId,name:'Teya',system_prompt:'Previous synthetic prompt',model:'hosted-maru',features};
  const tools=desired.tools.map((tool,index)=>({id:'synthetic-'+index,dev_agent_id:agentId,name:tool.name,
    description:tool.description,input_schema:tool.input_schema,enabled:true,timeout:tool.timeout??120000,
    ...(tool.code?{execution_type:'code',code:tool.code}:{execution_type:'webhook',webhook_url:target.origin+tool.path})}));
  const fetchImpl=async(url,init={})=>{
    const path=new URL(url).pathname;
    if(path==='/health')return Response.json({ok:true,service:'cleo-redlines',revision:commit,legalHarness,realtimeVoice:true});
    if(!init.method||init.method==='GET')return Response.json(path.endsWith('/config')?config:{tools});
    const body=JSON.parse(init.body);
    if(path.endsWith('/config'))Object.assign(config,{system_prompt:body.system_prompt},body.features?{features:{...features,...body.features}}:{});
    else {
      let tool=tools.find(t=>path.endsWith('/'+t.id));
      if(init.method==='POST'){tool={id:'synthetic-'+tools.length,dev_agent_id:agentId};tools.push(tool);}
      assert.ok(tool,'Only a known tool or a new explicit definition may be written');
      for(const [key,value] of Object.entries(body))if(key!=='agent_id')
        tool[({inputSchema:'input_schema',webhookUrl:'webhook_url',executionType:'execution_type'})[key]??key]=value;
    }
    return Response.json({ok:true});
  };
  await syncKeiki({apiKey:'synthetic-key',commit,desired,fetchImpl,report:()=>{}});
  assert.deepEqual(desired,original,'Bundling must not rewrite source config');
  assert.equal(config.model,'hosted-maru');
  assert.deepEqual(config.features,features);
  return {prompt:config.system_prompt,tools,source:original};
}

test('live bundling retains guided conversation, native polls and opt-in lawyer review',async()=>{
  const {prompt,tools,source}=await deployedInstructions(true);
  assert.ok(prompt.startsWith(source.harness.instructions));
  assert.match(prompt,/ask one useful question at a time/i);
  assert.match(prompt,/not to draft, research or generate a sandbox file/);
  assert.match(prompt,/must not suppress, answer or bypass a clarification/);
  assert.match(prompt,/recorded may be a duplicate/);
  assert.match(prompt,/Never resubmit the same client turn/);
  assert.match(prompt,/accepted, queued or uncertain poll do not send a duplicate fallback/);
  assert.match(prompt,/Name the issue worth checking and why it matters/);
  assert.match(prompt,/Never introduce, share, contact anyone or change access on that reply alone/);
  assert.match(prompt,/Only a client tap on Introduce us on the private Jesse card can share the matter/);
  assert.match(prompt,/one native voice bubble/);
  assert.doesNotMatch(prompt,/destination=standalone/);
  assert.deepEqual(tools.find(t=>t.name==='manage_legal_work').input_schema,source.harness.tool.input_schema);
  assert.deepEqual(tools.find(t=>t.name==='render_voice_note').input_schema,source.tools.find(t=>t.name==='render_voice_note').input_schema);
});

test('a backend without the legal harness keeps its own routes and guided conversation',async()=>{
  const {prompt,tools,source}=await deployedInstructions(false);
  assert.equal(prompt,source.prompt);
  assert.match(prompt,/ask one useful question at a time/i);
  assert.equal(tools.some(t=>t.name==='manage_legal_work'),false);
  assert.match(prompt,/destination=standalone/);
});

test('deployed visual activation keeps legal relay first and uses only configured routes',async()=>{
  const {prompt,tools,source}=await deployedInstructions(true);
  assert.match(source.harness.instructions,/current manage_legal_work relay always comes first/);
  assert.match(prompt,/first complete the mandatory manage_legal_work relay and send its exact clarification or native poll/);
  assert.match(prompt,/Never let a visual delay or replace that relay, add an intake question, answer the legal task yourself/);
  assert.match(prompt,/If review_findings already supplied that visual, deliver it once/);
  assert.match(prompt,/uncertain legal handoff still requires its own recovery/);
  assert.match(prompt,/No invented topics, custom card controls or replacement visual generators/);
  assert.match(prompt,/Keep full receipts and existing delivery\/voice rules/);
  const configured=new Map(tools.map(t=>[t.name,t]));
  for(const name of ['show_context_example','show_review_card','show_teya_card','review_status','review_uploads','review_findings'])
    assert.ok(configured.has(name),name+' must actually be deployed');
  assert.deepEqual(configured.get('show_context_example').input_schema.properties.topic.enum,
    ['timing','ownership','payments','comparison','obligations','vesting','liability']);
  assert.deepEqual(configured.get('show_review_card').input_schema.properties.topic.enum,['explain','lawyer']);
  assert.deepEqual(configured.get('show_teya_card').input_schema.properties.topic.enum,['payment','lawyer','upload']);
  // Activation must preserve the approved tool contracts and drawing controls.
  for(const name of ['show_context_example','show_review_card','show_teya_card'])
    assert.deepEqual(configured.get(name).input_schema,source.tools.find(t=>t.name===name).input_schema);
});

test('actual release bundle keeps interactive learning distinct from quick native image cards',async()=>{
  const {prompt,tools}=await deployedInstructions(true);
  assert.match(prompt,/walkthroughs, explicit visual learning and continuing confusion/);
  assert.match(prompt,/No render_cards on these turns, even on failure/);
  assert.match(prompt,/Discover show_context_example by exact name if hidden/);
  assert.match(prompt,/never substitute render_cards or a sandbox deck/);
  assert.doesNotMatch(prompt,/render_cards image decks may be useful/);
  assert.match(prompt,/Never call render_cards to explain/);
  assert.match(prompt,/Never send another deck to repeat a failed explanation/);
  const example=tools.find(t=>t.name==='show_context_example');
  assert.match(example.description,/explicit visual learning, walkthroughs or continuing confusion/);
  assert.match(example.description,/never substitute render_cards or a native image deck/);
  assert.match(example.description,/omit scene_script and the server draws the topic template board/);
  assert.match(prompt,/Never call render_cards to explain, on a walkthrough or continued-confusion turn, even as a supplement or fallback/);
  assert.match(prompt,/An explanation request alone never authorizes a draft/);
  assert.match(prompt,/An explanation-only hypothetical uses the example route, never manage_legal_work/);
  assert.match(prompt,/If worker-only, skip front execution and delegate once to invoke manage_legal_work/);
  assert.match(prompt,/If front-callable, use execute_tools to call keiki.show_context_example/);
  assert.match(prompt,/If worker-only, skip front execution\. The front must delegate via task once/);
  assert.match(tools.find(t=>t.name==='manage_legal_work').description,/For an explanation-only hypothetical use the example route instead/);
  assert.match(prompt,/If they also request drafting, follow the mandatory legal relay first/);
  assert.match(prompt,/keep examples conditional in speech, text and every visual/);
  assert.match(prompt,/Never assume dislike cancels payment or decides who owns the work/);
  assert.deepEqual(example.input_schema.properties.delivery.enum,['web','vault']);
});
