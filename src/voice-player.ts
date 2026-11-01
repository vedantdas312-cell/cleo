// Only called after signature verification. No transcript, remote resources or scripts.
export function voicePlayer(url: URL) {
  const source = new URL(url); source.searchParams.delete('play');
  const escaped = (source.pathname+source.search).replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex,nofollow"><title>Cleo · Voice reply</title><style>body{margin:0;background:#f6f3ed;color:#252923;font:18px/1.5 system-ui,sans-serif;min-height:100svh;display:grid;place-items:center}main{width:min(86vw,440px);padding:32px}h1{font-size:32px;letter-spacing:-1px;margin:0 0 8px}p{color:#5c6258}audio{width:100%;margin:24px 0}small{display:block;font-size:14px;color:#6b7068}a{color:#375e42}</style></head><body><main><h1>A reply from Cleo</h1><p>Tap play to listen.</p><audio controls preload="metadata" aria-label="Cleo’s AI voice reply" src="${escaped}"></audio><small>AI-generated voice · This link lasts 15 minutes. Ask Cleo for a fresh link if it expires.</small></main></body></html>`;
}

export function audioRange(value: string | undefined, length: number): {start:number;end:number} | null {
  if (!value) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) throw new Error('Invalid range');
  const start = match[1] ? Number(match[1]) : Math.max(0,length-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]),length-1) : length-1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || start>=length || end<start) throw new Error('Invalid range');
  return {start,end};
}
