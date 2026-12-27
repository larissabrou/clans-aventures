"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import type { EditionCloves } from "@/lib/cloves/editions";
import { Champ, champClasses } from "../ui";

const STATUTS: Record<EditionCloves["statut"], string> = {
  publiee: "publiée",
  brouillon: "brouillon",
  archivee: "archivée",
};

/**
 * Édition affichée par le tableau de bord, les inscriptions, les paiements, les profils, le matching, les
 * signalements ou le rendez-vous : gardée dans l'adresse (`?edition=`), la page la relit côté serveur. Le choix
 * reste affiché pendant le chargement de la page.
 */
export function SelecteurEdition({
  editions,
  editionId,
  chemin,
}: {
  editions: { id: number; titre: string; statut: EditionCloves["statut"] }[];
  editionId: number;
  chemin:
    | "/admin/cloves"
    | "/admin/cloves/inscriptions"
    | "/admin/cloves/paiements"
    | "/admin/cloves/profils"
    | "/admin/cloves/matching"
    | "/admin/cloves/signalements"
    | "/admin/cloves/rendez-vous";
}) {
  const router = useRouter();
  const [enCours, demarrer] = useTransition();
  // Revient à `editionId` (celle de l'adresse) une fois la navigation terminée.
  const [choisie, choisir] = useOptimistic(editionId);

  return (
    <Champ label="Édition" id="selecteur-edition" className="mb-6 max-w-xl">
      <div className="flex items-center gap-3">
        <select
          id="selecteur-edition"
          value={choisie}
          onChange={(e) => {
            const id = Number(e.target.value);
            demarrer(() => {
              choisir(id);
              router.push(`${chemin}?edition=${id}`);
            });
          }}
          className={champClasses}
        >
          {editions.map((e) => (
            <option key={e.id} value={e.id}>
              {e.titre} ({STATUTS[e.statut]})
            </option>
          ))}
        </select>
        {enCours && <LoaderCircle className="size-4 shrink-0 animate-spin text-sable" aria-label="Chargement" />}
      </div>
    </Champ>
  );
}
