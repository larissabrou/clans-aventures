import { describe, expect, it } from "vitest";
import {
  DATES_EDITION, INTERETS_CLOVES, ageLe, echangesOuverts, formaterIdentifiant, genreOppose, ordreCalendrierValide,
  phaseEdition, texteSaisi, type CalendrierEdition,
} from "@/lib/cloves/regles";

const j = (jours: number, heures = 0) => new Date(Date.UTC(2027, 0, 1) + jours * 86_400_000 + heures * 3_600_000);
const calendrier: CalendrierEdition = {
  statut: "publiee", inscriptionsFermeesLe: j(10), selectionOuverteLe: j(15), matchsRevelesLe: j(25),
  choixFinalOuvertLe: j(30), choixFinalFermeLe: j(33), rendezVousLe: j(40), finLe: null,
};

describe("phaseEdition", () => {
  it.each([
    [j(0), "inscriptions"], [j(10), "validation"], [j(15), "selection"], [j(25), "echanges"],
    [j(30), "choix_final"], [j(33), "rendez_vous"], [j(40, 5), "rendez_vous"], [j(40, 6), "terminee"],
  ])("à %s : %s", (maintenant, phase) => expect(phaseEdition(calendrier, maintenant)).toBe(phase));

  it("finLe remplace rendezVousLe + 6 h", () => {
    expect(phaseEdition({ ...calendrier, finLe: j(40, 4) }, j(40, 4))).toBe("terminee");
  });

  it("une édition non publiée est à venir", () => {
    expect(phaseEdition({ ...calendrier, statut: "brouillon" }, j(0))).toBe("a_venir");
    expect(phaseEdition({ ...calendrier, statut: "archivee" }, j(20))).toBe("a_venir");
  });
});

describe("echangesOuverts", () => {
  it.each([
    [j(24), false], [j(25), true], [j(30), true], [j(33), true], [j(40, 5), true], [j(40, 6), false], [j(70), false],
  ])("à %s : %s", (maintenant, ouverts) => expect(echangesOuverts(calendrier, maintenant)).toBe(ouverts));

  it("fermés dans une édition archivée, même pendant les échanges", () => {
    expect(echangesOuverts({ ...calendrier, statut: "archivee" }, j(26))).toBe(false);
  });
});

describe("ageLe", () => {
  const rdv = new Date("2027-02-13T18:00:00Z");
  it.each([["2002-02-14", 24], ["2002-02-13", 25], ["1981-02-14", 45], ["1981-02-13", 46]])(
    "né le %s : %i ans le jour du rendez-vous", (naissance, age) => expect(ageLe(naissance, rdv)).toBe(age),
  );
});

describe("ordreCalendrierValide", () => {
  it("accepte des dates croissantes et un choix final fermé au plus tard au rendez-vous", () => {
    expect(ordreCalendrierValide(calendrier)).toBe(true);
    expect(ordreCalendrierValide({ ...calendrier, choixFinalFermeLe: j(40) })).toBe(true);
  });
  it.each([
    [{ selectionOuverteLe: j(10) }], [{ matchsRevelesLe: j(14) }], [{ choixFinalOuvertLe: j(25) }],
    [{ choixFinalFermeLe: j(29) }], [{ choixFinalFermeLe: j(41) }], [{ finLe: j(40) }],
    // Fin à la fermeture de l'espace (rendez-vous + 30 jours) ou au-delà.
    [{ finLe: j(70) }], [{ finLe: j(71) }],
  ])("refuse %o", (valeurs) => expect(ordreCalendrierValide({ ...calendrier, ...valeurs })).toBe(false));
  it("accepte une fin juste avant la fermeture de l'espace (rendez-vous + 30 jours)", () => {
    expect(ordreCalendrierValide({ ...calendrier, finLe: new Date(j(70).getTime() - 1) })).toBe(true);
  });
});

describe("constantes et petites règles", () => {
  it("liste fixe des centres d'intérêt (spec 5.2)", () => {
    expect(INTERETS_CLOVES).toEqual(["Nature", "Voyages", "Culture", "Musique", "Gastronomie", "Sport", "Danse",
      "Cinéma", "Lecture", "Entrepreneuriat", "Spiritualité", "Mode"]);
  });
  it("dates de l'édition dans l'ordre du calendrier", () => {
    expect(DATES_EDITION.map((d) => d.champ)).toEqual(["inscriptionsFermeesLe", "selectionOuverteLe",
      "matchsRevelesLe", "choixFinalOuvertLe", "choixFinalFermeLe", "rendezVousLe", "finLe"]);
  });
  it("identifiant sur trois chiffres et genre opposé", () => {
    expect([formaterIdentifiant(1), formaterIdentifiant(27), formaterIdentifiant(999)]).toEqual(["CLV-001", "CLV-027", "CLV-999"]);
    expect([genreOppose("femme"), genreOppose("homme")]).toEqual(["homme", "femme"]);
  });
});

describe("texteSaisi", () => {
  it("retours à la ligne en « \\n », sans caractère nul ni blancs autour", () => {
    expect(texteSaisi("  Bon\u0000soir\r\nà tous\r\n\n ")).toBe("Bonsoir\nà tous");
  });
  it.each(["\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"])(
    "retire le contrôle bidirectionnel %j (un nom écrit à l'envers ne s'affiche pas en clair)",
    (controle) => {
      expect(texteSaisi(`Je suis ${controle}issauok oaY\u202c !`)).toBe("Je suis issauok oaY !");
      expect(texteSaisi(` ${controle} `)).toBe("");
    },
  );
  it("garde le reste tel qu'il a été écrit (accents, emoji, espaces insécables)", () => {
    expect(texteSaisi("Ça\u00a0va ? 😊 N’Guessan")).toBe("Ça\u00a0va ? 😊 N’Guessan");
  });
});
