/** Speech-to-text for speaking takes: the provider interface, the take limits and the audio check. The plugin's one
 * provider is ElevenLabs (elevenlabs.ts). */

/** Decoded bytes of one take, checked before any call. */
export const MAX_TAKE_BYTES = 1024 * 1024;
/** The card stops recording here. */
export const MAX_TAKE_SECONDS = 20;
/** The longest take accepted: the card's stop at MAX_TAKE_SECONDS may run a little over. */
export const MAX_CLAIMED_SECONDS = MAX_TAKE_SECONDS + 0.5;
/** Takes written down at once across cards, apart from the speech generations. */
export const MAX_CONCURRENT_TRANSCRIPTIONS = 2;

export interface TranscriptWord { text: string; start: number; end: number }

export interface Transcript {
  text: string;
  /** Spoken words only, with their times in seconds. */
  words: TranscriptWord[];
  durationSeconds?: number;
}

export interface TranscriptionRequest {
  audio: Uint8Array;
  mimeType: string;
  /** Base language code, such as "zh". */
  language: string;
  apiKey: string;
  /** Ends with the plugin; a request still running is cancelled. */
  lifetime?: AbortSignal;
}

export interface SpeechToTextProvider {
  readonly id: string;
  readonly label: string;
  transcribe(request: TranscriptionRequest): Promise<Transcript>;
}

const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
const startsWith = (bytes: Uint8Array, prefix: number[], offset = 0) => prefix.every((byte, index) => bytes[offset + index] === byte);

/** The allowed recording types, each with the bytes its files start with. */
const AUDIO_SIGNATURES: Record<string, (bytes: Uint8Array) => boolean> = {
  "audio/webm": bytes => startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3]),
  "audio/ogg": bytes => startsWith(bytes, ascii("OggS")),
  "audio/mp4": bytes => startsWith(bytes, ascii("ftyp"), 4),
  "audio/wav": bytes => startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WAVE"), 8),
};

/** File name extension per allowed type, for the upload. */
export const TAKE_EXTENSIONS: Record<string, string> = { "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/wav": "wav" };

/** "audio/webm;codecs=opus" → "audio/webm". */
export function baseMimeType(mimeType: string): string {
  return mimeType.split(";")[0]!.trim().toLowerCase();
}

/** A take that sending again can never fix: record a new one. */
export const BAD_AUDIO = "This take can't be used. Record it again.";
export const TOO_LONG = `That take is longer than ${MAX_TAKE_SECONDS} seconds. Record a shorter one.`;

/** Refuses a take that is empty, too large, of another type, or whose bytes don't match its type. */
export function takeAudioProblem(bytes: Uint8Array, mimeType: string): string | undefined {
  const type = baseMimeType(mimeType);
  const matches = Object.hasOwn(AUDIO_SIGNATURES, type) ? AUDIO_SIGNATURES[type] : undefined;
  if (!matches || bytes.byteLength === 0 || bytes.byteLength > MAX_TAKE_BYTES || !matches(bytes)) return BAD_AUDIO;
  return undefined;
}
