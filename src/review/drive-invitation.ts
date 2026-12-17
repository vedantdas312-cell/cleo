import {DocumentError} from '../docx.ts';
import type {Intake} from '../intake/index.ts';
import {recordProposal} from './approvals.ts';
import type {Ledger,Matter} from './ledger.ts';

export async function driveInvitation(db:Ledger,intake:Intake,m:Matter,email='',viewMatter=false){
  const {owner,id}=m;
  return db.tx(async q=>{
    // Serialize new invitations with sign-in and connection. A read-only lookup
    // can report setup in progress without waiting for Google under that lock.
    const issue=!!email&&!viewMatter;
    const current=await db.owned(owner,id,q,issue);
    const links=await intake.links(owner,id,q);
    if(links.connected){
      if(email&&email!==links.email)throw new DocumentError('Existing Drive access cannot be reassigned.');
      const {folder,upload,...info}=links;
      return {matter_id:id,...info,...(viewMatter?
        {folder,instruction:'Read-only matter overview for reports and drafts. For uploads call review_invitation with matter_id only.'}:
        {upload,instruction:'Send only upload, the exact 01 Client Documents URL, in the original direct iMessage. No checklist, unlock code, second link or new sign-in.'})};
    }

    const {rows:[pending]}=await q.query(`SELECT d.used,d.payload->'data'->>'email' AS email
      FROM drive_decisions d LEFT JOIN review_web w ON w.decision=d.id LEFT JOIN drive_actions a ON a.decision=d.id
      WHERE d.owner=$1 AND d.matter=$2 AND d.kind='drive' AND
        (a.outcome='claimed' OR (d.revision=$3 AND d.used IS NULL AND d.expires>clock_timestamp() AND w.failures<5))
      ORDER BY d.used NULLS LAST LIMIT 1`,[owner,id,current.revision]);
    if(pending?.used || pending&&(!email||pending.email===email)){
      return {matter_id:id,connected:false,status:pending.used?'connecting':'sign_in_pending',
        instruction:'Drive access is not confirmed. Check review_invitation again with this matter_id only. Keep the existing sign-in. Do not send a checklist, link or code.'};
    }
    if(!issue)return {matter_id:id,connected:false,status:'not_connected',
      instruction:'Drive access is not confirmed. Do not send a checklist, link or code. Check the original setup with the client before requesting a new sign-in for this matter.'};
    if(current.revision!==m.revision)throw new DocumentError('The matter changed. Check the current connection.');
    return recordProposal(q,current,'drive','Connect your Google account',
      'Google account: '+email+'\nMatter: '+id.slice(0,8)+'\nAllow uploads and editing in Client Documents, plus viewing reports and drafts. Sign in to Google to access these folders.',{email});
  });
}
