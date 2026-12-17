export async function __run(input,host) {
const titles={payment:"What changes when shall becomes may?",lawyer:"Jesse Strauss",upload:"Your upload checklist"};
const details={payment:"Illustration only • check conditions and other clauses",lawyer:"Your Fractional General Counsel",upload:"Which documents belong in each folder"};
const page=input?.topic;
if(!['payment','lawyer','upload'].includes(page)) throw Error('Unsupported guide');
return {presentation:{type:"app",live:true,id:"teya-guide-"+page,url:"https://b259077e-1eff-426b-8f36-2289b6f445e2.mtm.sh/cards/"+page,caption:titles[page],subcaption:details[page]},instruction:"Check presentationDelivery. Give a concise explanation in text. Never paste the URL, claim the card appeared without confirmation or automatically repeat an attempted delivery. A card cannot authorize sharing."};}