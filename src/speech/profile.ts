// Match the Mac voice without loading the desktop session, tools or context.
export const realtimeModel = 'gpt-realtime-2.1';
export function realtimeOutput() {
  return { voice: 'marin', format: { type: 'audio/pcm' as const, rate: 24000 as const } };
}
