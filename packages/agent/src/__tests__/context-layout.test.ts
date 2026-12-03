import { describe, expect, it } from "vitest";
import type { ChatDecisionContext } from "../chat-contracts";
import { serializeChatContext } from "../chat-prompt";
import { contextCacheLayout } from "../context-layout";
import type { DayDecisionContext } from "../day-contracts";
import { serializeDayContext } from "../day-prompt";

const maxBytes = 32_768;
const chat: ChatDecisionContext = {
  protocolVersion: "chat-turn.v1",
  now: { date: "2026-10-15", weekday: "周四", time: "09:00" },
  draft: { mode: "outing", notes: null },
  missing: ["start"],
  city: { name: "杭州", location: "unknown" },
  trip: { version: 1, date: "2026-10-15", stops: [] },
  conversation: [{ role: "user", text: "上午逛展，下午喝茶。" }],
  observations: [],
  feedback: null,
  remaining: { model: 6, searches: 4, weather: 1 },
  intent: ["advice"],
  preferences: ["p1: 少走路（出行）"],
  earlier: "已经约好上午的讲解。",
  said: { text: "说的是杭州。", asked: false },
  next: "查展览",
};
const day: DayDecisionContext = {
  protocolVersion: "day-planning.v1",
  requirements: {
    date: "2026-10-15",
    window: { startsAt: 540, endsAt: 1080 },
    startPlaceId: "p1",
    endPlaceId: "p2",
    interests: [{ id: "i1", text: "逛展" }],
    pace: "standard",
    bufferMinutes: 10,
    travel: { allowed: ["walking"], prefer: "balanced" },
  },
  places: [{ placeId: "p1", name: "虚构住处" }, { placeId: "p2", name: "虚构展馆" }],
  activities: [],
  searches: [],
  triedOrders: [["a1"]],
  latestAttempt: { attemptId: "attempt-1", order: ["a1"], status: "not_scheduled", issues: [] },
  routes: [{ fromPlaceId: "p1", toPlaceId: "p2", status: "known", travelMinutes: 15 }],
  feedback: null,
  remaining: { model: 9, searches: 2, tries: 3, routes: 10, semanticRepairs: 2 },
};

function throughArray(serialized: string, key: string, array: readonly unknown[]): Buffer {
  const field = `"${key}":${JSON.stringify(array).slice(0, -1)}`;
  const end = serialized.indexOf(field);
  expect(end).toBeGreaterThanOrEqual(0);
  return Buffer.from(serialized.slice(0, end + field.length));
}

describe("context cache layout", () => {
  it("opts in to the prefix layout through the shared flag", () => {
    expect(contextCacheLayout({ CONTEXT_CACHE_LAYOUT: "prefix" })).toBe("prefix");
    expect(contextCacheLayout({ CONTEXT_CACHE_LAYOUT: "legacy" })).toBe("legacy");
    expect(contextCacheLayout({})).toBe("legacy");
  });

  it("preserves the preceding chat bytes when a turn appends history and changes the card and clock", () => {
    let previous = chat;
    for (const time of ["09:01", "09:02"]) {
      const next: ChatDecisionContext = {
        ...previous,
        now: { ...previous.now, time },
        draft: { mode: "outing", notes: time },
        missing: [],
        conversation: [...previous.conversation, { role: "assistant", text: "几点出发？" }, { role: "user", text: time }],
      };
      const prefix = throughArray(serializeChatContext(previous, maxBytes, "prefix"), "conversation", previous.conversation);
      expect(Buffer.from(serializeChatContext(next, maxBytes, "prefix")).subarray(0, prefix.length)).toEqual(prefix);
      const legacy = throughArray(serializeChatContext(previous, maxBytes, "legacy"), "conversation", previous.conversation);
      expect(Buffer.from(serializeChatContext(next, maxBytes, "legacy")).subarray(0, legacy.length)).not.toEqual(legacy);
      previous = next;
    }
  });

  it("preserves chat search observations across card writes and feedback", () => {
    const search: ChatDecisionContext = {
      ...chat,
      observations: [{ tool: "search_place", mention: "虚构展馆", purpose: "visit", candidates: [] }],
    };
    const update: ChatDecisionContext = {
      ...search,
      draft: { mode: "outing", notes: "到展馆附近" },
      remaining: { ...chat.remaining, model: 4 },
      observations: [...search.observations, { tool: "update_requirements", changed: true }],
    };
    const repair = { ...update, feedback: { code: "confirm_time" }, remaining: { ...update.remaining, model: 3 } };
    const searched = throughArray(serializeChatContext(search, maxBytes, "prefix"), "observations", search.observations);
    const updated = throughArray(serializeChatContext(update, maxBytes, "prefix"), "observations", update.observations);
    expect(Buffer.from(serializeChatContext(update, maxBytes, "prefix")).subarray(0, searched.length)).toEqual(searched);
    expect(Buffer.from(serializeChatContext(repair, maxBytes, "prefix")).subarray(0, updated.length)).toEqual(updated);
  });

  it("keeps existing route bytes before appended orders and new routes during trials and finish", () => {
    const second: DayDecisionContext = {
      ...day,
      triedOrders: [...day.triedOrders, ["a2", "a1"]],
      latestAttempt: { attemptId: "attempt-2", order: ["a2", "a1"], status: "success", issues: [] },
      routes: [...day.routes, { fromPlaceId: "p2", toPlaceId: "p1", status: "known", travelMinutes: 20 }],
      remaining: { ...day.remaining, model: 8, tries: 2, routes: 9 },
    };
    const repair = { ...second, feedback: { code: "choose_attempt" }, remaining: { ...second.remaining, model: 7 } };
    const finish = { ...repair, feedback: null, remaining: { ...repair.remaining, model: 6 } };
    for (const [previous, next] of [[day, second], [second, repair], [repair, finish]]) {
      const prefix = throughArray(serializeDayContext(previous, maxBytes, "prefix"), "routes", previous.routes);
      expect(Buffer.from(serializeDayContext(next, maxBytes, "prefix")).subarray(0, prefix.length)).toEqual(prefix);
    }
  });

  it("reorders only JSON keys and preserves the exact UTF-8 size limit with and without optional fields", () => {
    const check = (serialize: (bytes: number, layout: "legacy" | "prefix") => string, original: unknown) => {
      const legacy = serialize(maxBytes, "legacy");
      const prefix = serialize(maxBytes, "prefix");
      expect(legacy).toBe(JSON.stringify(original));
      expect(JSON.parse(prefix)).toEqual(JSON.parse(legacy));
      expect(prefix).not.toBe(legacy);
      const bytes = Buffer.byteLength(legacy);
      expect(bytes).toBeGreaterThan(legacy.length);
      for (const layout of ["legacy", "prefix"] as const) {
        expect(Buffer.byteLength(serialize(bytes, layout))).toBe(bytes);
        expect(() => serialize(bytes - 1, layout)).toThrow("context_limit");
      }
    };
    const minimalChat = { ...chat, trip: undefined, preferences: undefined, intent: undefined, earlier: undefined, said: undefined, next: undefined };
    for (const context of [chat, minimalChat]) {
      check((bytes, layout) => serializeChatContext(context, bytes, layout), context);
    }
    check((bytes, layout) => serializeDayContext(day, bytes, layout), day);
  });
});
