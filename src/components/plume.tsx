import type { CSSProperties, ReactNode } from "react";
import { Feather, Heart, Music2, Sparkles, Star } from "lucide-react";

import { cn } from "@/lib/utils";

export type PlumeMood =
  | "idle"
  | "happy"
  | "excited"
  | "focused"
  | "curious"
  | "wow"
  | "cheer"
  | "sleepy"
  | "love"
  | "think";

export type PlumeAccessory =
  | "none"
  | "headphones"
  | "glasses"
  | "hardhat"
  | "party";

export type PlumeBurstKind =
  | "hearts"
  | "sparkles"
  | "feathers"
  | "notes"
  | "stars";

const HEART_EYE_LEFT =
  "M 24 35.6 C 22.2 33.8 21.3 32.9 21.3 31.7 C 21.3 30.8 22 30.2 22.8 30.2 C 23.4 30.2 23.8 30.5 24 30.9 C 24.2 30.5 24.6 30.2 25.2 30.2 C 26 30.2 26.7 30.8 26.7 31.7 C 26.7 32.9 25.8 33.8 24 35.6 Z";
const HEART_EYE_RIGHT =
  "M 41 35.6 C 39.2 33.8 38.3 32.9 38.3 31.7 C 38.3 30.8 39 30.2 39.8 30.2 C 40.4 30.2 40.8 30.5 41 30.9 C 41.2 30.5 41.6 30.2 42.2 30.2 C 43 30.2 43.7 30.8 43.7 31.7 C 43.7 32.9 42.8 33.8 41 35.6 Z";

function renderEyes(mood: PlumeMood): ReactNode {
  switch (mood) {
    case "happy":
    case "cheer":
      return (
        <>
          <path
            d="M 21.6 33.6 Q 23.8 30.6 26 33.6"
            stroke="#0F172A"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            d="M 38 33.6 Q 40.2 30.6 42.4 33.6"
            stroke="#0F172A"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </>
      );
    case "love":
      return (
        <>
          <path d={HEART_EYE_LEFT} fill="#38BDF8" />
          <path d={HEART_EYE_RIGHT} fill="#38BDF8" />
        </>
      );
    case "sleepy":
      return (
        <>
          <path
            d="M 21.8 33.5 Q 23.8 35.2 25.8 33.5"
            stroke="#0F172A"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M 38.2 33.5 Q 40.2 35.2 42.2 33.5"
            stroke="#0F172A"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </>
      );
    case "wow":
      return (
        <g className="plume-blink">
          <ellipse cx="24" cy="33" rx="2.7" ry="3.4" fill="#0F172A" />
          <ellipse cx="41" cy="33" rx="2.7" ry="3.4" fill="#0F172A" />
          <circle cx="24.9" cy="31.8" r="0.9" fill="#F8FAFC" />
          <circle cx="41.9" cy="31.8" r="0.9" fill="#F8FAFC" />
        </g>
      );
    case "excited":
      return (
        <g className="plume-blink">
          <rect x="21.6" y="29.4" width="4" height="7" rx="2" fill="#0F172A" />
          <rect x="38.4" y="29.4" width="4" height="7" rx="2" fill="#0F172A" />
          <circle cx="23.4" cy="31.4" r="0.9" fill="#F8FAFC" />
          <circle cx="40.2" cy="31.4" r="0.9" fill="#F8FAFC" />
        </g>
      );
    case "focused":
      return (
        <>
          <g className="plume-blink">
            <rect x="22.2" y="31.2" width="3.6" height="4.6" rx="1.8" fill="#0F172A" />
            <rect x="38.2" y="31.2" width="3.6" height="4.6" rx="1.8" fill="#0F172A" />
          </g>
          <path
            d="M 20.6 28.2 L 26.2 29.8"
            stroke="#0F172A"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M 43.4 28.2 L 37.8 29.8"
            stroke="#0F172A"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      );
    case "think":
      return (
        <>
          <g className="plume-blink">
            <rect x="22" y="30" width="3.5" height="6" rx="1.75" fill="#0F172A" />
            <rect x="39" y="30" width="3.5" height="6" rx="1.75" fill="#0F172A" />
          </g>
          <path
            d="M 38.6 27.4 Q 40.6 26 42.6 27.2"
            stroke="#0F172A"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      );
    case "curious":
      return (
        <>
          <g className="plume-blink">
            <rect x="22" y="30" width="3.5" height="6.4" rx="1.75" fill="#0F172A" />
            <rect x="39" y="30" width="3.5" height="6.4" rx="1.75" fill="#0F172A" />
          </g>
          <path
            d="M 20.6 27.2 Q 22.6 25.9 24.6 27.1"
            stroke="#0F172A"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </>
      );
    default:
      return (
        <g className="plume-blink">
          <rect x="22" y="30" width="3.5" height="6" rx="1.75" fill="#0F172A" />
          <rect x="39" y="30" width="3.5" height="6" rx="1.75" fill="#0F172A" />
        </g>
      );
  }
}

function renderMouth(mood: PlumeMood): ReactNode {
  switch (mood) {
    case "excited":
    case "cheer":
      return (
        <>
          <path d="M 29.2 37.4 Q 32 42 34.8 37.4 Z" fill="#0F172A" />
          <ellipse cx="32" cy="39.2" rx="1.2" ry="0.7" fill="#7DD3FC" />
        </>
      );
    case "happy":
    case "love":
      return (
        <path
          d="M 29.6 37.8 Q 32 40.8 34.4 37.8 Z"
          fill="#0F172A"
        />
      );
    case "wow":
      return <ellipse cx="32" cy="38.5" rx="1.5" ry="1.9" fill="#0F172A" />;
    case "sleepy":
      return <ellipse cx="32" cy="38.4" rx="1.1" ry="1.3" fill="#0F172A" />;
    case "focused":
      return (
        <path
          d="M 30.2 38.3 Q 32 39.3 33.8 38.3"
          stroke="#0F172A"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      );
    default:
      return (
        <path
          d="M 30 38 Q 32 39.8 34 38"
          stroke="#0F172A"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      );
  }
}

function renderAccessory(accessory: PlumeAccessory): ReactNode {
  switch (accessory) {
    case "headphones":
      return (
        <g>
          <path
            d="M 10.5 28 C 10.5 10.5, 53.5 10.5, 53.5 28"
            stroke="#0F172A"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
          <rect x="7.2" y="25.5" width="6.4" height="11" rx="3.2" fill="#0F172A" />
          <rect x="50.4" y="25.5" width="6.4" height="11" rx="3.2" fill="#0F172A" />
          <rect x="9" y="28" width="2" height="6" rx="1" fill="#7DD3FC" />
          <rect x="53" y="28" width="2" height="6" rx="1" fill="#7DD3FC" />
        </g>
      );
    case "glasses":
      return (
        <g>
          <circle
            cx="24"
            cy="33"
            r="5.4"
            fill="#7DD3FC"
            fillOpacity="0.12"
            stroke="#0F172A"
            strokeWidth="1.6"
          />
          <circle
            cx="41"
            cy="33"
            r="5.4"
            fill="#7DD3FC"
            fillOpacity="0.12"
            stroke="#0F172A"
            strokeWidth="1.6"
          />
          <path
            d="M 29.4 32.2 Q 32.5 30.6 35.6 32.2"
            stroke="#0F172A"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M 18.6 32 L 14.8 30.2"
            stroke="#0F172A"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <path
            d="M 46.4 32 L 50.2 30.2"
            stroke="#0F172A"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </g>
      );
    case "hardhat":
      return (
        <g>
          <path
            d="M 16.5 22.5 C 16.5 11.5, 47.5 11.5, 47.5 22.5 Z"
            fill="url(#plume-hat)"
          />
          <rect x="12.5" y="21" width="39" height="3.6" rx="1.8" fill="#0F172A" />
          <path
            d="M 32 12.5 V 21"
            stroke="#7DD3FC"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="32" cy="18" r="2" fill="#7DD3FC" />
        </g>
      );
    case "party":
      return (
        <g>
          <path
            d="M 25.5 17.5 L 32 3.5 L 38.5 17.5 Z"
            fill="url(#plume-hat)"
          />
          <path
            d="M 28.6 12.2 H 35.4"
            stroke="#7DD3FC"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <path
            d="M 27 15.3 H 37"
            stroke="#7DD3FC"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <circle cx="32" cy="3.2" r="1.9" fill="#7DD3FC" />
        </g>
      );
    default:
      return null;
  }
}

type PlumeProps = {
  mood?: PlumeMood;
  accessory?: PlumeAccessory;
  /** Direction du regard, de -1 à 1 sur chaque axe. */
  look?: { x: number; y: number };
  /** Bouche animée pendant que la bulle parle. */
  talking?: boolean;
  className?: string;
};

/** Mascotte Plume : petit nuage de brume vivant, repris de Plume.svg. */
export function Plume({
  mood = "idle",
  accessory = "none",
  look = { x: 0, y: 0 },
  talking = false,
  className,
}: PlumeProps) {
  const lively = mood === "excited" || mood === "cheer" || mood === "love";
  const eyeShiftX = Math.round(look.x * 1.8 * 10) / 10;
  const eyeShiftY = Math.round(look.y * 1.4 * 10) / 10;
  const warm = mood === "happy" || mood === "love" || mood === "cheer";

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      data-mood={mood}
      className={cn("select-none overflow-visible", className)}
    >
      <defs>
        <linearGradient
          id="plume-body"
          x1="32"
          y1="16"
          x2="32"
          y2="45"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#F8FAFC" />
          <stop offset="100%" stopColor="#CBD5E1" />
        </linearGradient>
        <linearGradient
          id="plume-hat"
          x1="32"
          y1="4"
          x2="32"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#1E293B" />
          <stop offset="100%" stopColor="#0F172A" />
        </linearGradient>
      </defs>

      {/* Ombre douce au sol, qui respire avec Plume. */}
      <ellipse
        className="plume-shadow"
        cx="32.5"
        cy="56.5"
        rx="14"
        ry="2"
        fill="#000000"
        opacity="0.3"
      />

      <g className="plume-float">
        {/* Ondes audio sur les côtés. */}
        <g
          className={cn(
            "plume-waves",
            (talking || lively) && "plume-waves-strong"
          )}
        >
          <path
            className="plume-wave"
            d="M 7.5 29 C 5 32, 5 36, 7.5 39"
            stroke="#7DD3FC"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            className="plume-wave"
            d="M 4 26 C 0.5 31, 0.5 37, 4 42"
            stroke="#7DD3FC"
            strokeWidth="1.8"
            strokeLinecap="round"
            opacity="0.5"
          />
          <path
            className="plume-wave"
            d="M 56.5 29 C 59 32, 59 36, 56.5 39"
            stroke="#7DD3FC"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <path
            className="plume-wave"
            d="M 60 26 C 63.5 31, 63.5 37, 60 42"
            stroke="#7DD3FC"
            strokeWidth="1.8"
            strokeLinecap="round"
            opacity="0.5"
          />
        </g>

        {/* Pattes arrière puis avant. */}
        <line
          x1="25"
          y1="43"
          x2="25"
          y2="51"
          stroke="#94A3B8"
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <line
          x1="40"
          y1="43"
          x2="40"
          y2="51"
          stroke="#94A3B8"
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <line
          x1="20"
          y1="43"
          x2="20"
          y2="52.5"
          stroke="#CBD5E1"
          strokeWidth="3.4"
          strokeLinecap="round"
        />
        <line
          x1="45"
          y1="43"
          x2="45"
          y2="52.5"
          stroke="#CBD5E1"
          strokeWidth="3.4"
          strokeLinecap="round"
        />

        {/* Corps en nuage de brume. */}
        <path
          d="M 16 42 C 12 42, 10 38, 11 33 C 12 27, 17 24, 21 25 C 23 18, 31 16, 37 19 C 42 17, 49 20, 50 26 C 54 27, 55 33, 53 38 C 52 42, 48 44, 44 44 L 20 44 C 18 44, 17 43, 16 42 Z"
          fill="url(#plume-body)"
        />

        {/* Joues. */}
        <ellipse
          cx="18.5"
          cy="37.5"
          rx="2.4"
          ry="1.2"
          fill="#7DD3FC"
          opacity={warm ? 0.7 : 0.45}
        />
        <ellipse
          cx="46"
          cy="37.5"
          rx="2.4"
          ry="1.2"
          fill="#7DD3FC"
          opacity={warm ? 0.7 : 0.45}
        />

        {/* Yeux : ils suivent le curseur. */}
        <g transform={`translate(${eyeShiftX} ${eyeShiftY})`}>
          {renderEyes(mood)}
        </g>

        {/* Bouche. */}
        <g className={cn(talking && "plume-mouth-talk")}>
          {renderMouth(mood)}
        </g>

        {renderAccessory(accessory)}
      </g>
    </svg>
  );
}

const BURST_STYLES: Record<
  PlumeBurstKind,
  { Icon: typeof Heart; className: string }
> = {
  hearts: { Icon: Heart, className: "text-sky-300" },
  sparkles: { Icon: Sparkles, className: "text-white" },
  feathers: { Icon: Feather, className: "text-slate-200" },
  notes: { Icon: Music2, className: "text-sky-200" },
  stars: { Icon: Star, className: "text-white" },
};

const BURST_OFFSETS = [
  { dx: -54, dy: -58, rotate: -24, scale: 0.95 },
  { dx: 50, dy: -66, rotate: 18, scale: 1.1 },
  { dx: -70, dy: -14, rotate: -12, scale: 0.72 },
  { dx: 66, dy: -20, rotate: 26, scale: 0.8 },
  { dx: -26, dy: -84, rotate: 8, scale: 0.78 },
  { dx: 22, dy: -88, rotate: -14, scale: 0.9 },
  { dx: -56, dy: 10, rotate: 20, scale: 0.62 },
  { dx: 56, dy: 4, rotate: -22, scale: 0.68 },
];

/** Petite gerbe de particules autour de Plume (cœurs, plumes, étoiles…). */
export function PlumeBurst({
  burstKey,
  kind,
  scale = 1,
}: {
  burstKey: number;
  kind: PlumeBurstKind;
  scale?: number;
}) {
  if (burstKey === 0) return null;
  const { Icon, className } = BURST_STYLES[kind];
  const filled = kind === "hearts" || kind === "stars";

  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20 block overflow-visible"
    >
      {BURST_OFFSETS.map((offset, index) => (
        <Icon
          key={index}
          strokeWidth={2.2}
          className={cn(
            "plume-burst-particle absolute top-1/2 left-1/2",
            className
          )}
          style={
            {
              width: `${Math.round(16 * offset.scale * scale)}px`,
              height: `${Math.round(16 * offset.scale * scale)}px`,
              fill: filled ? "currentColor" : "none",
              "--plume-dx": `${offset.dx * scale}px`,
              "--plume-dy": `${offset.dy * scale}px`,
              "--plume-rot": `${offset.rotate}deg`,
              "--plume-delay": `${index * 30}ms`,
            } as CSSProperties
          }
        />
      ))}
    </span>
  );
}
