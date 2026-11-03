// Only these read-only clarification requests can skip model-based routing.
// Exact, bounded phrases cannot append a navigation, disclosure or proposal.
export function isSimpleMeetingFollowup(text:string):boolean {
  if(text.length>160)return false;
  const value=text.normalize('NFKC').toLowerCase().trim().replace(/[?.!]$/,'').trim();
  return /^(?:(?:can|could|would) you )?(?:please )?(?:explain (?:that|this)(?: (?:more simply|in (?:simple|simpler|plain) (?:words|terms|english)))?|(?:make|say) (?:that|this) (?:simpler|more simply)|give (?:me|us) (?:an example|a simple example)|repeat (?:that|the last part))(?: please)?$/.test(value)
    || /^(?:and )?(?:what (?:does that mean|do you mean(?: by that)?)|why (?:does that matter|is that important)|how does that (?:help|work))$/.test(value);
}
