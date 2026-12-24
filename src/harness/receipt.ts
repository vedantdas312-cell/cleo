import type {progress} from './recovery.ts';

// A worker can be running intake, retrying an upload or waiting for a poll.
// Neither its lease nor a successful tool call proves drafting has started.
export const recordedReport='I have your request. I can’t confirm drafting has started.';

export function statusReport(result:ReturnType<typeof progress>,latestRecorded:boolean){
  const prefix=latestRecorded?'':'For the earlier request only, your latest message wasn’t applied by this check. ';
  return prefix+revisionReport(result);
}

function revisionReport(result:ReturnType<typeof progress>){
  switch(result.status){
    case 'failed': return 'This attempt stopped. I can’t confirm completion.';
    case 'superseded': return 'A newer request replaced this one.';
    case 'delivery_unconfirmed': return 'I couldn’t confirm delivery.';
    case 'withheld': return 'I held work back when the instructions changed.';
    case 'verification_blocked': return 'I couldn’t verify part of this request.';
    case 'caption_unconfirmed': return 'The service accepted a file. I couldn’t confirm its caption.';
    case 'awaiting_answer': return 'There’s still a question open on this request.';
    case 'done': {
      const accepted=result.tasks?.filter(t=>t.reviewed&&t.type!=='answer'&&t.currentDelivery==='accepted')??[];
      if(result.planned&&accepted.length){
        // Claim the skill check only when every accepted file carries the
        // backend-verified required-skill list; Maru relays, never infers.
        const checked=accepted.every(t=>t.skillsChecked?.length)
          ? new Set(accepted.flatMap(t=>t.skillsChecked!)).size : 0;
        return 'The service accepted a reviewed file. I can’t confirm it reached you.'+
          (checked?` It was checked against ${checked} required skill${checked===1?'':'s'}.`:'');
      }
      return 'I can’t confirm a file was sent.';
    }
    default: return recordedReport;
  }
}
