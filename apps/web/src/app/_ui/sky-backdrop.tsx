"use client";

import type { ReactNode } from "react";
import { usePlanMode, type PlanMode } from "./mode";
import { cn } from "./cn";

/**
 * 天空渐变氛围背景（零闪白 · 60/120fps 高性能朦胧版）：
 * - 日常层（Sunrise · 0 m）作为常驻满透明度底层，出游层（Cloud Line · 2 km）叠加其上仅做 opacity 交叉淡入淡出，
 *   切换全程叠加不透明度恒为 100%，彻底杜绝闪白。
 * - 全部晨光、云海与柔雾均以纯 GPU radial/linear-gradient 渲染，去除昂贵的全屏 CSS/SVG 高斯模糊滤镜，
 *   配合上层毛玻璃卡片依然保持丝滑满帧。
 */
export function SkyBackdrop({
  mode = "daily",
  subtle = false,
}: {
  mode?: PlanMode;
  /** 对话与列表等高信息密度页面使用略柔和的云光强度，保证正文阅读清晰度。 */
  subtle?: boolean;
}) {
  const accentOpacity = subtle ? "opacity-55" : "opacity-95";

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden select-none"
      style={{ contain: "strict" }}
    >
      {/* 常驻底层：日常模式 · Sunrise (0 m) — 始终 opacity-100，保证切换永不露底闪白 */}
      <div
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(180deg, #FEE2CE 0%, #FDD2C7 33%, #FCA3A4 67%, #E78DA5 100%)",
        }}
      >
        {/* 斜向晨光 + 柔和日轮 + 多层柔雾朝霞云团（纯渐变零 blur，极速 GPU 合成） */}
        <div
          className={cn("absolute inset-0", accentOpacity)}
          style={{
            backgroundImage: [
              // 顶部斜照晨光
              "radial-gradient(ellipse 68% 48% at 74% 12%, rgba(255,252,240,0.72) 0%, rgba(254,226,206,0.28) 45%, rgba(254,226,206,0) 75%)",
              // 顶部柔云丝
              "radial-gradient(ellipse 32% 7% at 24% 16%, rgba(255,251,245,0.62) 0%, rgba(255,251,245,0) 72%)",
              "radial-gradient(ellipse 26% 6% at 72% 13%, rgba(255,251,245,0.52) 0%, rgba(255,251,245,0) 72%)",
              // 柔和日轮核与暖金光晕
              "radial-gradient(circle at 64% 40%, rgba(255,254,250,0.96) 0%, rgba(255,250,236,0.82) 7%, rgba(255,235,204,0.48) 17%, rgba(254,226,206,0.18) 32%, rgba(252,163,164,0) 52%)",
              // 远中近三层柔焦朝霞云团
              "radial-gradient(ellipse 56% 24% at 18% 58%, rgba(255,248,238,0.72) 0%, rgba(253,210,199,0.34) 48%, rgba(252,163,164,0) 76%)",
              "radial-gradient(ellipse 52% 26% at 56% 56%, rgba(255,243,228,0.68) 0%, rgba(249,182,184,0.34) 50%, rgba(231,141,165,0) 78%)",
              "radial-gradient(ellipse 54% 24% at 88% 60%, rgba(255,245,234,0.64) 0%, rgba(244,174,188,0.32) 48%, rgba(231,141,165,0) 76%)",
              // 底部淡紫霞光云海
              "radial-gradient(ellipse 72% 30% at 36% 84%, rgba(226,142,178,0.52) 0%, rgba(231,141,165,0.2) 55%, rgba(231,141,165,0) 80%)",
              "radial-gradient(ellipse 64% 28% at 78% 88%, rgba(214,132,175,0.48) 0%, rgba(231,141,165,0) 76%)",
            ].join(","),
          }}
        />

        {/* 柔和静态暖光云雾层：静止时不触发上层毛玻璃每帧重采样，保持低功耗与满帧 */}
        <div
          className={cn("absolute inset-0", subtle ? "opacity-35" : "opacity-65")}
          style={{
            backgroundImage: [
              "radial-gradient(ellipse 46% 22% at 30% 48%, rgba(255,249,240,0.58) 0%, rgba(253,210,199,0) 72%)",
              "radial-gradient(ellipse 44% 22% at 74% 64%, rgba(255,236,220,0.46) 0%, rgba(231,141,165,0) 72%)",
            ].join(","),
          }}
        />

        {/* 极轻量无滤镜远空飞燕剪影 */}
        <svg
          viewBox="0 0 220 120"
          className={cn(
            "sky-glide absolute right-[8%] top-[20%] h-24 w-44 sm:right-[14%] sm:top-[22%] sm:h-28 sm:w-52",
            subtle ? "opacity-45" : "opacity-80",
          )}
        >
          <g fill="#46242E" fillOpacity="0.24">
            <path d="M 116 24 C 124 18 132 16 140 19 C 134 22 130 26 127 30 C 133 28 141 29 149 34 C 139 34 130 35 123 37 C 118 41 111 45 104 47 C 110 40 113 35 115 31 C 110 29 104 29 99 30 C 106 26 112 25 116 24 Z" />
            <path d="M 48 74 C 55 69 62 67 69 70 C 63 73 60 76 57 79 C 63 78 69 79 76 83 C 67 83 60 84 54 86 C 49 89 43 92 37 94 C 42 88 45 84 47 80 C 42 78 37 78 33 79 C 39 76 44 75 48 74 Z" />
            <path d="M 172 84 C 178 80 184 78 190 81 C 185 83 182 86 180 89 C 185 88 191 89 196 92 C 189 92 183 93 178 94 C 174 97 169 100 164 101 C 168 96 170 93 172 90 C 168 88 164 88 160 89 C 165 86 169 85 172 84 Z" />
          </g>
        </svg>
      </div>

      {/* 叠加顶层：出游模式 · Cloud Line (2 km) — 仅做纯 GPU opacity 淡入淡出，零闪白、不掉帧 */}
      <div
        className={cn(
          "absolute inset-0 transition-opacity duration-500 ease-(--ease-out)",
          mode === "outing" ? "opacity-100" : "opacity-0",
        )}
        style={{
          willChange: "opacity",
          background:
            "linear-gradient(180deg, #B7E3FB 0%, #ABE0FD 33%, #B7CAFA 67%, #E4C3EA 100%)",
        }}
      >
        {/* 高空斜照天光 + 卷云丝 + 向阳暖白积云团 + 淡紫云海（纯渐变零 blur） */}
        <div
          className={cn("absolute inset-0", accentOpacity)}
          style={{
            backgroundImage: [
              // 高空天顶柔光
              "radial-gradient(ellipse 68% 46% at 24% 12%, rgba(246,252,255,0.78) 0%, rgba(183,227,251,0.32) 48%, rgba(183,227,251,0) 76%)",
              // 高空薄卷云丝
              "radial-gradient(ellipse 34% 6% at 28% 15%, rgba(255,255,255,0.68) 0%, rgba(255,255,255,0) 72%)",
              "radial-gradient(ellipse 28% 5% at 76% 20%, rgba(255,255,255,0.58) 0%, rgba(255,255,255,0) 72%)",
              // 向阳立体积云峰（暖白微杏高光，呼应 2 km 海报云顶）
              "radial-gradient(ellipse 38% 30% at 64% 46%, rgba(255,253,247,0.92) 0%, rgba(253,239,224,0.58) 34%, rgba(212,232,255,0.28) 60%, rgba(183,202,250,0) 80%)",
              "radial-gradient(ellipse 34% 24% at 48% 54%, rgba(255,254,250,0.84) 0%, rgba(232,243,255,0.44) 48%, rgba(183,202,250,0) 78%)",
              "radial-gradient(ellipse 38% 24% at 78% 56%, rgba(255,252,248,0.78) 0%, rgba(224,234,255,0.42) 50%, rgba(228,195,234,0) 78%)",
              // 宽广云海与淡紫暮霞底雾
              "radial-gradient(ellipse 62% 26% at 22% 64%, rgba(244,249,255,0.72) 0%, rgba(196,214,252,0.36) 52%, rgba(228,195,234,0) 78%)",
              "radial-gradient(ellipse 74% 30% at 66% 84%, rgba(235,198,244,0.66) 0%, rgba(183,202,250,0.28) 54%, rgba(228,195,234,0) 80%)",
            ].join(","),
          }}
        />

        {/* 柔和静态高空云光层：避免上层玻璃卡片在静止时持续重算 backdrop-filter */}
        <div
          className={cn("absolute inset-0", subtle ? "opacity-35" : "opacity-62")}
          style={{
            backgroundImage: [
              "radial-gradient(ellipse 42% 22% at 62% 50%, rgba(255,253,248,0.58) 0%, rgba(212,232,255,0) 72%)",
              "radial-gradient(ellipse 46% 22% at 28% 60%, rgba(242,248,255,0.5) 0%, rgba(228,195,234,0) 72%)",
            ].join(","),
          }}
        />
      </div>
    </div>
  );
}

/**
 * 供服务端组件页面（如已保存行程详情页）使用的天空渐变壳层：
 * 自动消费全局日常 / 出游主题，渲染柔雾渐变背景并确保内容位于背景之上。
 */
export function SkyPageShell({
  children,
  subtle = true,
  className,
}: {
  children: ReactNode;
  subtle?: boolean;
  className?: string;
}) {
  const { mode } = usePlanMode();
  return (
    <div data-mode={mode} className={cn("relative min-h-dvh", className)}>
      <SkyBackdrop mode={mode} subtle={subtle} />
      <div className="relative z-10">{children}</div>
    </div>
  );
}
