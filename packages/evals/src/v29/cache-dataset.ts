import { createHash } from "node:crypto";
import { DATES_CASES } from "../v44/dates-dataset";
import type { ConversationCase } from "./conversation-run";
import { LONG_CASES } from "./long-dataset";
import { PREF_CASES } from "./pref-dataset";

/** 保留原题末轮及评分。新增的澄清逐轮走产品 runner，预置历史不计入轮数。 */
function extend(
  id: string,
  bank: readonly ConversationCase[],
  sourceId: string,
  extraTurns: readonly string[],
): ConversationCase {
  const source = bank.find((item) => item.id === sourceId)!;
  const expected = boundaries[id];
  return {
    ...source,
    checks: expected ? [...source.checks, {
      name: "explicit_dates_each_turn",
      test: (result) => result.turnDates?.length === expected.length &&
        result.turnDates.every((date, index) => date === null || date === expected[index]),
    }] : source.checks,
    id,
    minutesBetweenTurns: 1,
    note: `${sourceId} · ${source.note}`,
    turns: [...source.turns.slice(0, -1), ...extraTurns, source.turns.at(-1)!],
  };
}

// 只对卡片已经写入的日期判越界。漏填日期由原题的末轮检查计入质量。
const boundaries: Record<string, readonly string[]> = {
  C01: Array(3).fill("2026-10-20..2026-10-23"),
  C02: [...Array(3).fill("2026-10-24..2026-10-25"), "2026-10-25..2026-10-26"],
  C03: Array(3).fill("2026-10-24..2026-10-25"),
  C04: ["2026-10-24..2026-10-25", "2026-10-24..2026-10-25", "2026-10-24..2026-10-26"],
  C05: Array(4).fill("2026-10-16"),
};

export const CACHE_CASES = [
  extend("C01", DATES_CASES, "D02", ["每天上午希望慢一点"]),
  extend("C02", DATES_CASES, "D03", ["想在海边看看日落", "先把看日落记下来"]),
  extend("C03", DATES_CASES, "D04", ["每天少走点路"]),
  extend("C04", DATES_CASES, "D05", ["我还想在海边散步"]),
  extend("C05", DATES_CASES, "D08", ["下午想找个室内展馆", "走路和公交都可以"]),
  extend("C06", PREF_CASES, "P06", ["明天从东门广场出发再回来", "晚上六点得回到东门广场"]),
  extend("C07", PREF_CASES, "P08", ["明天早上九点开始玩", "下午想留点时间休息"]),
  extend("C08", LONG_CASES, "L01", ["下午想在老街走走", "请把散步安排得轻松一点"]),
  extend("C09", LONG_CASES, "L02", ["明天下午打算在湖边散步", "步行就可以"]),
  extend("C10", LONG_CASES, "L05", ["这次想从东门广场出发", "下午两点以后再去看书", "中间留点休息时间"]),
];

export function cacheDatasetDigest(): string {
  const rows = CACHE_CASES.map((item) => ({ ...item, checks: item.checks.map((check) => check.name) }));
  return createHash("sha256").update(JSON.stringify({ rows, boundaries })).digest("hex");
}
