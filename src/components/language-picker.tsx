import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LANGUAGES } from "@/lib/languages";

type LanguagePickerProps = {
  label: string;
  value: string;
  onChange: (value: string) => void;
};

/**
 * Sélecteur de langue compact pour la paire de langues de l'en-tête :
 * le bouton n'affiche que le code (FR, EN…), la liste montre le nom complet.
 */
export function LanguagePicker({ label, value, onChange }: LanguagePickerProps) {
  const current = LANGUAGES.find((language) => language.code === value);

  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={label}
        title={`${label}: ${current?.name ?? value}`}
        className="h-8 w-auto min-w-[3.75rem] justify-center gap-1 rounded-full border-0 bg-transparent px-3 py-0 text-[13px] font-semibold tracking-[0.03em] text-white shadow-none transition-colors hover:bg-white/[0.07] focus-visible:border-0 focus-visible:ring-0 data-[state=open]:bg-white/10 [&_svg]:text-white/40 [&_svg]:opacity-100 [&_svg:not([class*='size-'])]:size-3"
      >
        <SelectValue>{value}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-72 min-w-[10rem]">
        {LANGUAGES.map((language) => (
          <SelectItem key={language.code} value={language.code}>
            <span className="truncate">{language.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
