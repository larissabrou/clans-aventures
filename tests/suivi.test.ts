import { describe, expect, it } from "vitest";
import { estPageSuivie } from "@/lib/suivi";

describe("estPageSuivie", () => {
  it.each([
    ["/", true], ["/sorties", true], ["/cloves", true], ["/cloves/inscription", true],
    ["/cloves/espace", false], ["/cloves/espace/profils", false], ["/cloves/connexion", false],
    ["/cloves/terminee", false],
    ["/admin", false], ["/admin/cloves", false],
    // Borne sur le « / » : un chemin qui commence seulement par le même texte reste suivi.
    ["/administration", true], ["/cloves/espacement", true], ["/cloves/connexions", true],
    ["/cloves/espace/", false], ["/cloves/connexion/", false], ["/admin/", false],
  ])("%s → %s", (chemin, suivie) => expect(estPageSuivie(chemin)).toBe(suivie));
});
