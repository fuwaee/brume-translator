import { useEffect, useState, type ReactNode } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";

import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

type WindowButtonProps = {
  label: string;
  onClick: () => void;
  strong?: boolean;
  children: ReactNode;
};

function WindowButton({ label, onClick, strong, children }: WindowButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={cn(
        "flex size-8 items-center justify-center rounded-full text-white/45 outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25 active:scale-95",
        strong
          ? "hover:bg-white hover:text-black"
          : "hover:bg-white/[0.08] hover:text-white"
      )}
    >
      {children}
    </button>
  );
}

/**
 * Boutons de fenêtre intégrés à l'interface (la barre de titre système est
 * masquée par `decorations: false`). Sans effet dans un navigateur.
 */
export function WindowControls({ className }: { className?: string }) {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    const appWindow = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;

    const sync = () => {
      appWindow
        .isMaximized()
        .then((value) => {
          if (!disposed) setMaximized(value);
        })
        .catch(() => {});
    };

    sync();
    appWindow
      .onResized(sync)
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const minimize = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().minimize().catch(() => {});
  };

  const toggleMaximize = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().toggleMaximize().catch(() => {});
  };

  const close = () => {
    if (!isTauriRuntime()) return;
    void getCurrentWindow().close().catch(() => {});
  };

  return (
    <div className={cn("flex items-center gap-0.5", className)}>
      <WindowButton label={t("window.minimize")} onClick={minimize}>
        <Minus className="size-4" />
      </WindowButton>
      <WindowButton
        label={maximized ? t("window.restore") : t("window.maximize")}
        onClick={toggleMaximize}
      >
        {maximized ? (
          <Copy className="size-3.5" />
        ) : (
          <Square className="size-3.5" />
        )}
      </WindowButton>
      <WindowButton label={t("common.close")} onClick={close} strong>
        <X className="size-4" />
      </WindowButton>
    </div>
  );
}
