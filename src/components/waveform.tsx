import { useEffect, useRef, type RefObject } from "react";

import { isTauriRuntime } from "@/lib/audio";
import { cn } from "@/lib/utils";

const BAR_COUNT = 14;
const CENTER = (BAR_COUNT - 1) / 2;

const BARS = Array.from({ length: BAR_COUNT }, (_, index) => ({
  delay: `${((index * 5) % 9) / 10}s`,
  duration: `${0.7 + ((index * 3) % 5) * 0.11}s`,
}));

/**
 * Vumètre micro : suit le niveau réel du micro quand `levelRef` est fourni
 * (application de bureau), sinon affiche l'animation simulée (aperçu navigateur).
 */
export function Waveform({
  active,
  levelRef,
  className,
}: {
  active: boolean;
  levelRef?: RefObject<number>;
  className?: string;
}) {
  const barRefs = useRef<Array<HTMLSpanElement | null>>([]);
  const live = active && Boolean(levelRef) && isTauriRuntime();

  useEffect(() => {
    if (!live || !levelRef) return;
    const level = levelRef;

    let raf = 0;
    let shown = 0;
    const start = performance.now();

    const paint = (now: number) => {
      const target = Math.max(0, Math.min(1, level.current));
      shown += (target - shown) * 0.35;
      const t = (now - start) / 1000;

      for (let index = 0; index < BAR_COUNT; index += 1) {
        const bar = barRefs.current[index];
        if (!bar) continue;
        const centerWeight = 1 - Math.abs(index - CENTER) / CENTER;
        const wobble =
          0.72 + 0.28 * Math.sin(t * (4 + (index % 3) * 1.4) + index * 1.7);
        const height =
          shown < 0.015
            ? 0.12
            : Math.min(1, 0.14 + shown * (0.5 + 0.5 * centerWeight) * wobble);
        bar.style.transform = `scaleY(${height.toFixed(3)})`;
      }

      raf = window.requestAnimationFrame(paint);
    };

    raf = window.requestAnimationFrame(paint);

    return () => {
      window.cancelAnimationFrame(raf);
      for (const bar of barRefs.current) {
        if (bar) bar.style.transform = "";
      }
    };
  }, [live, levelRef]);

  return (
    <span
      className={cn("flex h-5 items-center gap-[2.5px]", className)}
      aria-hidden="true"
    >
      {BARS.map((bar, index) => (
        <span
          key={index}
          ref={(node) => {
            barRefs.current[index] = node;
          }}
          className={cn(
            "w-[2.5px] origin-center rounded-full",
            active ? "h-full bg-white" : "h-1 bg-white/20",
            !live && "transition-all duration-300"
          )}
          style={
            !live && active
              ? {
                  animation: `brume-wave ${bar.duration} ease-in-out infinite`,
                  animationDelay: bar.delay,
                }
              : undefined
          }
        />
      ))}
    </span>
  );
}
