(()=>{
  const token=location.hash.slice(1);
  history.replaceState(null,'','/approve');
  addEventListener("hashchange",()=>{if(location.hash)location.reload()});
  const el=id=>document.getElementById(id);
  const panel=el('panel'),status=el('status');
  let session,busy=false;
  function show(stage,title,caption){
    el('stage').textContent=stage;
    el('title').textContent=title;
    el('caption').textContent=caption;
    panel.replaceChildren();
    status.textContent='';
    window.scrollTo(0,0);
  }
  const unavailable=()=>show('Private approval','Open your link in Messages','Use the latest link from Teya. Ask for a new one if it has expired.');
  if(!/^[\w-]{43}$/.test(token))return unavailable();
  addEventListener('pagehide',()=>{session=undefined;unavailable()});
  async function send(step,extra){
    const res=await fetch('/approve',{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',
      headers:{'Content-Type':'application/json'},body:JSON.stringify({token,session,step,...extra})});
    if(!res.ok)throw Error();
    const data=await res.json();
    if(data.session)session=data.session;
    return data;
  }
  async function run(fn){
    if(busy)return;
    busy=true;
    status.textContent='Checking…';
    panel.querySelectorAll('button').forEach(b=>b.disabled=true);
    try{await fn();status.textContent=''}
    catch(error){
      status.textContent=error.name==='NotAllowedError'?'Passkey cancelled. Try again when ready.':
        'Couldn’t verify this step. Check the code and Google account, or reopen the latest link. If you already decided, check the result in Messages.';
    }finally{
      busy=false;
      panel.querySelectorAll('button').forEach(b=>b.disabled=false);
    }
  }
  function button(label,action,style=''){
    const b=document.createElement('button');
    b.className='primary '+style;b.textContent=label;b.onclick=()=>run(action);
    panel.append(b);
  }
  function decide(choices){
    for(const step of ['approve','decline']){
      button(step==='approve'?'Approve with passkey':'Decline with passkey',async()=>{
        const response=await SimpleWebAuthnBrowser.startAuthentication({optionsJSON:choices[step]});
        const result=await send(step,{response});
        show('Private approval',step==='approve'?'Approval recorded':'Declined',result.message);
        const note=document.createElement('p');
        note.textContent=result.notice?'Return to Messages for the next step.':'Teya couldn’t confirm the iMessage update. Ask for status in your original thread.';
        panel.append(note);
      },step==='decline'?'decline':'');
    }
  }
  async function review(jwt){
    const data=await send('google',{jwt});
    if(data.message){
      show('Google Drive',data.upload?'Your folder is ready':'Check setup',data.message);
      if(data.upload?.startsWith('https://drive.google.com/drive/folders/')){
        const a=document.createElement('a');
        a.className='primary';a.href=data.upload;a.textContent='Open Client Documents';a.rel='noreferrer';panel.append(a);
      }
      return;
    }
    show('03 / 03 · Your decision',data.title,data.email+' · Expires '+new Date(data.expires).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));
    const details=document.createElement('div');
    details.id='details';details.textContent=data.details+(data.transcript?'\n\nFull attachment\n'+data.transcript:'');panel.append(details);
    if(!data.register)return decide(data.choices);
    const note=document.createElement('p');
    note.textContent='Set up a passkey for Teya on this account. This step doesn’t approve anything. You’ll use the passkey to confirm your choice.';
    panel.append(note);
    button('Create a passkey',async()=>{
      const response=await SimpleWebAuthnBrowser.startRegistration({optionsJSON:data.register});
      const {choices}=await send('register',{response});
      panel.replaceChildren(details);decide(choices);
    });
  }
  panel.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const data=await send('unlock',{code:el('code').value});
      if(data.connect)show('Google Drive','Sign in to connect',data.connect+' Signing in creates and connects these folders. Teya cannot read your personal Drive.');
      else show('02 / 03 · Identity','Verify your account','Choose the Google account you gave Teya for this matter. Sign-in doesn’t grant access to your Drive.');
      const script=document.createElement('script');
      script.onload=()=>{
        google.accounts.id.initialize({client_id:data.clientId,nonce:data.nonce,auto_select:false,
          callback:({credential})=>run(()=>review(credential))});
        google.accounts.id.renderButton(panel,{theme:'filled_blue',size:'large',text:'continue_with'});
      };
      script.onerror=()=>status.textContent='Google sign-in couldn’t load. Reopen the link in Safari.';
      script.src='https://accounts.google.com/gsi/client';document.head.append(script);
    });
  };
})();
