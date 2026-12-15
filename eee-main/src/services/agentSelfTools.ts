// The two tools an agent uses to change ITS OWN memory and SOUL (M-179, BR-SC-20).
// Only on the user's explicit request (RULES.md §2); only the owner can save —
// people an agent is shared with get a clear refusal. They never touch ERP data
// and cannot touch the hard rules (those live on the model host).
// Pure logic + an injected save function, so the self-test runs it with fakes.

import type { Tool } from './supplyChainTools';

export const SOUL_MAX = 4000;
export const MEMORY_MAX = 6000;

export type EditArgs = { action?: unknown; text?: unknown; old_text?: unknown };

/** Apply one edit to a SOUL or memory text. */
export function applyEdit(current: string, a: EditArgs, max: number): { next: string } | { error: string } {
  const action = String(a.action ?? 'add');
  const text = typeof a.text === 'string' ? a.text.trim() : '';
  const old = typeof a.old_text === 'string' ? a.old_text.trim() : '';
  let next: string;
  if (action === 'add') {
    if (!text) return { error: 'text is empty' };
    const line = /^[-*#]/.test(text) ? text : `- ${text}`;
    next = current.trim() ? `${current.trimEnd()}\n${line}` : line;
  } else if (action === 'remove' || action === 'replace') {
    if (!old) return { error: 'old_text is required: copy the exact words to change from the current text' };
    if (!current.includes(old)) return { error: 'old_text was not found in the current text; nothing changed' };
    if (action === 'remove') {
      // Remove the whole line(s) holding the words.
      next = current.split('\n').filter(l => !l.includes(old)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
    } else {
      if (!text) return { error: 'text is empty' };
      next = current.replace(old, text);
    }
  } else {
    return { error: `unknown action: ${action}` };
  }
  if (next.length > max) return { error: `too long: at most ${max} characters (would be ${next.length}). Remove something first.` };
  return { next };
}

export interface SelfAgent { id: number; soul: string; memory: string }

export function makeSelfTools(
  agent: SelfAgent,
  canEdit: boolean,
  save: (field: 'soul' | 'memory', value: string) => Promise<void>,
): Tool[] {
  const live = { soul: agent.soul ?? '', memory: agent.memory ?? '' };
  const mk = (field: 'soul' | 'memory', name: string, description: string, max: number): Tool => ({
    def: {
      type: 'function',
      function: {
        name,
        description,
        parameters: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['add', 'remove', 'replace'], description: 'add = append a new line; remove = delete the line containing old_text; replace = replace old_text with text.' },
            text: { type: 'string', description: 'The new text (for add / replace). Write it in the user\'s language, short and factual.' },
            old_text: { type: 'string', description: 'For remove / replace: the exact words from the current text.' },
          },
          required: ['action'],
        },
      },
    },
    run: async (args) => {
      if (!canEdit) return { error: 'This agent was shared with you: only its owner can change its memory or SOUL. Nothing changed.' };
      const r = applyEdit(live[field], args, max);
      if ('error' in r) return { error: r.error };
      await save(field, r.next);
      live[field] = r.next;
      return { ok: true, field, action: args.action ?? 'add', characters: r.next.length, current: r.next.slice(-600) };
    },
  });
  return [
    mk('memory', 'update_agent_memory',
      'Change YOUR OWN long-term memory (facts, preferences and context to remember across chats). '
      + 'Call ONLY when the user explicitly asks you to remember, forget or correct something. Never for ERP data. Tell the user what you changed.',
      MEMORY_MAX),
    mk('soul', 'update_agent_soul',
      'Change YOUR OWN SOUL (persona: tone, answer style, focus). '
      + 'Call ONLY when the user explicitly asks you to change how you behave or answer. It cannot change the hard RULES. Tell the user what you changed.',
      SOUL_MAX),
  ];
}

export const SELF_TOOL_NAMES = ['update_agent_memory', 'update_agent_soul'];
