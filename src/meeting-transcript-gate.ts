export type MeetingTranscript = { id: string; text: string; at: string };
type Turn = { id: string; startedAt: number; stopped: boolean; winner?: 'direct'|'caption'; captions: MeetingTranscript[]; timer?: ReturnType<typeof setTimeout> };

// Captions and direct transcription describe the same room audio with different
// wording and segmentation. Choose one source per detected turn, not by text.
export class MeetingTranscriptGate {
  private turn?: Turn;
  private oldIds = new Set<string>();
  private emit: (event: MeetingTranscript, source:'direct'|'caption')=>void;
  private now: ()=>number;
  private fallbackMs:number;
  constructor(emit: (event: MeetingTranscript, source:'direct'|'caption')=>void,
    now: ()=>number = Date.now, fallbackMs = 1500) {this.emit=emit;this.now=now;this.fallbackMs=fallbackMs;}
  start(id?:string) {
    if(!id)return;
    if(this.turn){clearTimeout(this.turn.timer);this.oldIds.add(this.turn.id);}
    this.oldIds=new Set([...this.oldIds].slice(-8));
    this.turn={id,startedAt:this.now(),stopped:false,captions:[]};
  }
  stop(id?:string) {
    const turn=this.turn;if(!turn||turn.id!==id)return;
    turn.stopped=true;this.schedule(turn);
  }
  direct(id:string,event:MeetingTranscript) {
    if(this.oldIds.has(id))return;
    const turn=this.turn;
    if(turn?.id===id){
      if(turn.winner)return;
      turn.winner='direct';clearTimeout(turn.timer);turn.captions=[];
    }
    this.emit(event,'direct');
  }
  // False means no usable audio turn exists: retain the ordinary caption path.
  caption(event:MeetingTranscript):boolean {
    const turn=this.turn;if(!turn||this.now()-turn.startedAt>30000)return false;
    // A delayed caption from before the current VAD turn must not start it over.
    if(Date.parse(event.at)<turn.startedAt-1000||turn.winner)return true;
    if(!turn.captions.some(c=>c.id===event.id))turn.captions.push(event);
    turn.captions=turn.captions.slice(-12);
    if(turn.stopped)this.schedule(turn);
    return true;
  }
  private schedule(turn:Turn) {
    if(turn.timer||turn.winner)return;
    turn.timer=setTimeout(()=>{
      turn.timer=undefined;
      if(this.turn!==turn||turn.winner||!turn.captions.length)return;
      turn.winner='caption';
      const last=turn.captions.at(-1)!;
      this.emit({...last,text:[...new Set(turn.captions.map(c=>c.text))].join(' ').slice(-6000)},'caption');
      turn.captions=[];
    },this.fallbackMs);turn.timer.unref();
  }
  close(){clearTimeout(this.turn?.timer);this.turn=undefined;this.oldIds.clear();}
}
