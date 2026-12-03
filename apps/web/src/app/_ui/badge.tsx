import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";
import { cn } from "./cn";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset [&_svg]:size-3.5",
  {
    variants: {
      tone: {
        neutral: "bg-white/65 text-ink-soft ring-ink/10",
        lake: "bg-lake-50/90 text-lake-700 ring-lake-200/75",
        sun: "bg-sun-50/90 text-sun-700 ring-sun-100",
        rain: "bg-rain-50/90 text-rain-500 ring-rain-500/20",
        danger: "bg-danger-50/95 text-danger-600 ring-danger-600/20",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export function Badge({ className, tone, ...props }: ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
