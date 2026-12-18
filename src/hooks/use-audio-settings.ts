import { useCallback, useState } from "react";

export type NoiseFilter = "sensitive" | "balanced" | "strong";

/** Seuil de bruit par défaut de chaque mode, en dB (pleine échelle). */
export const NOISE_MODE_DB: Record<NoiseFilter, number> = {
  sensitive: -46,
  balanced: -40,
  strong: -34,
};
export const NOISE_THRESHOLD_MIN_DB = -70;
export const NOISE_THRESHOLD_MAX_DB = -20;

/** Limites du chatbox VRChat (5 messages par 5 secondes, 144 caractères). */
export const CHATBOX_MAX_CHARS = 144;
export const CHATBOX_MIN_CHARS = 40;
export const CHATBOX_DEFAULT_CHARS = 144;
export const CHATBOX_DEFAULT_DELAY_MS = 1500;
export const CHATBOX_MIN_DELAY_MS = 1000;
export const CHATBOX_MAX_DELAY_MS = 4000;

const STORAGE_NOISE = "brume.audio.noiseFilter";
const STORAGE_NOISE_THRESHOLD = "brume.audio.noiseThresholdDb";
const STORAGE_CHATBOX_CHARS = "brume.osc.maxChars";
const STORAGE_CHATBOX_DELAY = "brume.osc.delayMs";

function readNoise(): NoiseFilter {
  try {
    const value = window.localStorage.getItem(STORAGE_NOISE);
    if (value === "sensitive" || value === "balanced" || value === "strong") {
      return value;
    }
  } catch {
    // Stockage indisponible : valeur par défaut.
  }
  return "balanced";
}

function readOptionalNumber(
  key: string,
  min: number,
  max: number
): number | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const value = Number(raw);
    if (!Number.isFinite(value)) return null;
    return Math.min(max, Math.max(min, Math.round(value)));
  } catch {
    return null;
  }
}

function readNumber(
  key: string,
  fallback: number,
  min: number,
  max: number
): number {
  const value = readOptionalNumber(key, min, max);
  return value === null ? fallback : value;
}

function write(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Stockage indisponible : le choix reste en mémoire seulement.
  }
}

function remove(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Stockage indisponible : rien à effacer.
  }
}

export type AudioPreferences = {
  /** Filtre de bruit du micro : sensible, équilibré ou fort. */
  noiseFilter: NoiseFilter;
  setNoiseFilter: (value: NoiseFilter) => void;
  /** Seuil personnalisé en dB, ou null pour suivre le mode choisi. */
  customNoiseThresholdDb: number | null;
  /** Seuil réellement utilisé (mode ou seuil avancé), en dB. */
  noiseThresholdDb: number;
  /** Règle le seuil avancé en dB ; null revient au seuil du mode. */
  setNoiseThresholdDb: (value: number | null) => void;
  /** Longueur maximale d'un message du chatbox VRChat (40 à 144). */
  chatboxMaxChars: number;
  setChatboxMaxChars: (value: number) => void;
  /** Délai minimal entre deux messages OSC (1000 à 4000 ms). */
  chatboxDelayMs: number;
  setChatboxDelayMs: (value: number) => void;
};

/**
 * Préférences audio mémorisées : filtre de bruit du micro (mode + seuil
 * avancé en dB) et limites d'envoi du chatbox VRChat (caractères et délai
 * entre messages).
 */
export function useAudioPreferences(): AudioPreferences {
  const [noiseFilter, setNoiseFilterState] = useState<NoiseFilter>(readNoise);
  const [customNoiseThresholdDb, setCustomNoiseThresholdDbState] = useState<
    number | null
  >(() =>
    readOptionalNumber(
      STORAGE_NOISE_THRESHOLD,
      NOISE_THRESHOLD_MIN_DB,
      NOISE_THRESHOLD_MAX_DB
    )
  );
  const [chatboxMaxChars, setChatboxMaxCharsState] = useState(() =>
    readNumber(
      STORAGE_CHATBOX_CHARS,
      CHATBOX_DEFAULT_CHARS,
      CHATBOX_MIN_CHARS,
      CHATBOX_MAX_CHARS
    )
  );
  const [chatboxDelayMs, setChatboxDelayMsState] = useState(() =>
    readNumber(
      STORAGE_CHATBOX_DELAY,
      CHATBOX_DEFAULT_DELAY_MS,
      CHATBOX_MIN_DELAY_MS,
      CHATBOX_MAX_DELAY_MS
    )
  );

  // Choisir un mode efface le seuil avancé : le mode reprend ses réglages.
  const setNoiseFilter = useCallback((value: NoiseFilter) => {
    write(STORAGE_NOISE, value);
    remove(STORAGE_NOISE_THRESHOLD);
    setNoiseFilterState(value);
    setCustomNoiseThresholdDbState(null);
  }, []);

  const setNoiseThresholdDb = useCallback((value: number | null) => {
    if (value === null) {
      remove(STORAGE_NOISE_THRESHOLD);
      setCustomNoiseThresholdDbState(null);
      return;
    }
    const next = Math.min(
      NOISE_THRESHOLD_MAX_DB,
      Math.max(NOISE_THRESHOLD_MIN_DB, Math.round(value))
    );
    write(STORAGE_NOISE_THRESHOLD, String(next));
    setCustomNoiseThresholdDbState(next);
  }, []);

  const setChatboxMaxChars = useCallback((value: number) => {
    const next = Math.min(
      CHATBOX_MAX_CHARS,
      Math.max(CHATBOX_MIN_CHARS, Math.round(value))
    );
    write(STORAGE_CHATBOX_CHARS, String(next));
    setChatboxMaxCharsState(next);
  }, []);

  const setChatboxDelayMs = useCallback((value: number) => {
    const next = Math.min(
      CHATBOX_MAX_DELAY_MS,
      Math.max(CHATBOX_MIN_DELAY_MS, Math.round(value))
    );
    write(STORAGE_CHATBOX_DELAY, String(next));
    setChatboxDelayMsState(next);
  }, []);

  const noiseThresholdDb =
    customNoiseThresholdDb ?? NOISE_MODE_DB[noiseFilter];

  return {
    noiseFilter,
    setNoiseFilter,
    customNoiseThresholdDb,
    noiseThresholdDb,
    setNoiseThresholdDb,
    chatboxMaxChars,
    setChatboxMaxChars,
    chatboxDelayMs,
    setChatboxDelayMs,
  };
}
