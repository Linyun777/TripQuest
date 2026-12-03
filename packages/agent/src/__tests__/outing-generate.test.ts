import { describe, expect, it } from "vitest";
import type { OutingPlanInput } from "@tripquest/application/outing-allocation";
import { PlanningFixtureProvider, planningFixtureEvidence, planningFixturePlaces } from "@tripquest/providers/planning-fixture";
import { createDayPlanningRunner } from "../day-graph";
import { createDayScriptedModel } from "../day-scripted";
import { generateOuting } from "../outing-generate";

// 演示地点里有两家“演示博物馆”：每天都想去博物馆时，第二天应该换另一家。
const now = () => Date.parse("2026-10-08T10:00:00+08:00");
const places = planningFixturePlaces();
const selection = (index: number) => ({ place: places[index], evidence: planningFixtureEvidence(now()) });
const provider = new PlanningFixtureProvider(now);
const input: OutingPlanInput & { pace: "standard"; cityAdcode: string } = {
  dates: { from: "2026-10-15", to: "2026-10-16" },
  dailyWindow: { startsAt: "09:00", endsAt: "18:00" },
  start: { place: selection(0), at: null },
  end: { place: selection(4), at: null },
  lodging: [selection(0)],
  transports: [],
  visits: [],
  interests: [{ id: "i1", text: "演示博物馆", perDay: true }],
  travel: { allowed: ["walking"], prefer: "balanced" },
  pace: "standard",
  cityAdcode: "330100",
};

describe("V2.11 generating an outing day by day", () => {
  it("plans the days in order and does not reuse a place an earlier day found", async () => {
    const seen: number[] = [];
    const days = await generateOuting(input, {
      days: [{ day: 1, visits: [], interests: ["i1"] }, { day: 2, visits: [], interests: ["i1"] }],
    }, { runner: createDayPlanningRunner({ provider, model: createDayScriptedModel(), now }), provider, now }, {
      signal: new AbortController().signal,
      onDay: (day) => {
        seen.push(day.day);
      },
    });
    expect(seen).toEqual([1, 2]);
    expect(days.map((day) => day.result.status)).toEqual(["draft", "draft"]);
    expect(days[0]!.discovered).toHaveLength(1);
    expect(days[1]!.discovered).toHaveLength(1);
    expect(days[1]!.discovered[0]).not.toBe(days[0]!.discovered[0]);
    // 重排第 2 天时，第 1 天用过的照样排除。
    const again = await generateOuting(input, {
      days: [{ day: 1, visits: [], interests: ["i1"] }, { day: 2, visits: [], interests: ["i1"] }],
    }, { runner: createDayPlanningRunner({ provider, model: createDayScriptedModel(), now }), provider, now }, {
      signal: new AbortController().signal,
      days: [2],
      exclude: days[0]!.discovered,
    });
    expect(again.map((day) => day.day)).toEqual([2]);
    expect(again[0]!.discovered).not.toContain(days[0]!.discovered[0]);
  });

  it("fails fast with a clear message when start conflicts with the first ride's boarding city, and guides empty open-end days", async () => {
    let routeCalls = 0;
    const watchedProvider = {
      searchPlaces: provider.searchPlaces.bind(provider),
      findRoutes: async (...args: Parameters<typeof provider.findRoutes>) => {
        routeCalls += 1;
        return provider.findRoutes(...args);
      },
    };
    const hzStation = {
      place: { ...places[0]!, ref: { provider: "amap", externalId: "HZ-EAST" }, name: "杭州东站", cityAdcode: "330100" },
      evidence: planningFixtureEvidence(now()),
    };
    const cdStation = {
      place: {
        ...places[1]!,
        ref: { provider: "amap", externalId: "CD-EAST" },
        name: "成都东站",
        cityAdcode: "510100",
        location: { longitude: 104.14, latitude: 30.63, coordinateSystem: "gcj02" as const },
      },
      evidence: planningFixtureEvidence(now()),
    };
    const conflicting: OutingPlanInput & { pace: "standard"; cityAdcode: string } = {
      ...input,
      dates: { from: "2026-10-15", to: "2026-10-15" },
      start: { place: cdStation, at: null },
      end: { place: cdStation, at: null },
      lodging: [],
      interests: [],
      transports: [{ day: 1, mode: "train", from: hzStation, to: cdStation, departAt: "10:00", arriveAt: "20:00", arriveDay: "same" }],
    };
    const conflictDays = await generateOuting(
      conflicting,
      { days: [{ day: 1, visits: [], interests: [] }] },
      { runner: createDayPlanningRunner({ provider, model: createDayScriptedModel(), now }), provider: watchedProvider, now },
      { signal: new AbortController().signal },
    );
    expect(routeCalls).toBe(0);
    expect(conflictDays[0]!.result).toMatchObject({
      status: "no_plan",
      reason: "requirements",
      explanation: expect.stringContaining("不在同一城市"),
    });

    const emptyOpen: OutingPlanInput & { pace: "standard"; cityAdcode: string } = {
      ...input,
      dates: { from: "2026-10-15", to: "2026-10-15" },
      endPolicy: "last",
      lodging: [],
      visits: [],
      interests: [],
    };
    const emptyDays = await generateOuting(
      emptyOpen,
      { days: [{ day: 1, visits: [], interests: [] }] },
      { runner: createDayPlanningRunner({ provider, model: createDayScriptedModel(), now }), provider, now },
      { signal: new AbortController().signal },
    );
    expect(emptyDays[0]!.result).toMatchObject({
      status: "no_plan",
      reason: "no_suitable_places",
      explanation: expect.stringContaining("还没有安排景点或想做的事"),
    });
  });
});
