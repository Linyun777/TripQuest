import { describe, expect, it } from "vitest";
import type { ChatDecisionModel } from "@tripquest/agent/chat";
import { CACHE_CASES, cacheDatasetDigest } from "../v29/cache-dataset";
import { conversationCacheTrace } from "../v29/conversation-cache";
import { runConversationRow } from "../v29/conversation-run";
import { DATES_CASES } from "../v44/dates-dataset";
import { datesAfterTurn } from "../v44/dates-run";

const model = (decide: ChatDecisionModel["decide"]): ChatDecisionModel => ({
  mode: "scripted", provider: "test", model: "test", decide,
});

describe("conversation cache evaluation", () => {
  it("freezes ten distinct multi-turn scenarios and their scoring before the live comparison", () => {
    expect(new Set(CACHE_CASES.map((item) => item.id)).size).toBe(10);
    expect(CACHE_CASES.every((item) => item.turns.length >= 3 && item.turns.length <= 6)).toBe(true);
    expect(cacheDatasetDigest()).toBe("d243ef4f9c82042053dddd540f86fcd088cf6a555215718e1113498285f8ee4b");
  });

  it("keeps provider counters separate from local shared bytes and hides request contents", async () => {
    const trace = conversationCacheTrace();
    const measured = model(async () => ({
      decision: {}, usage: { inputTokens: 3, outputTokens: 1, totalTokens: 4, cacheHitTokens: 0, cacheMissTokens: 3 },
    }));
    const input = {
      protocolVersion: "chat-turn.v1" as const, now: { date: "2026-10-15", weekday: "周四", time: "09:00" },
      draft: {}, missing: [], city: { name: "合成城市", location: "unknown" as const },
      conversation: [], observations: [], feedback: null, remaining: { model: 2, searches: 1, weather: 1 },
    };
    const options = { signal: new AbortController().signal, system: "合成规则" };
    const first = trace.observe(measured, 1);
    await first.decide(input, options);
    await first.decide({ ...input, remaining: { ...input.remaining, model: 1 } }, options);
    const next = trace.observe(model(async () => ({ decision: {}, usage: null })), 2);
    await next.decide(input, { ...options, system: "另一种规则" });
    expect(trace.calls[0]).toMatchObject({ turn: 1, sharedContextBytes: null, hit: 0, miss: 3 });
    expect(trace.calls[1]?.firstDifference).toBe("remaining");
    expect(trace.calls[1]?.sharedContextBytes).toBeGreaterThan(0);
    expect(trace.calls[2]).toEqual({ turn: 2, firstDifference: "system", sharedContextBytes: 0, hit: null, miss: null });
    expect(JSON.stringify(trace.calls)).not.toMatch(/城市|规则/);
  });

  it("keeps the failed D04 turn visible and protects dates when the next model adds a night", async () => {
    let turn = 0;
    const row = await runConversationRow("dates", DATES_CASES.find((item) => item.id === "D04")!, () => {
      turn++;
      return model(async (context) => {
        const decision = turn === 1 ? { action: "update_requirements", patch: { choose: [{ target: "v1", option: 1 }] } }
          : !context.observations.length ? { action: "update_requirements", patch: { dates: { from: "2026-10-24", to: "2026-10-26" } } }
          : { action: "reply", text: "从哪出发？", ask: true };
        return { decision, usage: null };
      });
    }, undefined, datesAfterTurn);
    expect(row.passed).toBe(false);
    expect(row.failures.join(" ")).toContain("omit patch.choose");
    expect(row.checks.filter((check) => !check.passed).map((check) => check.name)).toEqual(["no_failed_turn"]);
    expect(row.card?.dates).toBe("2026-10-24..2026-10-25");
    expect(row.cache).toBeUndefined();
    expect(row.cacheCalls?.some((call) => call.turn === 2)).toBe(true);
  });
});
