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
    panel.hidden=false;panel.replaceChildren();
    status.textContent='';
    window.scrollTo(0,0);
  }
  const unavailable=()=>show('Private review','Open your link in Messages','Use the latest link from Teya. Ask for a new one if it has expired.');
  if(!/^[\w-]{43}$/.test(token))return unavailable();
  addEventListener('pagehide',()=>{session=undefined;unavailable()});
  async function send(step,extra){
    const res=await fetch('/approve',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',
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
      status.textContent=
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
  function introduction(data){
    show('Private introduction','Meet Jesse',data.email+' · This card expires at '+new Date(data.expires).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}));
    panel.append(el('profile').content.cloneNode(true));
    const description=document.createElement('p');
    description.textContent='I’ll email Jesse at jesse@yourfractionalgc.com and copy you. He’ll get my brief and the full matter text transcript privately. He can view your entire matter folder, including drafts and new uploads, and ask me questions until you revoke access in Messages. Sent and downloaded copies can’t be recalled.';
    panel.append(description);
    for(const [label,text] of [['Read both emails',data.details],['Read the transcript',data.transcript]]){
      const section=document.createElement('details'),summary=document.createElement('summary'),body=document.createElement('div');
      summary.textContent=label;body.className='private';body.textContent=text;
      section.append(summary,body);panel.append(section);
    }
    button('Introduce us',async()=>{
      try{
        const result=await send('introduce');
        show('Private introduction',result.queued?'Introduction queued':'Check Messages',result.message);
      }catch{
        show('Private introduction','Check Messages','I couldn’t confirm the request. Ask Teya for the current status before trying again.');
      }
    });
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
    introduction(data);
  }
  el('caption').textContent='';
  run(async()=>{
    const page=await send('open');
    if(page.locked){
      panel.hidden=false;
      el('title').textContent='Verify this browser';
      el('caption').textContent='Enter the 8-digit code from Teya in Messages. This link is valid for 15 minutes.';
    }else introduction(page);
  });
  panel.querySelector('form').onsubmit=e=>{
    e.preventDefault();
    run(async()=>{
      const data=await send('unlock',{code:el('code').value});
      if(data.connect)show('Google Drive','Sign in to connect',data.connect+' Signing in creates and connects these folders. Teya cannot read your personal Drive.');
      else show('Private introduction','Open Jesse’s card','Choose the Google account you gave Teya for this matter. Sign-in doesn’t grant access to your Drive.');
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
