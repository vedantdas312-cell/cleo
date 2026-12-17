export async function __run(input,host) {
  const titles={payment:"What changes when shall becomes may?",lawyer:"Jesse Strauss",upload:"Your upload checklist"};
  const details={payment:"Illustration only • check conditions and other clauses",lawyer:"Your Fractional General Counsel",upload:"Which documents belong in each folder"};
  const page=input?.topic;
  if(!['payment','lawyer','upload'].includes(page)) throw Error('Unsupported guide');
  const web_url="https://pages.teyalaw.com/cards/"+page;
  const guide={web_url,title:titles[page],description:details[page]};
  const guidance=page==='upload'?" Public checklist only. No code or uploads. For upload access call review_invitation with the existing matter_id only.":"";
  if(input.delivery!=='vault')return {...guide,instruction:"Return web_url intact to the front. Send it alone in a normal message, then explain briefly. No widget or app required."+guidance};
  return {...guide,presentation:{type:"app",live:true,id:"teya-guide-"+page,url:"https://b259077e-1eff-426b-8f36-2289b6f445e2.mtm.sh/cards/"+page,caption:titles[page],subcaption:details[page]},instruction:"Report presentationDelivery and web_url to the front. If accepted, do not duplicate or contradict the card. Otherwise send web_url as an ordinary message. Viewing does not authorize sharing."+guidance};
}
