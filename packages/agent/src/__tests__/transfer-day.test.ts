import { describe, expect, it, vi } from "vitest";
import { PlanningFixtureProvider, planningFixtureEvidence, planningFixturePlaces } from "@tripquest/providers/planning-fixture";
import { createDayPlanningRunner } from "../day-graph";
import { createDayScriptedModel } from "../day-scripted";
import { planTransferDay } from "../transfer-day";

// V2.11：用演示地点当车站，测切段、逐段规划和拼接（不是真的跨城市）。
const now = () => Date.parse("2026-10-08T10:00:00+08:00");
const places = planningFixturePlaces();
const selection = (index: number) => ({ place: places[index], evidence: planningFixtureEvidence(now()) });
const provider = new PlanningFixtureProvider(now);
const run = (overrides: Partial<Parameters<typeof planTransferDay>[0]> = {}, routes: Parameters<typeof planTransferDay>[1]["provider"] = provider) => planTransferDay({
  date: "2026-10-15",
  window: { startsAt: "09:00", endsAt: "18:00" },
  start: selection(0),
  end: selection(4),
  transfers: [{ mode: "other", from: selection(2), to: selection(3), departAt: "13:00", arriveAt: "13:30", arriveDay: "same" }],
  visits: [{ place: selection(1), role: "required", stayMinutes: 60 }],
  interests: [],
  travel: { allowed: ["walking", "taxi"], prefer: "balanced" },
  pace: "standard",
  cityAdcode: "330100",
  ...overrides,
}, { runner: createDayPlanningRunner({ provider, model: createDayScriptedModel(), now }), provider: routes, now }, { signal: new AbortController().signal });

describe("V2.11 planning a day around a fixed ride", () => {
  it("expresses a 53:05 connection as two days later and never requires an impossible preferred leg", async () => {
    const routes: Parameters<typeof planTransferDay>[1]["provider"] = {
      async findRoutes(request) {
        const result = await provider.findRoutes(request);
        if (result.status !== "ok") return result;
        return { ...result, routes: [{ ...result.routes[0], durationSeconds: (32 * 60 + 5) * 60 }] };
      },
    };
    const input = { start: selection(0), end: selection(0), visits: [],
      window: { startsAt: "09:00", endsAt: "23:00" },
      transfers: [{ mode: "train" as const, from: selection(0), to: selection(1), departAt: "10:30", arriveAt: "21:00", arriveDay: "same" as const }],
    };
    expect(await run({ ...input, endPolicy: "must" }, routes)).toMatchObject({ status: "no_plan", explanation: expect.stringContaining("2 天后 05:05") });
    const soft = await run({ ...input, endPolicy: "prefer" }, routes);
    expect(soft.status).toBe("draft");
    if (soft.status === "draft") expect(soft.parts.at(-1)?.kind).toBe("transfer");
  });

  it("ends at the arrival station when a return train outlasts the leisure window, but explains a mandatory deadline", async () => {
    const input = { start: selection(0), end: selection(0), visits: [],
      transfers: [{ mode: "train" as const, from: selection(0), to: selection(1), departAt: "10:30", arriveAt: "21:00", arriveDay: "same" as const }],
      window: { startsAt: "09:00", endsAt: "20:00" },
    };
    const day = await run({ ...input, endPolicy: "prefer" });
    expect(day.status).toBe("draft");
    if (day.status === "draft") {
      expect(day.parts.at(-1)?.kind).toBe("transfer");
      expect(day.notes.join("")).toContain("21:00");
    }
    expect(await run({ ...input, endPolicy: "must" })).toMatchObject({ status: "no_plan", explanation: expect.stringContaining("20:00") });
  });

  it("connects an early train to the chosen morning start and rejects an unreachable start", async () => {
    const trip = {
      start: selection(0), end: selection(4), visits: [], endPolicy: "last" as const,
      window: { startsAt: "00:00", endsAt: "23:30" }, postRideStart: selection(2),
      transfers: [{ mode: "train" as const, from: selection(0), to: selection(1), departAt: "00:15", arriveAt: "07:10", arriveDay: "same" as const }],
    };
    const day = await run({ ...trip, playFrom: 9 * 60 });
    expect(day.status).toBe("draft");
    if (day.status === "draft") expect(day.parts).toContainEqual(expect.objectContaining({
      kind: "connect", from: selection(1).place.name, to: selection(2).place.name, departsAt: 430,
    }));
    expect((await run({ ...trip, playFrom: 430 })).status).toBe("no_plan");
  });

  it("plans the part before the ride with the day planner, keeps the ride's times, then goes on to the end", async () => {
    const result = await run();
    if (result.status !== "draft") throw new Error(JSON.stringify(result));
    expect(result.parts.map((part) => part.kind)).toEqual(["plan", "transfer", "connect"]);
    expect(result.parts[1]).toMatchObject({ departAt: 780, arriveAt: 810, estimated: false });
    expect(result.issues).toEqual([]);
  });

  it("waits for the user to confirm an overnight ride, and says so when a must-see fits nowhere", async () => {
    expect(await run({ transfers: [{ mode: "train", from: selection(2), to: selection(3), departAt: "21:00", arriveAt: "06:00", arriveDay: "next" }] }))
      .toEqual({ status: "needs_confirmation", transfers: [0] });
    const crowded = await run({ transfers: [{ mode: "other", from: selection(2), to: selection(3), departAt: "09:20", arriveAt: "17:40", arriveDay: "same" }] });
    expect(crowded).toMatchObject({ status: "no_plan", segment: -1, reason: "unplaced" });
  });

  it("puts the verified approach immediately before the station buffer, without moving the train", async () => {
    const findRoutes = vi.fn<Parameters<typeof planTransferDay>[1]["provider"]["findRoutes"]>(async (request) => ({
      status: "ok",
      routes: [{ mode: request.mode, durationSeconds: 35 * 60, distanceMeters: 15000 }],
      evidence: planningFixtureEvidence(now()),
    }));
    const input = {
      endPolicy: "last" as const,
      visits: [],
      transfers: [{ mode: "train" as const, from: selection(2), to: selection(3), departAt: "18:00", arriveAt: "20:00", arriveDay: "same" as const }],
    };
    const day = await run(input, { findRoutes });
    expect(day).toMatchObject({ status: "draft", issues: [], parts: [
      { kind: "connect", from: selection(0).place.name, to: selection(2).place.name, departsAt: 1015, arrivesAt: 1050 },
      { kind: "transfer", mode: "train", departAt: 1080, arriveAt: 1200 },
    ] });
    expect(findRoutes.mock.calls[0]?.[0]).toMatchObject({
      origin: { place: selection(0).place.ref },
      destination: { place: selection(2).place.ref },
    });
    expect(await run({ ...input, explicitStart: true, window: { startsAt: "17:05", endsAt: "23:00" } }, { findRoutes }))
      .toMatchObject({ status: "no_plan", reason: "late", explanation: expect.stringContaining("17:30") });
  });

  it("queries driving for a transfer-free road day and leaves an infeasible arrival unplanned", async () => {
    const end = { ...selection(4), place: { ...selection(4).place, cityAdcode: "990100" } };
    const findRoutes = vi.fn<Parameters<typeof planTransferDay>[1]["provider"]["findRoutes"]>(async (request) => ({
      status: "ok",
      routes: [{ mode: request.mode, durationSeconds: 2 * 3600, distanceMeters: 125000 }],
      evidence: planningFixtureEvidence(now()),
    }));
    const input = { firstDriveCity: "990100", end, endPolicy: "last" as const, visits: [], transfers: [],
      travel: { allowed: ["driving" as const, "walking" as const], prefer: "balanced" as const } };
    const day = await run(input, { findRoutes });
    expect(day).toMatchObject({
      status: "draft", parts: [{ kind: "connect", mode: "driving", departsAt: 540, arrivesAt: 670 }],
    });
    expect(findRoutes.mock.calls[0]?.[0]).toMatchObject({ mode: "driving", origin: { place: selection(0).place.ref }, destination: { place: end.place.ref } });
    expect(await run({ ...input, window: { startsAt: "09:00", endsAt: "10:00" } }, { findRoutes }))
      .toMatchObject({ status: "no_plan", reason: "late", explanation: expect.stringContaining("11:10") });
  });

  it("asks for a ticket arrival date when the estimate would spill past midnight", async () => {
    const result = await run({
      visits: [], endPolicy: "last",
      transfers: [{ mode: "train", from: selection(2), to: selection(3), departAt: "23:40", arriveAt: null, arriveDay: "same" }],
    });
    expect(result).toMatchObject({ status: "no_plan", reason: "requirements", explanation: expect.stringContaining("可能次日到站") });
  });

  it("starting at the station when the train leaves is not late, and an early train moves the departure earlier", async () => {
    // 起点就是车站、出发时刻就是发车时刻：人已经在站里。
    const atStation = await run({ start: selection(2), window: { startsAt: "13:00", endsAt: "18:00" }, visits: [] });
    expect(atStation).toMatchObject({ status: "draft", issues: [] });
    // 只是去赶车：按 9:00 出门赶不上 9:10 的车（要提前进站），往前倒推出门时间并写明。
    const early = await run({ window: { startsAt: "09:00", endsAt: "18:00" }, visits: [], transfers: [{ mode: "other", from: selection(2), to: selection(3), departAt: "09:10", arriveAt: "09:40", arriveDay: "same" }] });
    if (early.status !== "draft") throw new Error(JSON.stringify(early));
    expect(early.parts[0]).toMatchObject({ kind: "connect" });
    expect(early.parts[0].kind === "connect" && early.parts[0].departsAt).toBeLessThan(9 * 60);
    expect(early.notes.some((note) => note.includes("才赶得上车"))).toBe(true);
    expect(early.issues).toEqual([]);
  });
});
