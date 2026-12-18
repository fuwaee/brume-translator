import type { ReactNode } from "react";
import {
  ArrowLeftRight,
  Globe,
  Headphones,
  Mic,
  Settings2,
} from "lucide-react";

import logoUrl from "../../logo.png";
import { LanguagePicker } from "@/components/language-picker";
import { WindowControls } from "@/components/window-controls";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type ToggleKey = "osc" | "mic" | "headphones" | "translate";
export type Toggles = Record<ToggleKey, boolean>;

type ControlBarProps = {
  source: string;
  target: string;
  onSourceChange: (code: string) => void;
  onTargetChange: (code: string) => void;
  onSwap: () => void;
  toggles: Toggles;
  onToggle: (key: ToggleKey) => void;
  onOpenSettings: () => void;
};

type ToggleButtonProps = {
  active: boolean;
  onClick: () => void;
  title: string;
  children: ReactNode;
};

function ToggleButton({ active, onClick, title, children }: ToggleButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={title}
      title={title}
      className={cn(
        "inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium whitespace-nowrap outline-none transition-colors select-none focus-visible:ring-[3px] focus-visible:ring-white/25 active:scale-[0.97]",
        active
          ? "bg-white/[0.12] text-white"
          : "text-white/45 hover:bg-white/[0.05] hover:text-white"
      )}
    >
      {children}
    </button>
  );
}

/**
 * Barre de contrôle fixe : Brume, OSC, langues, Micro, Casque, Translate,
 * options et boutons de fenêtre. Sert aussi de barre de titre (déplacement).
 */
export function ControlBar({
  source,
  target,
  onSourceChange,
  onTargetChange,
  onSwap,
  toggles,
  onToggle,
  onOpenSettings,
}: ControlBarProps) {
  const { t } = useI18n();

  return (
    <header
      data-tauri-drag-region
      className="flex h-16 shrink-0 items-center gap-2 border-b border-white/[0.06] px-4 sm:px-5"
    >
      <div className="pointer-events-none flex items-center gap-2.5 pr-0.5 select-none">
        <img
          src={logoUrl}
          alt=""
          aria-hidden="true"
          className="size-7 rounded-lg object-cover"
        />
        <span className="text-[15px] font-semibold tracking-tight">Brume</span>
      </div>

      <ToggleButton
        active={toggles.osc}
        onClick={() => onToggle("osc")}
        title={t("bar.oscTitle")}
      >
        <span
          className={cn(
            "size-1.5 rounded-full",
            toggles.osc ? "bg-white" : "bg-white/30"
          )}
        />
        OSC
      </ToggleButton>

      <div className="flex h-9 items-center rounded-full border border-white/[0.08] bg-white/[0.03] p-0.5">
        <LanguagePicker
          label={t("bar.iSpeak")}
          value={source}
          onChange={onSourceChange}
        />
        <button
          type="button"
          onClick={onSwap}
          aria-label={t("bar.swap")}
          title={t("bar.swap")}
          className="mx-0.5 flex size-7 items-center justify-center rounded-full text-white/40 outline-none transition-all hover:bg-white/10 hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25 active:scale-90"
        >
          <ArrowLeftRight className="size-3.5" />
        </button>
        <LanguagePicker
          label={t("bar.translateTo")}
          value={target}
          onChange={onTargetChange}
        />
      </div>

      <div className="ml-auto flex items-center gap-1.5">
        <div className="flex h-9 items-center gap-0.5 rounded-full border border-white/[0.08] bg-white/[0.03] p-0.5">
          <ToggleButton
            active={toggles.mic}
            onClick={() => onToggle("mic")}
            title={t("bar.micTitle")}
          >
            <Mic className="size-3.5" />
            <span className="max-[860px]:hidden">{t("bar.mic")}</span>
          </ToggleButton>
          <ToggleButton
            active={toggles.headphones}
            onClick={() => onToggle("headphones")}
            title={t("bar.headphonesTitle")}
          >
            <Headphones className="size-3.5" />
            <span className="max-[860px]:hidden">
              {t("bar.headphones")}
            </span>
          </ToggleButton>
          <ToggleButton
            active={toggles.translate}
            onClick={() => onToggle("translate")}
            title={t("bar.translateTitle")}
          >
            <Globe className="size-3.5" />
            <span className="max-[860px]:hidden">
              {t("bar.translate")}
            </span>
          </ToggleButton>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onOpenSettings}
          aria-label={t("bar.openOptions")}
          title={t("bar.options")}
          className="size-9 rounded-full text-white/45 hover:bg-white/[0.06] hover:text-white"
        >
          <Settings2 className="size-4" />
        </Button>
        <WindowControls className="ml-1" />
      </div>
    </header>
  );
}
