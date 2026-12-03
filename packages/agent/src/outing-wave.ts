import type { Allocation, DayFrame } from "@tripquest/application/outing-allocation";
import { cityAdcodeOf, isAdcode } from "@tripquest/providers";
import type { OutingInput } from "./outing-generate";

export type OutingParallelMode = "off" | "dag";

/** 取按天号升序的就绪天。同城且都要查兴趣的天依赖前一天交付的排除列表。 */
export function selectReadyWave(
  pending: readonly number[],
  frames: readonly DayFrame[],
  allocation: Allocation,
  input: Pick<OutingInput, "cityAdcode" | "interests">,
  mode: OutingParallelMode,
  concurrency: number,
): number[] {
  if (mode === "off" || pending.length <= 1) return pending.slice(0, 1);

  const wave: number[] = [];
  const earlierCities = new Set<string>();
  for (const day of pending) {
    const interests = allocation.days.find((entry) => entry.day === day)?.interests ?? [];
    if (!interests.length) {
      wave.push(day);
    } else {
      const frame = frames.find((item) => item.day === day);
      const cities = [
        ...(frame?.cities ?? []),
        frame?.firstDriveCity,
        ...(frame?.parts.map((part) => part.city ?? frame.start.place.cityAdcode ?? input.cityAdcode) ?? []),
        ...interests.map((id) => input.interests.find((item) => item.id === id)?.city),
      ].filter(isAdcode).map(cityAdcodeOf);
      if (!cities.length) cities.push(cityAdcodeOf(input.cityAdcode));
      if (!cities.some((city) => earlierCities.has(city))) wave.push(day);
      // 本波没就绪的兴趣天也会挡住它之后依赖它的天。
      for (const city of cities) earlierCities.add(city);
    }
    if (wave.length >= concurrency) break;
  }
  return wave;
}
