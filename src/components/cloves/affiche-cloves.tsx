import type { ReactNode } from "react";
import { CalendarDays, Clock3, UsersRound } from "lucide-react";

const FUSEAU = "Africa/Abidjan";

function jourAbidjan(date: Date) {
  return date.toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: FUSEAU });
}

function heureAbidjan(date: Date) {
  const [h, m] = date
    .toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: FUSEAU })
    .split(":");
  if (h === "00" && m === "00") return "minuit";
  if (h === "23" && m === "59") return "minuit";
  return `${Number(h)}h${m === "00" ? "" : m}`;
}

/** Date et horaire de l'affiche : « 13 février 2027 » et « 18h – minuit » (fin affichée si le même jour). */
export function horaireAffiche(debut: Date, fin: Date | null) {
  const date = jourAbidjan(debut);
  const memeJour = fin !== null && fin > debut && jourAbidjan(fin) === date;
  const heure = memeJour ? `${heureAbidjan(debut)} – ${heureAbidjan(fin)}` : heureAbidjan(debut);
  return { date, heure };
}

/** Logo « CL♡VES » : le O est un cœur doré, le titre reste lisible par les lecteurs d'écran. */
export function LogoCloves({ className = "" }: { className?: string }) {
  return (
    <h1
      aria-label="CLOVES"
      className={`flex items-center justify-center font-titre leading-none font-semibold tracking-[0.06em] ${className}`}
    >
      <span aria-hidden className="texte-or">
        CL
      </span>
      <svg aria-hidden viewBox="0 0 100 92" className="mx-[0.02em] h-[0.78em] w-[0.86em] -translate-y-[0.02em]">
        <defs>
          <linearGradient id="cloves-or" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f6e2a8" />
            <stop offset="0.5" stopColor="#d6a850" />
            <stop offset="1" stopColor="#9c7028" />
          </linearGradient>
        </defs>
        <path
          d="M50 86 C20 64 5 46 5 28 C5 14 16 5 28 5 C38 5 46 11 50 20 C54 11 62 5 72 5 C84 5 95 14 95 28 C95 46 80 64 50 86 Z"
          fill="none"
          stroke="url(#cloves-or)"
          strokeWidth="7"
          strokeLinejoin="round"
        />
      </svg>
      <span aria-hidden className="texte-or">
        VES
      </span>
    </h1>
  );
}

/** Motif géométrique doré (losanges emboîtés) du bord gauche de l'affiche. */
function MotifLosanges() {
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-y-0 left-0 hidden h-full w-20 opacity-25 sm:block"
      preserveAspectRatio="none"
    >
      <defs>
        <pattern id="cloves-losanges" width="80" height="80" patternUnits="userSpaceOnUse">
          <path d="M40 4 L76 40 L40 76 L4 40 Z" fill="none" stroke="#c9a24f" strokeWidth="1.5" />
          <path d="M40 18 L62 40 L40 62 L18 40 Z" fill="none" stroke="#c9a24f" strokeWidth="1.5" />
          <path d="M40 30 L50 40 L40 50 L30 40 Z" fill="none" stroke="#c9a24f" strokeWidth="1.5" />
        </pattern>
        <linearGradient id="cloves-fondu" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="white" />
          <stop offset="1" stopColor="white" stopOpacity="0" />
        </linearGradient>
        <mask id="cloves-masque">
          <rect width="100%" height="100%" fill="url(#cloves-fondu)" />
        </mask>
      </defs>
      <rect width="100%" height="100%" fill="url(#cloves-losanges)" mask="url(#cloves-masque)" />
    </svg>
  );
}

/**
 * Affiche de CLOVES (design « affiche dorée ») : photo en haut, panneau noir à bord doré incurvé,
 * logo, accroche, date et horaire, appel à l'action et conditions.
 */
export function AfficheCloves({
  imageUrl,
  titre,
  accroche,
  horaire,
  participants,
  action,
  conditions,
}: {
  imageUrl: string | null;
  titre: string;
  accroche: string;
  horaire: { date: string; heure: string } | null;
  participants: number | null;
  action: ReactNode;
  conditions: ReactNode;
}) {
  return (
    <div className="relative overflow-hidden rounded-[1.75rem] bg-[#0b0806] p-[1.5px] shadow-[0_30px_90px_rgba(0,0,0,0.6)]">
      {/* Cadre doré fin */}
      <div className="pointer-events-none absolute inset-0 rounded-[1.75rem] bg-linear-to-br from-[#f3d892] via-[#8a6424] to-[#e9c77c]" />
      <div className="relative overflow-hidden rounded-[calc(1.75rem-1.5px)] bg-[#0b0806]">
        {imageUrl ? (
          <div className="relative aspect-[16/9] w-full sm:aspect-[2/1]">
            {/* eslint-disable-next-line @next/next/no-img-element -- image servie par /api (stockée en base) */}
            <img src={imageUrl} alt={`Affiche CLOVES — ${titre}`} className="absolute inset-0 size-full object-cover object-[50%_35%]" />
            <div className="absolute inset-x-0 bottom-0 h-1/3 bg-linear-to-t from-[#0b0806] to-transparent" />
          </div>
        ) : (
          <div className="h-16 sm:h-24" />
        )}

        <div className={`relative ${imageUrl ? "-mt-10 sm:-mt-16" : ""}`}>
          {/* Bord supérieur incurvé, filet doré */}
          <svg
            aria-hidden
            viewBox="0 0 1000 80"
            preserveAspectRatio="none"
            className="block h-10 w-full sm:h-16"
          >
            <defs>
              <linearGradient id="cloves-filet" x1="0" y1="0" x2="1" y2="0">
                <stop offset="0" stopColor="#8a6424" />
                <stop offset="0.5" stopColor="#f6e2a8" />
                <stop offset="1" stopColor="#8a6424" />
              </linearGradient>
            </defs>
            <path d="M0 80 Q500 -10 1000 80 Z" fill="#0b0806" />
            <path d="M0 80 Q500 -10 1000 80" fill="none" stroke="url(#cloves-filet)" strokeWidth="3" />
          </svg>

          <div className="relative bg-[#0b0806] -mt-px px-6 pt-2 pb-10 sm:px-16 sm:pt-0 sm:pb-12">
            <MotifLosanges />
            {/* Volute dorée, coin inférieur droit */}
            <svg
              aria-hidden
              viewBox="0 0 300 120"
              className="pointer-events-none absolute right-0 bottom-0 w-48 opacity-80 sm:w-72"
            >
              <path d="M0 115 C120 110 220 80 300 20" fill="none" stroke="url(#cloves-filet)" strokeWidth="2.5" />
              <path d="M60 118 C160 112 240 90 300 50" fill="none" stroke="url(#cloves-filet)" strokeWidth="1.2" opacity="0.6" />
            </svg>

            <div className="relative text-center">
              <p className="flex items-center justify-center gap-3 text-[0.6rem] font-medium tracking-[0.2em] whitespace-nowrap sm:gap-4 sm:tracking-[0.35em] text-[#e3c582] uppercase sm:text-xs">
                <span aria-hidden className="h-px w-6 bg-linear-to-r from-transparent to-[#e3c582] sm:w-16" />
                Une expérience signée CLANS
                <span aria-hidden className="h-px w-6 bg-linear-to-l from-transparent to-[#e3c582] sm:w-16" />
              </p>

              <LogoCloves className="mt-4 text-[clamp(3.5rem,13vw,6.5rem)]" />

              <p className="mt-3 font-titre text-2xl text-[#e3c582] italic sm:text-3xl">{accroche}</p>

              {horaire && (
                <div className="mt-6 flex flex-wrap items-center justify-center gap-x-6 gap-y-3 text-base font-semibold tracking-wide text-ivoire uppercase sm:text-lg">
                  <span className="inline-flex items-center gap-2.5">
                    <CalendarDays className="size-6 text-[#e3c582]" strokeWidth={1.6} aria-hidden />
                    {horaire.date}
                  </span>
                  <span aria-hidden className="hidden h-6 w-px bg-[#e3c582]/60 sm:block" />
                  <span className="inline-flex items-center gap-2.5">
                    <Clock3 className="size-6 text-[#e3c582]" strokeWidth={1.6} aria-hidden />
                    {horaire.heure}
                  </span>
                </div>
              )}

              {participants !== null && (
                <p className="mx-auto mt-5 max-w-xl text-sm leading-7 text-ivoire/85 sm:text-base">
                  {participants} participants. Des inconnus. Des affinités. Et peut-être le début d’une belle histoire.
                </p>
              )}

              <div className="mt-7">{action}</div>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-x-4 gap-y-2 text-sm text-ivoire/80">
                <UsersRound className="size-5 text-[#e3c582]" strokeWidth={1.6} aria-hidden />
                {conditions}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Bouton doré « Tenter l'expérience › » de l'affiche. */
export const CLASSE_BOUTON_OR =
  "inline-flex items-center justify-center gap-3 rounded-full bg-linear-to-b from-[#f6dc95] via-[#e2b45a] to-[#b9852f] px-8 py-3.5 font-titre text-xl whitespace-nowrap sm:gap-4 sm:px-20 sm:py-4 sm:text-2xl font-semibold text-[#1a1208] shadow-[0_0_0_1px_rgba(246,220,149,0.6),0_10px_40px_rgba(226,180,90,0.35)] transition duration-300 hover:-translate-y-0.5 hover:brightness-110";
