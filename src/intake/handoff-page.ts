export const handoffPage=String.raw`
function field(parent,title,type){
  const label=item(parent,'label',title);
  const el=item(label,type==='textarea'?'textarea':'input');
  if(type!=='textarea')el.type=type;
  return el;
}
function toggle(parent,text,value){
  const label=item(parent,'label');
  const box=item(label,'input');box.type='checkbox';box.checked=!!value;
  label.append(' '+text);return box;
}
function preferences(state){
  const panel=$('preferences'),p=state.progress;
  panel.replaceChildren();
  panel.hidden=!state.preferences||!p;
  if(panel.hidden)return;
  item(panel,'summary','Messages and updates');
  const updates=toggle(panel,'Send progress updates and lawyer questions to my private conversation',p.updates);
  const voice=p.voiceAvailable&&toggle(panel,'Include up to four voice notes for this matter',p.voice_notes);
  const phone=p.callAvailable&&toggle(panel,'Allow one call for this matter',p.call_once);
  const zone=p.quiet?.zone||Intl.DateTimeFormat().resolvedOptions().timeZone;
  const quiet=toggle(panel,'Pause proactive messages during quiet hours',p.quiet);
  const windowBox=item(panel,'div');windowBox.hidden=!quiet.checked;
  quiet.onchange=()=>{windowBox.hidden=!quiet.checked;};
  item(windowBox,'small','Time zone · '+zone+' · Verification codes are still available.');
  function hour(title,value){
    const select=item(windowBox,'select');select.setAttribute('aria-label',title);
    for(let i=0;i<24;i++)item(select,'option',title+' '+String(i).padStart(2,'0')+':00').value=i;
    select.value=value;
    return select;
  }
  const from=hour('Pause at',p.quiet?.from??21),until=hour('Resume at',p.quiet?.until??8);
  item(panel,'small','You can check the review and reply to questions on this page even with messages off.');
  button(panel,'Save preferences',async()=>{
    if(!updates.checked&&(voice?.checked||phone?.checked))return notice('Turn on updates or uncheck voice and call options.');
    if(quiet.checked&&from.value===until.value)return notice('Choose distinct quiet hours.');
    await call('preferences',{enabled:updates.checked,quiet:quiet.checked?{zone,from:Number(from.value),until:Number(until.value)}:null,voice_notes:!!voice?.checked,call_once:!!phone?.checked});
    await refresh();notice('Preferences saved.');
  });
  updates.onchange=()=>{if(!updates.checked){if(voice)voice.checked=false;if(phone)phone.checked=false;}};
}
function statusLabel(s){
  return ({queued:'Queued',sending:'Submitting',requested:'Requested in chat',accepted:'Accepted by email provider',refused:'Email refused',unknown:'Delivery uncertain. Check before resending.',unavailable:'Chat unavailable. Answer here.',skipped:'Skipped',answered:'Answer approved'})[s]||'Status unavailable';
}
function counsel(panel,h){
  const card=h.card;
  if(h.current){
    item(panel,'small','Introduction copied to '+h.current.email);
    for(const l of h.letters){
      if(l.kind==='question'||l.kind.startsWith('failed-'))continue;
      item(panel,'p',({intro:'Introduction',brief:'Private briefing',reply:'Approved answer'})[l.kind]+' · '+statusLabel(l.state));
    }
    if(h.letters.some(l=>['intro','brief'].includes(l.kind)&&['refused','unknown','skipped'].includes(l.state)))
      item(panel,'small','Check the delivery status before trying again. Revoke this access to start a new introduction.');
    const last=h.current.last_check;
    if(last)item(panel,'small','Last inbox check '+when(last));
    if(h.letters.some(l=>l.kind==='brief'&&l.state==='accepted')&&(!last||Date.now()-Date.parse(last)>300000))
      item(panel,'small','Waiting for an inbox check. Refresh to check for questions.');
    for(const q of h.letters.filter(l=>l.kind==='question')){
      const row=item(panel,'article');
      row.dataset.question=q.id;
      item(row,'b','Question from '+card.name);
      item(row,'p',q.question);
      if(q.reply_status==='refused')item(row,'small','The provider refused this email. Review and save the draft again to retry.');
      if(q.state==='answered'&&q.reply_status!=='refused'){item(row,'small','You approved this answer');item(row,'p',q.answer);continue;}
      const answer=field(row,'Your answer','textarea');
      answer.maxLength=2500;answer.rows=4;answer.value=q.answer||'';
      button(row,q.answer?'Update draft':'Review answer',async()=>{
        if(!answer.value.trim())return notice('Write an answer first.');
        await call('save_answer',{question_id:q.id,answer:answer.value});
        await refresh();
        const saved=document.querySelector('[data-question="'+q.id+'"]');
        if(saved){
          item(saved,'output','Draft saved. Check the email before sending.');
          saved.scrollIntoView({block:'nearest'});
        }
      }).className='alt';
      if(q.answer&&q.reply_status!=='refused'){
        const preview=item(row,'div');preview.className='preview';
        item(preview,'small','Private email to '+card.email);
        item(preview,'p',q.answer);
        button(preview,'Approve and send reply',async()=>{
          if(answer.value!==q.answer)return notice('Save your edits first.');
          await call('send_answer',{question_id:q.id,answer:q.answer,recipient:card.email,approved:true});
          await refresh();notice('Reply approved and queued. Refresh for status.');
        });
        answer.oninput=()=>{preview.hidden=answer.value!==q.answer;};
      }
    }
    return;
  }
  const who=item(panel,'div');who.className='identity';
  item(who,'span','JS');const info=item(who,'div');
  item(info,'b',card.name);item(info,'small',card.organization);item(info,'small',card.email);
  if(!h.review){item(panel,'p','The introduction will be available when the current preliminary review is ready.');return;}
  item(panel,'p','Cleo can introduce you by email and send Jesse a separate private briefing. Review both before sharing.');
  for(const [label,text] of [['Introduction copied to you',h.intro],['Private briefing for Jesse',h.review.brief]]){
    const detail=item(panel,'details');item(detail,'summary',label);item(detail,'p',text);
  }
  item(panel,'small','The private email also includes your email address and a link to this matter. Jesse verifies by email.');
  const email=field(panel,'Your email for the introduction','email');
  email.autocomplete='email';email.required=true;
  const verify=button(panel,'Email me a code',async()=>{
    if(!email.reportValidity())return;
    const result=await call('verify_email',{email:email.value.trim()});
    email.value=result.email;verify.textContent='Resend code';next.hidden=false;
    code.value='';code.focus();
  });
  const next=item(panel,'div');next.hidden=true;
  email.oninput=()=>{next.hidden=true;verify.textContent='Email me a code';};
  const code=field(next,'Eight-digit email code · valid for five minutes','text');
  code.maxLength=8;code.inputMode='numeric';code.autocomplete='one-time-code';
  const approval=toggle(next,'Share this entire matter with Jesse for 24 hours, including all uploads, reports, drafts and files added during that time.',false);
  item(next,'small','Revoking stops new access and follow-ups. Email and downloaded copies cannot be recalled.');
  button(next,'Approve introduction and access',async()=>{
    if(!approval.checked||!/^\d{8}$/.test(code.value))return notice('Enter your code and confirm what you want to share.');
    await call('confirm_intro',{email:email.value,code:code.value,preview:h.review.preview,approved:true,includeFuture:true,hours:24,recipient:card.email});
    await refresh();notice('Access granted. Introduction queued. Refresh for status.');
  });
}
`;
