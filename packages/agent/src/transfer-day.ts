import { arrivalTimeLabel } from "@tripquest/domain";
import { randomUUID } from "node:crypto";
import { fingerprintRequirements, type DayDraftConfirmationSnapshot } from "@tripquest/application/day-confirmation";
import {
  createDayPlanningProblem,
  type DayDraft,
  type DayPlanningRunner,
  type DayProgress,
  type DayWeather,
} from "@tripquest/application/day-planning";
import { chooseLeg } from "@tripquest/application/leg-choice";
import { planningRequirementsSchema, type PlanningPlace, type TravelPreference } from "@tripquest/application/planning";
import {
  checkTransferDay,
  clock,
  estimatedRideMinutes,
  idleNotes,
  splitDay,
  type DaySegment,
  type SplitDay,
  type TransferDayInput,
  type TransferDayPart,
} from "@tripquest/application/transfer-day";
import type { MobilityProvider } from "@tripquest/providers";

/**
 * V2.11 一天里的固定交通（stages/V2.11.md §3.4）：按交通切段（application/transfer-day），每段交给现有的
 * 一日规划器排；没有地点的段只核对去车站的路线。拼成一天后再整体校验。任何一段排不开，整天照实说排不开，
 * 不挪交通时间、不删必去。
 */
/** 赶早车时最早几点出门。 */
const EARLIEST_LEAVE_MINUTES = 5 * 60 + 30;

export type TransferDayResult =
  | {
      readonly status: "draft";
      readonly parts: readonly TransferDayPart[];
      readonly notes: readonly string[];
      /** 拼接后的整天校验问题（应为空）。 */
      readonly issues: readonly string[];
      readonly split: SplitDay;
    }
  | {
      readonly status: "no_plan";
      /** 哪一段排不开（-1 是整天：有放不进任何一段的必去）。 */
      readonly segment: number;
      readonly reason: "unplaced" | "requirements" | "route_unknown" | "late" | "constraints_not_met" | "no_suitable_places" | "insufficient_information";
      readonly explanation: string;
      readonly notes: readonly string[];
    }
  | { readonly status: "needs_confirmation"; readonly transfers: readonly number[] }
  | { readonly status: "failed"; readonly segment: number; readonly code: string };

export async function planTransferDay(
  input: TransferDayInput & {
    readonly travel: TravelPreference;
    readonly pace: "relaxed" | "standard";
    readonly cityAdcode: string;
    readonly notes?: string;
    readonly weather?: DayWeather;
    /** V2.11：各城市的预报：每段按它所在城市的看，户外提示按每一站的城市看。 */
    readonly weatherByCity?: Readonly<Record<string, DayWeather>>;
    /** 出游逐天生成：前几天找到的地点（高德编号），这一天不再找。 */
    readonly exclude?: readonly string[];
  },
  dependencies: { readonly runner: DayPlanningRunner; readonly provider: Pick<MobilityProvider, "findRoutes">; readonly now: () => number },
  options: {
    readonly signal: AbortSignal;
    /** 同波并发查兴趣时，按分段城市限制发现的地点，点名和固定地点仍照常安排。 */
    readonly cityScopedInterests?: boolean;
    readonly onProgress?: (segment: number, progress: DayProgress) => void;
    /** 每段排好时的确认快照（保存时用）。 */
    readonly onDraftReady?: (segment: number, snapshot: DayDraftConfirmationSnapshot) => void;
  },
): Promise<TransferDayResult> {
  if (options.signal.aborted) return { status: "failed", segment: -1, code: "cancelled" };
  // 过夜交通要用户在卡片上确认过（由代码挡，不靠模型）。
  const unconfirmed = input.transfers.flatMap((item, index) => (item.arriveDay === "next" && !item.overnightConfirmed ? [index] : []));
  if (unconfirmed.length) return { status: "needs_confirmation", transfers: unconfirmed };
  const split = splitDay(input);
  // 空白票面允许估计，但不能把隔日到站的估时压缩成当日 23:59。
  const crossesMidnight = split.transfers.find(({ transfer, departAt }) =>
    transfer.arriveDay === "same" && !transfer.arriveAt && departAt + (estimatedRideMinutes(transfer) ?? 120) >= 1440);
  if (crossesMidnight) return {
    status: "no_plan", segment: -1, reason: "requirements", notes: [],
    explanation: `从${crossesMidnight.transfer.from.place.name} ${clock(crossesMidnight.departAt)} 出发，粗估可能次日到站。请填写票面到达时间和日期。`,
  };
  const notes = [...split.notes];
  const required = split.unplaced.visits.filter((visit) => visit.role !== "optional");
  if (required.length) {
    return {
      status: "no_plan", segment: -1, reason: "unplaced", notes,
      explanation: `${required.map((visit) => visit.place.place.name).join("、")}放不进这一天：交通前后的时间都不够。`,
    };
  }
  for (const visit of split.unplaced.visits) notes.push(`${visit.place.place.name}这天放不下，没有排。`);
  for (const interest of split.unplaced.interests) notes.push(`“${interest.text}”这天放不下，没有排。`);

  const parts: TransferDayPart[] = [];
  if (input.arrival) {
    notes.unshift(`${clock(input.arrival.at)} 到达${input.arrival.station.place.name}（前一日车次）。`);
    if (input.arrival.station.place.ref.externalId !== input.start.place.ref.externalId) {
      const connection = await connect({ ...split.segments[0], index: 0, start: input.arrival.station, end: input.start,
        startsAt: input.arrival.at, endsAt: split.segments[0].startsAt }, { ...input, explicitStart: true }, dependencies, options.signal, notes);
      if ("status" in connection) return connection.status === "failed" ? connection : { ...connection, notes };
      parts.push(connection);
    }
  }
  for (const segment of split.segments) {
    if (options.signal.aborted) return { status: "failed", segment: segment.index, code: "cancelled" };
    const timed = split.transfers[segment.index - 1];
    if (timed) {
      parts.push({
        kind: "transfer",
        mode: timed.transfer.mode,
        from: timed.transfer.from.place.name,
        to: timed.transfer.to.place.name,
        departAt: timed.departAt,
        arriveAt: timed.arriveAt,
        nextDay: timed.nextDay,
        estimated: timed.estimated,
        bufferMinutes: timed.bufferMinutes,
      });
      if (segment.index === 1 && input.postRideStart && timed.transfer.to.place.ref.externalId !== segment.start.place.ref.externalId) {
        const connection = await connect({
          ...segment, start: timed.transfer.to, end: segment.start, startsAt: timed.arriveAt, endsAt: segment.startsAt,
        }, { ...input, explicitStart: true }, dependencies, options.signal, notes);
        if ("status" in connection) return connection.status === "failed" ? connection : { ...connection, notes };
        parts.push(connection);
      }
    }
    // 中间不排东西的一段：起止是同一个地点（起点就是车站，或终点就是到达站）时人已经在那里；只是去赶车时
    // 出门时间跟着车走（connect 里倒推）。都不按每天的出门时间算迟到。
    const samePlace = segment.start.place.ref.externalId === segment.end.place.ref.externalId;
    const nextRide = split.transfers[segment.index];
    const toRide = !!nextRide;
    const nothingToPlace = !segment.visits.length && !segment.interests.length;
    const endPolicy = segment.index === input.transfers.length ? input.endPolicy : undefined;
    const needsDrive = !!input.firstDriveCity && segment.start.place.cityAdcode !== input.firstDriveCity;
    const hasRoadArrival = needsDrive && segment.end.place.cityAdcode === input.firstDriveCity;
    if (nothingToPlace && endPolicy === "last" && !hasRoadArrival) {
      if (needsDrive) return {
        status: "no_plan", segment: segment.index, reason: "requirements", notes,
        explanation: "请补上目的城市的第一站或当晚住处，才能规划从出发地点开过去的路线。",
      };
      if (parts.length === 0 && !input.transfers.length) return { status: "no_plan", segment: segment.index, reason: "no_suitable_places", explanation: "当天没有可安排的游玩地点。", notes };
      continue;
    }
    if (nothingToPlace && timed && endPolicy === "prefer" && segment.startsAt >= segment.endsAt) {
      notes.push(`车次在 ${clock(timed.arriveAt)} 抵达${timed.transfer.to.place.name}，当天游玩已截止，之后自行安排。`);
      continue;
    }
    if (timed && endPolicy === "must" && segment.startsAt > segment.endsAt) {
      return { status: "no_plan", segment: segment.index, reason: "late", notes,
        explanation: `车次 ${clock(timed.arriveAt)} 才到${timed.transfer.to.place.name}，无法在当天 ${clock(segment.endsAt)} 前到达指定终点。` };
    }
    if (nextRide && samePlace && segment.startsAt > nextRide.departAt) return {
      status: "no_plan", segment: segment.index, reason: "late", notes,
      explanation: `这趟车 ${clock(nextRide.departAt)} 已发车，请调整当天的出发时刻或车次。`,
    };
    if (input.explicitStart && toRide && !samePlace && segment.startsAt > segment.endsAt) return {
      status: "no_plan", segment: segment.index, reason: "late", notes,
      explanation: `需在 ${clock(segment.endsAt)} 前到${segment.end.place.name}，请提前出门或换车次。`,
    };
    if (segment.endsAt < segment.startsAt && !((samePlace || toRide) && nothingToPlace)) {
      return { status: "no_plan", segment: segment.index, reason: "late", notes, explanation: "赶不上这段交通：出发前的时间不够进站。" };
    }
    let planned = segment.visits.length || segment.interests.length
      ? await planSegment(segment, input, dependencies, options)
      : await connect(segment, input, dependencies, options.signal, notes);
    // 只有兴趣的一段排不开（兴趣是愿望，不是必去）：这段直接去下一站，照实说没排上。
    if ("status" in planned && planned.status === "no_plan" && !segment.visits.length &&
      (planned.reason === "constraints_not_met" || planned.reason === "no_suitable_places")) {
      notes.push(`${segment.interests.map((interest) => `“${interest.text}”`).join("、")}这段时间排不开，没有排。`);
      if (endPolicy === "last" && !hasRoadArrival) {
        if (!parts.length && !input.transfers.length) return { ...planned, notes };
        continue;
      }
      planned = await connect(segment, input, dependencies, options.signal, notes);
    }
    if (timed && endPolicy === "prefer" && !segment.visits.length && "status" in planned && planned.status === "no_plan" &&
        (planned.reason === "late" || planned.reason === "route_unknown")) {
      notes.push(`${planned.explanation} 在${timed.transfer.to.place.name}结束，之后自行安排。`);
      continue;
    }
    if ("status" in planned) return planned.status === "failed" ? planned : { ...planned, notes };
    parts.push(planned);
  }
  // 当天以过夜交通结束：最后一段之后是上车，不再排地点。
  const last = split.transfers.at(-1);
  if (last?.nextDay) {
    parts.push({
      kind: "transfer", mode: last.transfer.mode, from: last.transfer.from.place.name, to: last.transfer.to.place.name,
      departAt: last.departAt, arriveAt: last.arriveAt, nextDay: true, estimated: last.estimated, bufferMinutes: last.bufferMinutes,
    });
  }
  notes.push(...idleNotes(parts, split));
  const issues = checkTransferDay(parts, split);
  if (input.endPolicy && issues.length) return { status: "no_plan", segment: -1, reason: "late", notes, explanation: "所选出发时间与车次衔接冲突，请调整当天时段或车次。" };
  return { status: "draft", parts, notes, issues, split };
}

type SegmentOutcome =
  | TransferDayPart
  | Extract<TransferDayResult, { status: "no_plan" }>
  | Extract<TransferDayResult, { status: "failed" }>;

/** 有地点或兴趣的一段：用现有的一日规划器排（起点、终点、这段的时间窗、分到这段的地点和兴趣）。 */
async function planSegment(
  segment: DaySegment,
  input: Parameters<typeof planTransferDay>[0],
  dependencies: Parameters<typeof planTransferDay>[1],
  options: Parameters<typeof planTransferDay>[2],
): Promise<SegmentOutcome> {
  const parsed = planningRequirementsSchema.safeParse({
    schemaVersion: "planning-requirements.v1",
    cityAdcode: segment.city ?? input.cityAdcode,
    ...(options.cityScopedInterests ? {} : { anyCity: true }),
    timeZone: "Asia/Shanghai",
    travelMode: "walking",
    date: input.date,
    window: { startsAt: clock(segment.startsAt), endsAt: clock(segment.endsAt) },
    startPlace: segment.start,
    endPlace: segment.end,
    ...(segment.index === input.transfers.length && input.endPolicy ? {endPolicy: input.endPolicy} : {}),
    interests: [],
    // 兴趣的城市只用来分段，交给一日规划器时不带。
    ...(segment.interests.length ? {
      freeInterests: segment.interests.map((interest) => ({
        id: interest.id, text: interest.text, ...(interest.when ? { when: interest.when } : {}), ...(interest.count ? { count: interest.count } : {}),
      })),
    } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.exclude?.length ? { exclude: [...input.exclude] } : {}),
    travel: input.travel,
    pace: input.pace,
    visits: segment.visits,
  });
  if (!parsed.success) {
    return {
      status: "no_plan", segment: segment.index, reason: "requirements", notes: [],
      explanation: `${clock(segment.startsAt)}–${clock(segment.endsAt)} 这段放不下：${parsed.error.issues[0]?.message ?? "时间不够"}。`,
    };
  }
  // 这段按它所在城市的预报；户外提示按每一站的城市看。
  const weather = (segment.city ? input.weatherByCity?.[segment.city] : undefined) ?? input.weather;
  const problem = createDayPlanningProblem({
    requirements: parsed.data,
    runId: randomUUID(),
    requirementsFingerprint: fingerprintRequirements(parsed.data),
    nowMs: dependencies.now(),
    leaveLate: true,
    ...(weather ? { weather } : {}),
    ...(input.weatherByCity ? { weatherByCity: input.weatherByCity } : {}),
  });
  const result = await dependencies.runner.run(problem, {
    signal: options.signal,
    onProgress: (progress) => options.onProgress?.(segment.index, progress),
    ...(options.onDraftReady ? { onDraftReady: (snapshot: DayDraftConfirmationSnapshot) => options.onDraftReady!(segment.index, snapshot) } : {}),
  });
  if (result.status === "completed" && result.outcome === "draft") {
    return { kind: "plan", segment: segment.index, draft: result.draft as DayDraft, result };
  }
  if (result.status === "completed") {
    return { status: "no_plan", segment: segment.index, reason: result.reason, notes: [], explanation: result.explanation };
  }
  return { status: "failed", segment: segment.index, code: result.status === "failed" ? result.code : result.status };
}

/** 没有地点的一段（太短，或什么都没分到）：只核对从这段起点到下一站（车站或终点）的路线来得及。 */
async function connect(
  segment: DaySegment,
  input: Parameters<typeof planTransferDay>[0],
  dependencies: Parameters<typeof planTransferDay>[1],
  signal: AbortSignal,
  notes: string[],
): Promise<SegmentOutcome> {
  if (signal.aborted) return { status: "failed", segment: segment.index, code: "cancelled" };
  const same = (a: PlanningPlace, b: PlanningPlace) => a.place.ref.externalId === b.place.ref.externalId;
  if (same(segment.start, segment.end)) {
    return { kind: "connect", segment: segment.index, from: segment.start.place.name, to: segment.end.place.name, departsAt: segment.startsAt, arrivesAt: segment.startsAt, mode: "same_place" };
  }
  const leg = await chooseLeg({
    from: { placeId: "from", place: segment.start.place },
    to: { placeId: "to", place: segment.end.place },
    travel: input.travel,
    provider: dependencies.provider,
    departureAt: `${input.date}T${clock(segment.startsAt)}:00+08:00`,
    ...(input.firstDriveCity && input.firstDriveCity === segment.end.place.cityAdcode && segment.end.place.cityAdcode !== segment.start.place.cityAdcode
      ? { mode: "driving" as const } : {}),
    call: { signal },
  });
  if (signal.aborted) return { status: "failed", segment: segment.index, code: "cancelled" };
  if (leg.route.status !== "known") {
    return { status: "no_plan", segment: segment.index, reason: "route_unknown", notes: [], explanation: `查不到从${segment.start.place.name}到${segment.end.place.name}的路线。` };
  }
  const minutes = Math.ceil(leg.route.durationSeconds / 60);
  const arrivesAt = segment.startsAt + minutes;
  const rideNext = input.transfers[segment.index];
  if (rideNext && same(rideNext.from, segment.end) && !(segment.index === 0 && input.explicitStart)) {
    // 已到站或上一段交通的时刻是下限。只有以每日默认时段出发时才可为早班车提前。
    const earliest = segment.index === 0 && !input.arrival
      ? Math.min(segment.startsAt, EARLIEST_LEAVE_MINUTES) : segment.startsAt;
    const departsAt = segment.endsAt - minutes;
    if (departsAt >= earliest) {
      if (departsAt < segment.startsAt) notes.push(`要 ${clock(departsAt)} 从${segment.start.place.name}出发，才赶得上车。`);
      return {
        kind: "connect", segment: segment.index, from: segment.start.place.name, to: segment.end.place.name,
        departsAt, arrivesAt: segment.endsAt, mode: leg.route.mode ?? "walking",
      };
    }
  }
  if (arrivesAt > segment.endsAt) {
    const verb = leg.route.mode === "driving" ? "自驾从" : "从";
    return { status: "no_plan", segment: segment.index, reason: "late", notes: [],
      explanation: `${verb}${segment.start.place.name}到${segment.end.place.name}预计 ${arrivalTimeLabel(arrivesAt)} 到达，超过当天 ${clock(segment.endsAt)} 的截止时间。` };

  }
  return {
    kind: "connect", segment: segment.index, from: segment.start.place.name, to: segment.end.place.name,
    departsAt: segment.startsAt, arrivesAt, mode: leg.route.mode ?? "walking",
  };
}
