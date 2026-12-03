import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DayFailure, DayPlanningRunner } from "@tripquest/application/day-planning";
import { outingFrames, type Allocation } from "@tripquest/application/outing-allocation";
import type { WeatherProvider } from "@tripquest/providers";
import { PlanningFixtureProvider, planningFixtureEvidence, planningFixturePlaces } from "@tripquest/providers/planning-fixture";
import { createDayPlanningRunner } from "../day-graph";
import { createDayScriptedModel } from "../day-scripted";
import { generateWithState, outingParallel, outingParallelConcurrency } from "../outing-graph";
import { forecastLookup, type OutingInput } from "../outing-generate";
import { selectReadyWave } from "../outing-wave";
import { AgentRun, MemoryRunSink, runIn } from "../runs";

const now = () => Date.parse("2026-10-08T10:00:00+08:00");
const places = planningFixturePlaces();
const selection = (index: number) => ({ place: places[index]!, evidence: planningFixtureEvidence(now()) });
const provider = new PlanningFixtureProvider(now);
const real = (locations = provider) => createDayPlanningRunner({ provider: locations, model: createDayScriptedModel(), now });
const city = "330100";
const otherCity = "330400";
const thirdCity = "310000";
const input: OutingInput = {
  dates: { from: "2026-10-15", to: "2026-10-19" },
  dailyWindow: { startsAt: "09:00", endsAt: "18:00" },
  start: { place: selection(0), at: null },
  end: { place: selection(4), at: null },
  lodging: Array.from({ length: 4 }, () => selection(0)),
  transports: [],
  visits: [{ key: "v1", place: selection(1), role: "required", stayMinutes: 60 }],
  interests: [{ id: "i1", text: "演示博物馆", perDay: true }],
  travel: { allowed: ["walking"], prefer: "balanced" },
  pace: "standard",
  cityAdcode: city,
};
const allocationFor = (days: readonly number[], interested: readonly number[] = []): Allocation => ({
  days: days.map((day) => ({
    day,
    visits: interested.includes(day) ? [] : ["v1"],
    interests: interested.includes(day) ? ["i1"] : [],
  })),
});
const schedule = (cities: readonly (readonly string[])[], interested: readonly number[], limit = 3) => {
  const frames = outingFrames(input).slice(0, cities.length).map((frame, index) => ({
    ...frame, cities: cities[index]!, parts: [],
  }));
  const allocation = allocationFor(frames.map((frame) => frame.day), interested);
  let pending = frames.map((frame) => frame.day);
  const waves: number[][] = [];
  while (pending.length) {
    const wave = selectReadyWave(pending, frames, allocation, input, "dag", limit);
    expect(wave.length).toBeGreaterThan(0);
    waves.push(wave);
    pending = pending.filter((day) => !wave.includes(day));
  }
  return waves;
};

describe("static outing wave selection", () => {
  it("keeps off serial and caps the configured concurrency", () => {
    expect(outingParallel({})).toBe("off");
    expect(outingParallel({ OUTING_PARALLEL: "dag" })).toBe("dag");
    expect(outingParallelConcurrency({})).toBe(3);
    expect(outingParallelConcurrency({ OUTING_PARALLEL_CONCURRENCY: "2.5" })).toBe(3);
    expect(outingParallelConcurrency({ OUTING_PARALLEL_CONCURRENCY: "0" })).toBe(3);
    expect(outingParallelConcurrency({ OUTING_PARALLEL_CONCURRENCY: "1" })).toBe(1);
    expect(outingParallelConcurrency({ OUTING_PARALLEL_CONCURRENCY: "12" })).toBe(4);
    expect(selectReadyWave([1, 2, 3], outingFrames(input), allocationFor([1, 2, 3]), input, "off", 3)).toEqual([1]);
  });

  it.each([
    { cities: [[city], [city], [city]], interested: [], expected: [[1, 2, 3]] },
    { cities: [[city], [city], [otherCity], [otherCity], [thirdCity]], interested: [], expected: [[1, 2, 3], [4, 5]] },
    { cities: [[city], [city], [city]], interested: [1, 2, 3], expected: [[1], [2], [3]] },
    { cities: [[city], [city, otherCity], [otherCity]], interested: [1, 2, 3], expected: [[1], [2], [3]] },
    { cities: [[city], [city], [otherCity], [otherCity]], interested: [1, 2, 3, 4], expected: [[1, 3], [2, 4]] },
    { cities: [[city], [city], [city]], interested: [3], expected: [[1, 2, 3]] },
    { cities: [[], [city]], interested: [1, 2], expected: [[1], [2]] },
  ])("selects ready days for $cities with interest days $interested", ({ cities, interested, expected }) => {
    expect(schedule(cities, interested)).toEqual(expected);
  });

  it("includes a first driving destination and an explicitly assigned interest city", () => {
    const [first, second, third] = outingFrames(input);
    const frames = [
      { ...first!, firstDriveCity: otherCity },
      { ...second!, cities: [thirdCity], parts: [] },
      { ...third!, cities: [otherCity], parts: [] },
    ];
    const distantInterest = { ...input, interests: [...input.interests, { id: "i2", text: "看展", city: "330402" }] };
    const allocation = { days: [1, 2, 3].map((day) => ({ day, visits: [], interests: [day === 2 ? "i2" : "i1"] })) };
    expect(selectReadyWave([1, 2, 3], frames, allocation, distantInterest, "dag", 3)).toEqual([1]);
  });
});

function gate() {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}

const dayOf = (date: string) => Number(date.slice(-2)) - 14;
const failed = (runId: string, code: DayFailure) => ({
  status: "failed" as const, runId, code, elapsedMs: 0, usage: null,
  counts: { model: 0, searches: 0, tries: 0, routes: 0, semanticRepairs: 0 },
});

describe("parallel outing generation", () => {
  beforeEach(() => {
    vi.stubEnv("OUTING_PARALLEL", "dag");
    vi.stubEnv("OUTING_PARALLEL_CONCURRENCY", "3");
    vi.stubEnv("OUTING_REVIEW", "off");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("runs at most three days at once, shares city weather and writes day events in sequence", async () => {
    const blocked = Array.from({ length: 3 }, gate);
    const inner = real();
    const started: number[] = [];
    const completed: number[] = [];
    const emitted: number[] = [];
    let inFlight = 0;
    let peak = 0;
    let writing = false;
    let messageCount = 0;
    const runner: DayPlanningRunner = {
      async run(problem, options) {
        const day = dayOf(problem.requirements.date);
        started.push(day);
        peak = Math.max(peak, ++inFlight);
        await blocked[day - 1]?.wait;
        const result = await inner.run(problem, options);
        completed.push(day);
        inFlight -= 1;
        return result;
      },
    };
    const controller = new AbortController();
    const getWeatherForecast = vi.fn<WeatherProvider["getWeatherForecast"]>().mockResolvedValue({
      status: "failure",
      failure: { code: "upstream_unavailable", retry: "after_backoff", safeMessage: "no forecast" },
      evidence: planningFixtureEvidence(now()),
    });
    const weather = forecastLookup({ getWeatherForecast }, controller.signal);
    const sink = new MemoryRunSink();
    const root = AgentRun.root({ trigger: "outing_generate", sink });
    const planning = runIn(root, () => generateWithState(input, allocationFor([1, 2, 3, 4, 5]), { runner, provider, now, weather }, {
      signal: controller.signal,
      onDay: async ({ day }) => {
        expect(writing).toBe(false);
        writing = true;
        const expectedCount = messageCount;
        await Promise.resolve();
        expect(messageCount).toBe(expectedCount);
        messageCount += 1;
        emitted.push(day);
        writing = false;
      },
    }), () => ({ status: "ok" }));

    await vi.waitFor(() => expect(started).toEqual([1, 2, 3]));
    for (const day of [2, 3]) {
      blocked[day - 1]!.open();
      await vi.waitFor(() => expect(completed).toContain(day));
    }
    expect(emitted).toEqual([]);
    blocked[0]!.open();
    const { state, generated } = await planning;
    expect(completed.slice(0, 3)).toEqual([2, 3, 1]);
    expect(peak).toBe(3);
    expect(emitted).toEqual([1, 2, 3, 4, 5]);
    expect(messageCount).toBe(5);
    expect(generated.every((day) => day.result.status === "draft")).toBe(true);
    expect(getWeatherForecast).toHaveBeenCalledTimes(1);
    expect(state).toMatchObject({ pending: [], wave: [], current: null, stop: null });
    expect(JSON.stringify(state).length).toBeLessThan(1024);
    const children = sink.runs.filter((run) => run.agent === "day-planner");
    expect(children).toHaveLength(5);
    expect(children.every((run) => run.rootId === root.id)).toBe(true);
  });

  it.each(["live_budget", "budget_exhausted", "root"] as const)("stops the wave and remaining days on %s", async (failure) => {
    const inner = real();
    const releaseFailure = gate();
    const started: number[] = [];
    const aborted: number[] = [];
    let firstDone = false;
    const root = AgentRun.root({ trigger: "outing_generate" });
    const runner: DayPlanningRunner = {
      async run(problem, options) {
        const day = dayOf(problem.requirements.date);
        started.push(day);
        if (day === 1) {
          const result = await inner.run(problem, options);
          firstDone = true;
          return result;
        }
        if (day === 2) {
          await releaseFailure.wait;
          if (failure === "root") {
            root.limit({ model: 0 });
            expect(() => root.spend("model")).toThrow();
            return failed(problem.runId, "model_error");
          }
          return failed(problem.runId, failure);
        }
        await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => {
          if (options.signal.aborted) aborted.push(day);
          resolve();
        }, { once: true }));
        return failed(problem.runId, "timeout");
      },
    };
    const days = [1, 2, 3, 4, 5];
    const emitted: number[] = [];
    const planning = runIn(root, () => generateWithState({ ...input, preferences: ["少走路"] }, allocationFor(days), { runner, provider, now }, {
      signal: new AbortController().signal,
      onDay: (day) => { emitted.push(day.day); },
    }), () => ({ status: "ok" }));
    await vi.waitFor(() => {
      expect(started).toEqual([1, 2, 3]);
      expect(firstDone).toBe(true);
    });
    releaseFailure.open();
    const { state, generated } = await planning;
    const expected = failure === "root" ? "budget_exhausted" : failure;
    expect(started).toEqual([1, 2, 3]);
    expect(aborted).toEqual([3]);
    expect(emitted).toEqual(days);
    expect(generated[0]!.result.status).toBe("draft");
    expect(generated.slice(2).map((day) => day.result)).toEqual(days.slice(2).map(() => ({ status: "failed", code: expected, segment: -1 })));
    expect(state.stop).toBe(expected);
    expect(state.days.slice(2)).toEqual(days.slice(2).map((day) => ({ day, status: "skipped", reason: expected })));
  });

  it("stops on user cancellation and retains the completed day", async () => {
    const inner = real();
    const started: number[] = [];
    const aborted: number[] = [];
    const emitted: number[] = [];
    let firstDone = false;
    const controller = new AbortController();
    const runner: DayPlanningRunner = {
      async run(problem, options) {
        const day = dayOf(problem.requirements.date);
        started.push(day);
        if (day === 1) {
          const result = await inner.run(problem, options);
          firstDone = true;
          return result;
        }
        await new Promise<void>((resolve) => options.signal.addEventListener("abort", () => {
          aborted.push(day);
          resolve();
        }, { once: true }));
        return failed(problem.runId, "timeout");
      },
    };
    const planning = generateWithState(input, allocationFor([1, 2, 3, 4, 5]), { runner, provider, now }, {
      signal: controller.signal,
      onDay: (day) => { emitted.push(day.day); },
    });
    await vi.waitFor(() => {
      expect(started).toEqual([1, 2, 3]);
      expect(firstDone).toBe(true);
    });
    controller.abort();
    const { state, generated } = await planning;
    expect(aborted).toEqual([2, 3]);
    expect(emitted).toEqual([1]);
    expect(generated.map((day) => [day.day, day.result.status])).toEqual([[1, "draft"]]);
    expect(state).toMatchObject({ stop: "cancelled", pending: [2, 3, 4, 5], wave: [] });
  });

  it("passes discoveries to the next same-city interest day", async () => {
    const days = [1, 2, 3];
    const inner = real();
    const exclusions: (readonly string[])[] = [];
    const runner: DayPlanningRunner = {
      run(problem, options) {
        exclusions.push(problem.requirements.exclude ?? []);
        return inner.run(problem, options);
      },
    };
    const { generated, state } = await generateWithState(input, allocationFor(days, days), { runner, provider, now }, {
      signal: new AbortController().signal, days,
    });
    const discovered = generated.flatMap((day) => day.discovered);
    expect(discovered).toEqual(["DEMO-MUSEUM-A", "DEMO-MUSEUM-B"]);
    expect(exclusions).toEqual([[], discovered.slice(0, 1), discovered]);
    expect(state.exclude).toEqual(discovered);
  });

  it("limits concurrent discovery to each segment city when a nearby response overlaps both cities", async () => {
    const nearby = new PlanningFixtureProvider(now);
    const museums = ["DEMO-MUSEUM-A", "DEMO-MUSEUM-B"].map((id, index) => ({
      ...places.find((place) => place.ref.externalId === id)!,
      cityAdcode: index === 0 ? city : otherCity,
    }));
    vi.spyOn(nearby, "searchPlaces").mockResolvedValue({
      status: "ok", data: { items: museums, truncated: false }, evidence: planningFixtureEvidence(now()),
    });
    const fixtureRoute = nearby.findRoutes.bind(nearby);
    // The walking fixture only recognizes one city, but these synthetic points are all in walking range.
    vi.spyOn(nearby, "findRoutes").mockImplementation((request, options) => fixtureRoute({ ...request, cityAdcode: city }, options));
    const other = (index: number) => ({
      ...selection(index), place: { ...places[index]!, cityAdcode: otherCity },
    });
    const twoCities: OutingInput = {
      ...input,
      dates: { from: "2026-10-15", to: "2026-10-16" },
      boundaries: { "2026-10-16": { start: other(0) } },
      lodging: [selection(0)],
      end: { place: other(4), at: null },
    };
    const inner = real(nearby);
    const scopes: (boolean | undefined)[] = [];
    const runner: DayPlanningRunner = {
      run(problem, options) {
        scopes.push(problem.requirements.anyCity);
        return inner.run(problem, options);
      },
    };
    const { generated } = await generateWithState(twoCities, allocationFor([1, 2], [1, 2]), { runner, provider: nearby, now }, {
      signal: new AbortController().signal,
    });
    expect(scopes).toEqual([undefined, undefined]);
    expect(generated.map((day) => day.discovered)).toEqual([["DEMO-MUSEUM-A"], ["DEMO-MUSEUM-B"]]);
  });
});
