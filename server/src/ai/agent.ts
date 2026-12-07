import Anthropic from '@anthropic-ai/sdk';
import type { z } from 'zod';
import { config } from '../config.js';
import { claude, FALLBACK_BETA, translateError, type Effort } from './claude.js';

/** A client tool the assistant can call. `run` reports failures as an error result instead of throwing. */
export interface AgentTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  schema: z.ZodType;
  run: (input: unknown, ctx: { id: string; signal: AbortSignal }) => Promise<{ content: string; isError?: boolean }>;
}

export interface AgentHooks {
  onText: (delta: string) => void;
  /** Text streamed by an attempt that is being retried must be discarded: keep only the first `length` chars. */
  onRewind: (length: number) => void;
  /** The model started writing a tool call (its input is still streaming). */
  onToolPending?: (id: string, name: string) => void;
}

export interface AgentResult {
  text: string;
  stopReason: string | null;
  refused: boolean;
  /** A tool call was cut off by max_tokens and was not run. */
  truncated: boolean;
  toolCalls: number;
}

/**
 * Streaming manual tool loop: text deltas stream to the client while the model works, tool calls are
 * validated before they run, and the results go back to the model until it finishes its answer.
 */
export async function runAgent(o: {
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools: AgentTool[];
  signal: AbortSignal;
  hooks: AgentHooks;
  maxIterations?: number;
  maxTokens?: number;
  effort?: Effort;
}): Promise<AgentResult> {
  const messages = [...o.messages];
  const byName = new Map(o.tools.map((t) => [t.name, t]));
  const defs: Anthropic.Beta.BetaTool[] = o.tools.map((t) => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
    // Inputs stream as they are generated; every input is validated with zod before it runs.
    eager_input_streaming: true,
  }));
  let text = '';
  let toolCalls = 0;
  let retries = 0;
  let lastStop: string | null = null;
  const maxIterations = o.maxIterations ?? 5;

  for (let i = 0; i < maxIterations; i++) {
    const before = text;
    let first = true;
    const stream = claude().beta.messages.stream(
      {
        model: config.anthropic.model,
        max_tokens: o.maxTokens ?? 32000,
        system: o.system,
        messages,
        tools: defs,
        tool_choice: { type: 'auto' },
        betas: [FALLBACK_BETA],
        fallbacks: 'default' as const,
        output_config: { effort: o.effort ?? 'low' },
      },
      { signal: o.signal },
    );
    stream.on('text', (delta) => {
      // Separate the answer written after tool results from the text written before them.
      const piece = first && text && !text.endsWith('\n') ? `\n\n${delta}` : delta;
      first = false;
      text += piece;
      o.hooks.onText(piece);
    });
    stream.on('streamEvent', (ev) => {
      if (ev.type === 'content_block_start' && ev.content_block.type === 'tool_use') {
        o.hooks.onToolPending?.(ev.content_block.id, ev.content_block.name);
      }
    });

    let msg: Anthropic.Beta.BetaMessage;
    try {
      msg = await stream.finalMessage();
      retries = 0;
    } catch (err) {
      // A tool input the SDK could not parse, or a connection dropped mid-stream: re-issue the same turn.
      // API errors (auth, rate limit, abort…) are not retried here.
      if (err instanceof Anthropic.APIError || o.signal.aborted || retries++ >= 2) translateError(err);
      text = before;
      o.hooks.onRewind(before.length);
      i--;
      continue;
    }
    lastStop = msg.stop_reason;

    // A refusal can cut a tool call off mid-input: never run that turn's tools.
    if (msg.stop_reason === 'refusal') return { text, stopReason: lastStop, refused: true, truncated: false, toolCalls };
    if (msg.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: msg.content });
      continue;
    }
    const uses = msg.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (!uses.length) break;
    // A tool input cut off at max_tokens can still parse as a valid (partial) object: do not run it.
    if (msg.stop_reason === 'max_tokens') return { text, stopReason: lastStop, refused: false, truncated: true, toolCalls };

    messages.push({ role: 'assistant', content: msg.content });
    toolCalls += uses.length;
    const results = await Promise.all(
      uses.map(async (u): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
        const tool = byName.get(u.name);
        if (!tool) return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: `Unknown tool: ${u.name}` };
        const parsed = tool.schema.safeParse(u.input);
        if (!parsed.success) {
          return { type: 'tool_result', tool_use_id: u.id, is_error: true, content: JSON.stringify({ INVALID_JSON: JSON.stringify(u.input) }) };
        }
        const r = await tool.run(parsed.data, { id: u.id, signal: o.signal });
        return { type: 'tool_result', tool_use_id: u.id, content: r.content, ...(r.isError ? { is_error: true } : {}) };
      }),
    );
    if (o.signal.aborted) break;
    messages.push({ role: 'user', content: results });
  }
  return { text, stopReason: lastStop, refused: false, truncated: false, toolCalls };
}
