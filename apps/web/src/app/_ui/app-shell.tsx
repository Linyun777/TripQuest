"use client";

import { Activity, Bookmark, Compass, Map as MapIcon, UserRound } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { BrandMark } from "./brand";
import { cn } from "./cn";
import { usePlanMode } from "./mode";
import { SkyBackdrop } from "./sky-backdrop";

export type AppTab = "plan" | "trips" | "preferences" | "account";

const NAV_ITEMS: readonly {
  readonly id: AppTab;
  readonly href: string;
  readonly label: string;
  readonly icon: typeof Compass;
}[] = [
  { id: "plan", href: "/", label: "规划", icon: Compass },
  { id: "trips", href: "/trips", label: "行程", icon: MapIcon },
  { id: "preferences", href: "/preferences", label: "偏好", icon: Bookmark },
  { id: "account", href: "/account", label: "我的", icon: UserRound },
];

const TAB_INDEX: Record<AppTab, number> = {
  plan: 0,
  trips: 1,
  preferences: 2,
  account: 3,
};

/**
 * 跨路由记录上一个已提交的页面 Tab，保证新页面挂载时能准确知道“从哪一格滑过来”以及切换方向。
 */
let committedTab: AppTab | null = null;

/**
 * 统一 App 壳层（天空渐变毛玻璃 + 跨页流畅动效版）：
 * - 桌面端与手机端：等宽 4-Tab 弹性滑块（带拉伸回弹），使用原生 CSS 合成层关键帧确保跨页必触发。
 * - 主内容区：按切换方向（规划 → 行程向右，行程 → 规划向左）带轻微柔焦滑入淡现。
 */
export function AppShell({
  active,
  user,
  mobileHeaderRight,
  desktopHeaderRight,
  maxWidth = "max-w-5xl",
  ambient = true,
  children,
}: {
  active: AppTab;
  user: { readonly displayUsername: string; readonly role: "admin" | "user" };
  mobileHeaderRight?: ReactNode;
  desktopHeaderRight?: ReactNode;
  maxWidth?: "max-w-3xl" | "max-w-5xl";
  ambient?: boolean;
  children: ReactNode;
}) {
  const { mode } = usePlanMode();
  // 捕获挂载时刻的来源 Tab 与切换方向（-1 向左 / 1 向右 / 0 首次进入）
  const [mountMeta] = useState(() => {
    const prev = committedTab;
    if (!prev || prev === active) {
      return { fromIndex: TAB_INDEX[active], direction: 0 as -1 | 0 | 1 };
    }
    const fromIndex = TAB_INDEX[prev];
    const toIndex = TAB_INDEX[active];
    return {
      fromIndex,
      direction: (toIndex > fromIndex ? 1 : -1) as -1 | 1,
    };
  });

  // 当前滑块起止状态：挂载时从上页滑到当前页；点击新 Tab 时立刻从当前页滑向目标页
  const [pillState, setPillState] = useState<{ from: number; to: number; seq: number }>({
    from: mountMeta.fromIndex,
    to: TAB_INDEX[active],
    seq: 0,
  });
  const [displayTab, setDisplayTab] = useState<AppTab>(active);

  useEffect(() => {
    committedTab = active;
    setDisplayTab(active);
  }, [active]);

  function handleTabClick(target: AppTab) {
    if (target === displayTab) return;
    setPillState((prev) => ({
      from: prev.to,
      to: TAB_INDEX[target],
      seq: prev.seq + 1,
    }));
    setDisplayTab(target);
  }

  const pillStyle = {
    "--pill-from": `${pillState.from * 100}%`,
    "--pill-to": `${pillState.to * 100}%`,
    transform: `translate3d(${pillState.to * 100}%, 0, 0)`,
  } as CSSProperties;

  const shouldGlide = pillState.from !== pillState.to;
  const contentAnimClass =
    mountMeta.direction > 0
      ? "page-enter-right"
      : mountMeta.direction < 0
        ? "page-enter-left"
        : "page-enter-up";

  return (
    <div data-mode={ambient ? mode : undefined} className="relative flex min-h-dvh flex-col overflow-x-clip">
      {ambient && <SkyBackdrop mode={mode} subtle />}
      {/* 顶部栏：通透毛玻璃，透出柔和天空光影与滚动内容 */}
      <header className="glass-bar sticky top-0 z-20 pt-[env(safe-area-inset-top)] transition-colors duration-300">
        <div className={cn("mx-auto flex h-14 items-center justify-between gap-3 px-4 sm:px-8 md:h-[62px]", maxWidth)}>
          <Link
            href="/"
            onClick={() => handleTabClick("plan")}
            className="group flex shrink-0 items-center gap-2.5 rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lake-600"
            aria-label="TripQuest 首页"
          >
            <span className="transition-transform duration-200 ease-(--ease-out) group-hover:scale-[1.04] group-active:scale-[0.96]">
              <BrandMark size="sm" className="md:size-9" />
            </span>
            <span className="text-[15px] font-semibold tracking-tight text-ink md:text-base">
              TripQuest
            </span>
          </Link>

          {/* 桌面端居中主导航：等宽 4 格轨道 + 弹性拉伸滑块 + 底部主题高光条 */}
          <nav
            aria-label="主导航"
            className="relative hidden w-[280px] rounded-full bg-white/42 p-1 ring-1 ring-white/70 md:block"
          >
            <span
              key={`desktop-pill-${active}-${pillState.seq}`}
              aria-hidden="true"
              style={pillStyle}
              className={cn(
                "pointer-events-none absolute bottom-1 left-1 top-1 w-[calc((100%-0.5rem)/4)] rounded-full bg-white/92 shadow-card ring-1 ring-ink/[0.06]",
                shouldGlide ? "nav-pill-glide" : "transition-transform duration-300",
              )}
            >
              <span className="absolute inset-x-4 bottom-0.5 h-[2.5px] rounded-full bg-lake-600" />
            </span>
            <div className="relative z-10 grid grid-cols-4">
              {NAV_ITEMS.map((item) => {
                const isActive = displayTab === item.id;
                return (
                  <Link
                    key={item.id}
                    href={item.href}
                    aria-current={active === item.id ? "page" : undefined}
                    onClick={() => handleTabClick(item.id)}
                    className={cn(
                      "inline-flex h-8 items-center justify-center rounded-full text-sm transition-[color,transform] duration-200 active:scale-[0.94]",
                      isActive
                        ? "font-semibold text-ink"
                        : "font-medium text-ink-soft hover:text-ink",
                      "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lake-600",
                    )}
                  >
                    <span>{item.label}</span>
                  </Link>
                );
              })}
            </div>
          </nav>

          {/* 桌面端右侧操作 */}
          <div className="hidden items-center gap-1.5 md:flex">
            {user.role === "admin" && (
              <>
                <Link
                  href="/ops"
                  className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium text-ink-soft transition-colors duration-150 hover:bg-white/50 hover:text-lake-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lake-600"
                >
                  <Activity className="size-3.5 text-lake-600" />
                  <span>观测</span>
                </Link>
                <span className="h-3.5 w-px bg-ink/10" aria-hidden="true" />
              </>
            )}
            {desktopHeaderRight ?? (
              <Link
                href="/account"
                onClick={() => handleTabClick("account")}
                className="inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-sm text-ink-soft transition-colors duration-150 hover:bg-white/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lake-600"
              >
                <span className="max-w-24 truncate">{user.displayUsername}</span>
              </Link>
            )}
          </div>

          {/* 手机端右侧操作 */}
          <div className="flex items-center gap-1.5 md:hidden">
            {mobileHeaderRight}
            {!mobileHeaderRight && user.role === "admin" && (
              <Link
                href="/ops"
                aria-label="站长观测"
                className="inline-flex h-8 items-center gap-1 rounded-full bg-lake-600/12 px-2.5 text-xs font-medium text-lake-700 transition-transform active:scale-[0.95]"
              >
                <Activity className="size-3.5" />
                <span>观测</span>
              </Link>
            )}
          </div>
        </div>
      </header>

      {/* 主内容区：原生 CSS 方向性滑入淡现 */}
      <div
        key={`page-body-${active}`}
        className={cn(
          "relative z-10 flex-1 pb-[calc(6.25rem+env(safe-area-inset-bottom))] md:pb-16",
          contentAnimClass,
        )}
      >
        {children}
      </div>

      {/* 手机端悬浮毛玻璃 App Dock：跨页弹性拉伸底囊 */}
      <nav
        aria-label="底部导航"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-30 px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden"
      >
        <div className="glass-dock pointer-events-auto relative mx-auto max-w-sm rounded-[28px] p-1.5">
          <span
            key={`mobile-pill-${active}-${pillState.seq}`}
            aria-hidden="true"
            style={pillStyle}
            className={cn(
              "pointer-events-none absolute bottom-1.5 left-1.5 top-1.5 w-[calc((100%-0.75rem)/4)] rounded-[22px] bg-lake-600/16 ring-1 ring-lake-600/20",
              shouldGlide && "nav-pill-glide",
            )}
          />
          <ul className="relative z-10 grid grid-cols-4">
            {NAV_ITEMS.map((item) => {
              const isActive = displayTab === item.id;
              const Icon = item.icon;
              return (
                <li key={item.id}>
                  <Link
                    href={item.href}
                    aria-current={active === item.id ? "page" : undefined}
                    onClick={() => handleTabClick(item.id)}
                    className={cn(
                      "relative flex flex-col items-center justify-center gap-0.5 rounded-[22px] py-1.5 transition-[color,transform] duration-200 ease-(--ease-out) active:scale-[0.92]",
                      "focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-lake-600",
                      isActive ? "text-lake-700" : "text-ink-faint",
                    )}
                  >
                    <span
                      className={cn(
                        "inline-flex transition-transform duration-300 ease-(--ease-out)",
                        isActive ? "-translate-y-0.5 scale-110" : "translate-y-0 scale-100",
                      )}
                    >
                      <Icon className={cn("size-[19px]", isActive && "stroke-[2.2]")} />
                    </span>
                    <span className={cn("text-[11px] leading-tight", isActive ? "font-semibold" : "font-medium")}>
                      {item.label}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </nav>
    </div>
  );
}
