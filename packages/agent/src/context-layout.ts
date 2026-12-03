import type { ChatDecisionContext } from "./chat-contracts";
import type { DayDecisionContext } from "./day-contracts";

export type ContextCacheLayout = "legacy" | "prefix";

export function contextCacheLayout(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): ContextCacheLayout {
  return environment.CONTEXT_CACHE_LAYOUT === "prefix" ? "prefix" : "legacy";
}

export function chatPrefixContext(context: ChatDecisionContext) {
  return {
    protocolVersion: context.protocolVersion,
    preferences: context.preferences,
    earlier: context.earlier,
    trip: context.trip,
    conversation: context.conversation,
    intent: context.intent,
    next: context.next,
    said: context.said,
    observations: context.observations,
    city: context.city,
    draft: context.draft,
    missing: context.missing,
    now: context.now,
    feedback: context.feedback,
    remaining: context.remaining,
  } satisfies Record<keyof ChatDecisionContext, unknown>;
}

export function dayPrefixContext(context: DayDecisionContext) {
  return {
    protocolVersion: context.protocolVersion,
    requirements: context.requirements,
    places: context.places,
    activities: context.activities,
    searches: context.searches,
    // 每次试排都会追加顺序，只有查询了新边才会追加路线。
    routes: context.routes,
    triedOrders: context.triedOrders,
    latestAttempt: context.latestAttempt,
    feedback: context.feedback,
    remaining: context.remaining,
  } satisfies Record<keyof DayDecisionContext, unknown>;
}
