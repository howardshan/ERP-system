// Conversation memory for the supply chain AI agent.
//
// The local model only sees num_ctx tokens (16k). The gateway's agent profile,
// the tool definitions and the reply take a fixed part of that, so the chat
// history gets a budget. Before each turn:
//   1. Old tool results (before the latest question) are shortened: the answer
//      that followed already used them, and they are by far the largest part.
//   2. If the history is still over budget, the oldest turns are folded into a
//      running summary written by the same local model ("compaction"), and only
//      the last few turns are kept word for word.
// The summary is sent with the system prompt, so the agent still "remembers"
// what was asked and found earlier. Everything here is pure logic: the model
// call is passed in, so the self-test can run it with a fake model.

import type { OllamaMessage } from './ollamaApi';

/** Tokens the chat history may use (the rest of num_ctx is profile + tools + reply). */
export const HISTORY_BUDGET = 6000;
/** Turns (a question and everything after it) always kept word for word. */
export const KEEP_TURNS = 2;
/** Old tool results longer than this are shortened. */
const TOOL_KEEP_CHARS = 300;

/** Rough token count: CJK characters ≈ 1 token each, other text ≈ 4 characters per token. */
export function estimateTokens(text: string): number {
  let cjk = 0;
  for (const ch of text) if (/[　-鿿가-힯＀-￯]/.test(ch)) cjk++;
  return cjk + Math.ceil((text.length - cjk) / 4);
}

export function messagesTokens(msgs: OllamaMessage[]): number {
  return msgs.reduce((n, m) => n + 4 + estimateTokens(m.content ?? '')
    + (m.tool_calls ? estimateTokens(JSON.stringify(m.tool_calls)) : 0), 0);
}

/** Split a history into turns; each turn starts with a user message. */
export function splitTurns(history: OllamaMessage[]): OllamaMessage[][] {
  const turns: OllamaMessage[][] = [];
  for (const m of history) {
    if (m.role === 'user' || turns.length === 0) turns.push([m]);
    else turns[turns.length - 1].push(m);
  }
  return turns;
}

/** Shorten tool results in every turn except the last one. Never touches user / assistant text. */
export function trimOldToolResults(history: OllamaMessage[]): OllamaMessage[] {
  const turns = splitTurns(history);
  return turns.flatMap((turn, i) => (i === turns.length - 1 ? turn : turn.map(m => {
    if (m.role !== 'tool' || (m.content ?? '').length <= TOOL_KEEP_CHARS) return m;
    return {
      ...m,
      content: `${m.content.slice(0, TOOL_KEEP_CHARS)}… [earlier ${m.tool_name ?? 'tool'} result shortened (${m.content.length} characters); `
        + 'the answer after it already used it — call the tool again if exact rows are needed]',
    };
  })));
}

/** Plain-text transcript of some turns, for the summariser (tool calls by name only). */
export function transcriptOf(turns: OllamaMessage[][]): string {
  const lines: string[] = [];
  for (const turn of turns) {
    for (const m of turn) {
      if (m.role === 'user') lines.push(`USER: ${m.content}`);
      else if (m.role === 'assistant') {
        if (m.tool_calls?.length) lines.push(`(assistant looked up: ${m.tool_calls.map(c => `${c.function.name} ${JSON.stringify(c.function.arguments ?? {})}`).join('; ')})`);
        if (m.content?.trim()) lines.push(`ASSISTANT: ${m.content.trim()}`);
      } else if (m.role === 'tool') {
        lines.push(`(result of ${m.tool_name ?? 'tool'}: ${(m.content ?? '').slice(0, 600)})`);
      }
    }
  }
  return lines.join('\n');
}

export function summaryPrompt(previous: string | null, transcript: string): OllamaMessage[] {
  // One user message (no system message): the gateway then sends it to the model as it is,
  // without the agent profile, which a summary does not need.
  return [{
    role: 'user',
    content: [
      'You keep the running memory of a conversation between a user and an ERP supply chain assistant.',
      'Write an updated summary that merges the previous summary with the new part of the conversation.',
      'Keep: what the user asked and wants, item codes / lots / vendors / PO numbers mentioned, numbers and dates found, conclusions, and questions still open.',
      'Only use what is written below. Never add facts, numbers or guesses. If something was uncertain, say it was uncertain.',
      'Use short bullet points, at most 250 words, in the same language the user writes in. Output only the summary.',
      '',
      `PREVIOUS SUMMARY:\n${previous?.trim() || '(none)'}`,
      '',
      `NEW PART OF THE CONVERSATION:\n${transcript}`,
    ].join('\n'),
  }];
}

export type Summarize = (messages: OllamaMessage[]) => Promise<string>;

export interface Memory {
  /** Running summary of turns no longer sent word for word. */
  summary: string | null;
  /** Messages still sent word for word (no system message). */
  history: OllamaMessage[];
  /** How many turns have been folded into the summary so far. */
  summarizedTurns: number;
}

export function contextTokens(mem: Memory): number {
  return messagesTokens(mem.history) + (mem.summary ? estimateTokens(mem.summary) : 0);
}

/**
 * Fold all but the last `keep` turns into the summary. Returns the memory unchanged
 * when there is nothing old enough to fold.
 */
export async function compact(mem: Memory, summarize: Summarize, keep = KEEP_TURNS): Promise<Memory> {
  const turns = splitTurns(mem.history);
  if (turns.length <= keep) return mem;
  const old = turns.slice(0, turns.length - keep);
  const text = (await summarize(summaryPrompt(mem.summary, transcriptOf(old)))).trim();
  if (!text) throw new Error('the model returned an empty summary');
  return { summary: text, history: turns.slice(-keep).flat(), summarizedTurns: mem.summarizedTurns + old.length };
}

/**
 * Get the memory ready for the next question: shorten old tool results, then
 * compact if still over budget. `compacted` says whether a summary was written.
 */
export async function prepare(mem: Memory, summarize: Summarize, budget = HISTORY_BUDGET): Promise<{ mem: Memory; compacted: boolean }> {
  let next: Memory = { ...mem, history: trimOldToolResults(mem.history) };
  if (contextTokens(next) <= budget) return { mem: next, compacted: false };
  next = await compact(next, summarize);
  // Still too big (a single huge turn): keep only the last turn.
  if (contextTokens(next) > budget) next = await compact(next, summarize, 1);
  return { mem: next, compacted: true };
}

/** The memory part of the system prompt. */
export function memoryPrompt(summary: string | null): string {
  if (!summary?.trim()) return '';
  return [
    'Summary of the earlier part of this conversation (your memory — older messages are not shown word for word):',
    summary.trim(),
    'Use it to understand follow-up questions. For exact current numbers, call the tools again.',
  ].join('\n');
}
