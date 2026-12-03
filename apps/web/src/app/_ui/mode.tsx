"use client";

import { Luggage, Sun } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { cn } from "./cn";
import { EASE_OUT, SPRING_BOUNCY } from "./motion";
import { SkyBackdrop } from "./sky-backdrop";

/** V2.11：日常（所在城市的一天）或出游（1–7 天、可以跨城市）。由用户在页面上选。 */
export type PlanMode = "daily" | "outing";

const MODE_STORAGE_KEY = "tripquest:plan-mode";

const MODE_THEME_COLOR: Record<PlanMode, string> = {
  daily: "#FEE2CE",
  outing: "#B7E3FB",
};

/**
 * 顶部的“日常 / 出游”毛玻璃分段切换：弹性弹簧滑块 + 图标物理旋转轻跳反馈。
 */
export function ModeSwitch({
  value,
  onChange,
  disabled = false,
  className,
}: {
  value: PlanMode;
  onChange?: (mode: PlanMode) => void;
  disabled?: boolean;
  className?: string;
}) {
  const pillId = useId();
  const reduced = useReducedMotion();
  const options = [
    { mode: "daily" as const, label: "日常", icon: Sun },
    { mode: "outing" as const, label: "出游", icon: Luggage },
  ];

  return (
    <div
      role="radiogroup"
      aria-label="日常或出游"
      className={cn(
        "glass-pill relative inline-flex shrink-0 items-center rounded-full p-1",
        className,
      )}
    >
      {options.map((option) => {
        const active = value === option.mode;
        return (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled || !onChange}
            onClick={() => !active && onChange?.(option.mode)}
            className={cn(
              "relative z-10 inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-sm font-medium",
              "transition-[color,transform] duration-150 ease-(--ease-out) active:scale-[0.95]",
              active ? "text-ink" : "text-ink-soft hover:text-ink",
              "disabled:cursor-default focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lake-600",
            )}
          >
            {active && (
              <motion.span
                layoutId={`mode-pill-${pillId}`}
                aria-hidden="true"
                transition={reduced ? { duration: 0.12 } : SPRING_BOUNCY}
                className="absolute inset-0 -z-10 rounded-full bg-white/92 shadow-card ring-1 ring-ink/[0.06]"
              />
            )}
            <motion.span
              aria-hidden="true"
              animate={
                reduced
                  ? undefined
                  : active
                    ? {
                        transform:
                          option.mode === "daily"
                            ? "rotate(24deg) scale(1.08)"
                            : "rotate(-7deg) scale(1.08)",
                      }
                    : { transform: "rotate(0deg) scale(0.94)" }
              }
              transition={SPRING_BOUNCY}
              className={cn(
                "inline-flex transition-colors duration-250",
                active ? "text-lake-600" : "text-ink-faint",
              )}
            >
              <option.icon className="size-3.5" />
            </motion.span>
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}

const ModeContext = createContext<{ mode: PlanMode; setMode: (mode: PlanMode) => void }>({
  mode: "daily",
  setMode: () => {},
});

/**
 * 挂在 RootLayout 的全局模式提供者：
 * - 跨路由切换（规划 / 行程 / 偏好 / 我的）时常驻不卸载，保证主题颜色与天空背景零跳变。
 * - 同步写入 sessionStorage，刷新当前标签页仍记住日常 / 出游选择。
 */
export function PlanModeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<PlanMode>("daily");

  useEffect(() => {
    try {
      const saved = window.sessionStorage.getItem(MODE_STORAGE_KEY);
      if (saved === "daily" || saved === "outing") {
        setModeState(saved);
      }
    } catch {
      // 隐私模式或禁用存储时静默退回内存态
    }
  }, []);

  const setMode = useCallback((next: PlanMode) => {
    setModeState(next);
    try {
      window.sessionStorage.setItem(MODE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) meta.content = MODE_THEME_COLOR[mode];
  }, [mode]);

  return (
    <ModeContext.Provider value={{ mode, setMode }}>
      {children}
    </ModeContext.Provider>
  );
}

/**
 * 首页天空渐变画布容器：直接消费全局 PlanModeProvider 的当前模式，
 * 与行程、偏好、我的页面共享同一套日常 / 出游主题，切回首页保持原选择。
 */
export function ModeScope({ children, className }: { children: ReactNode; className?: string }) {
  const { mode } = usePlanMode();

  return (
    <div data-mode={mode} className={cn("relative min-h-dvh overflow-x-clip", className)}>
      <SkyBackdrop mode={mode} />
      <div className="relative z-10">{children}</div>
    </div>
  );
}

export const usePlanMode = () => useContext(ModeContext);

/**
 * 随模式切换的标题与文案：带轻盈景深缩放与柔焦过渡，衔接日常与出游的语境转换。
 */
export function ByMode({
  daily,
  outing,
  className,
}: {
  daily: ReactNode;
  outing: ReactNode;
  className?: string;
}) {
  const { mode } = usePlanMode();
  const reduced = useReducedMotion();

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={mode}
        className={cn("inline-block", className)}
        initial={
          reduced
            ? { opacity: 0 }
            : { opacity: 0, filter: "blur(4px)", transform: "translateY(8px) scale(0.985)" }
        }
        animate={
          reduced
            ? { opacity: 1 }
            : { opacity: 1, filter: "blur(0px)", transform: "translateY(0px) scale(1)" }
        }
        exit={
          reduced
            ? { opacity: 0 }
            : { opacity: 0, filter: "blur(4px)", transform: "translateY(-8px) scale(0.985)" }
        }
        transition={{ duration: 0.24, ease: EASE_OUT }}
      >
        {mode === "outing" ? outing : daily}
      </motion.span>
    </AnimatePresence>
  );
}
