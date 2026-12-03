import { DecisionModelError } from "@tripquest/agent";
import { CHAT_LIMITS, chatSystemPrompt, serializeChatContext, type ChatDecisionModel } from "@tripquest/agent/chat";

export interface CacheCall {
  readonly turn: number;
  readonly firstDifference: string | null;
  readonly sharedContextBytes: number | null;
  readonly hit: number | null;
  readonly miss: number | null;
}

/** 只保留上一请求作本题内比较，报告仅含字段名、字节数和供应商计数。 */
export function conversationCacheTrace() {
  const calls: CacheCall[] = [];
  let previous: { system: string; json: string } | undefined;
  function observe(model: ChatDecisionModel, turn: number): ChatDecisionModel {
    return {
      mode: model.mode,
      provider: model.provider,
      model: model.model,
      async decide(context, options) {
        const system = options.system ?? chatSystemPrompt(context);
        const json = serializeChatContext(context, CHAT_LIMITS.contextBytes);
        let firstDifference: string | null = null;
        let sharedContextBytes: number | null = null;
        if (previous && system !== previous.system) {
          firstDifference = "system";
          sharedContextBytes = 0;
        } else if (previous) {
          const a = Buffer.from(previous.json);
          const b = Buffer.from(json);
          let offset = 0;
          while (offset < a.length && offset < b.length && a[offset] === b[offset]) offset++;
          sharedContextBytes = offset;
          const before = Object.entries(JSON.parse(previous.json) as Record<string, unknown>);
          const after = Object.entries(JSON.parse(json) as Record<string, unknown>);
          const index = after.findIndex(([key, value], i) =>
            before[i]?.[0] !== key || JSON.stringify(before[i]?.[1]) !== JSON.stringify(value));
          firstDifference = index >= 0 ? after[index]![0] : before[after.length]?.[0] ?? null;
        }
        previous = { system, json };
        let usage = null;
        try {
          const reply = await model.decide(context, options);
          usage = reply.usage;
          return reply;
        } catch (error) {
          if (error instanceof DecisionModelError) usage = error.metadata?.usage ?? null;
          throw error;
        } finally {
          calls.push({
            turn, firstDifference, sharedContextBytes,
            hit: usage?.cacheHitTokens ?? null,
            miss: usage?.cacheMissTokens ?? null,
          });
        }
      },
    };
  }
  return { calls, observe };
}
