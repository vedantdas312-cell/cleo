// Only bounded, read-only conversation can skip model-based routing. Explicitly
// naming Cleo supplies addressing; anything beyond ordinary dialogue still needs
// contextual interpretation before it can change a permission or private lane.
export function directMeetingConversation(text:string):'greet'|'speak'|undefined {
  if(text.length>600||/[\r\n]/.test(text))return;
  const value=text.normalize('NFKC').toLowerCase().trim().replace(/[?.!]+$/,'').trim().replace(/\s+/g,' ');
  const prefix=/^(?:(?:hi|hello|hey)\s+)?cleo(?:\s*[,:-]\s*|\s+)/.exec(value);
  const suffix=/\s*,?\s*cleo$/.exec(value);
  if(!prefix&&!suffix)return;
  const request=(prefix?value.slice(prefix[0].length):value.slice(0,suffix!.index)).trim();
  if(!request)return 'greet';
  if(/^(?:hi|hello|hey|good (?:morning|afternoon|evening)|how are you(?: doing)?)$/.test(request))return 'greet';
  if(/\b(?:accept|agree|approve|commit|waive|offer|counteroffer|counter|propose|negotiate|modify|redraft|rewrite|concede|take over|share|screen|private|secret|remind|message|text|stop|quiet|leave|next|previous|select|walk through|ignore)\b/.test(request)
    ||/\b(?:change|remove|delete|add) (?:this|that|it|the)\b/.test(request)
    ||/\b(?:should|could) (?:i|we) (?:say|respond|reply|offer|counter|propose)\b/.test(request))return;
  if(/^(?:(?:can|could|would) you (?:please )?(?:explain|describe|clarify|tell (?:me|us) about|help (?:me|us) understand)|(?:please )?(?:explain|describe|clarify|tell (?:me|us) about)|(?:what|why|how|when|where|which|who|whose|is|are|was|were|do|does|did)\b)/.test(request)
    ||/^(?:talk (?:to|with) (?:me|us)|let's (?:talk|chat))(?: like (?:a friend|friends))?$/.test(request))return 'speak';
}

// Exact follow-up phrases cannot append navigation, disclosure or a proposal.
export function isSimpleMeetingFollowup(text:string):boolean {
  if(text.length>160)return false;
  const value=text.normalize('NFKC').toLowerCase().trim().replace(/[?.!]$/,'').trim();
  return /^(?:(?:can|could|would) you )?(?:please )?(?:explain (?:that|this)(?: (?:more simply|in (?:simple|simpler|plain) (?:words|terms|english)))?|(?:make|say) (?:that|this) (?:simpler|more simply)|give (?:me|us) (?:an example|a simple example)|repeat (?:that|the last part))(?: please)?$/.test(value)
    || /^(?:and )?(?:what (?:does that mean|do you mean(?: by that)?)|why (?:does that matter|is that important)|how does that (?:help|work))$/.test(value);
}
