import type Anthropic from '@anthropic-ai/sdk';
import type { AiSetup } from './setup.js';

/** What Gemini said, kept as it came: it wants its own words back, with their signatures. */
export interface GeminiBlock { type: 'gemini'; parts: object[]; calls: { id: string; name: string; given: boolean }[] }
export type Block = Anthropic.Beta.BetaContentBlockParam;
export type Message = Anthropic.Beta.BetaMessageParam;
export interface ToolSpec { name: string; description: string; input_schema: object }
export interface ToolCall { id: string; name: string; input: unknown }
export interface Reply { /** Goes back into the conversation exactly as it is. */ content: Block[]; text: string; calls: ToolCall[]; stop: string; tokens: { input: number; output: number; cached: number }; cost: number; model: string }
export interface Thought { /** One piece of work stays with the service it began with. */ setup: AiSetup; system: string; messages: Message[]; tools: ToolSpec[]; /** Answer now, without another tool. */ last?: boolean; effort: 'low' | 'medium' | 'high'; signal: AbortSignal; /** For a person who asks, or for the agents. */ work: 'ask' | 'agent'; onText?: (text: string) => void }
/** What went wrong, in words for the person on the screen. */
export class AiError extends Error {
  /** key: the service refuses the key, and asking again does not help. service: it does not answer now. */
  constructor(message: string, readonly trouble?: 'key' | 'service', /** For the platform admin. */ readonly problem?: string) { super(message); }
}
export const SAYS = {
  key: 'The AI service did not accept the key of this platform', busy: 'The AI service is busy. Try again in a minute.', away: 'The AI service cannot be reached. Try again in a minute.',
  broken: 'The AI service has a problem. Try again in a minute.', refused: 'The AI service refused the request', slow: 'This took too long. Ask for a smaller part.',
};
/** US dollars for a million tokens: read, written, and read again from the cache. An unknown model counts as the dearest one. */
export const DEAREST: [number, number, number] = [8, 40, 0.4];
