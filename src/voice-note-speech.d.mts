export function speechWords(text: string): string;
export function generateVoiceNote(text: string, apiKey: string): Promise<{ bytes: Buffer; transcript: string; seconds: number }>;
