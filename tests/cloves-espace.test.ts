import { describe, expect, it } from "vitest";
import { etapesParcours, etatEspace, finConsultationEspace, type CalendrierEdition } from "@/lib/cloves/regles";
import type { ParticipantCloves } from "@/lib/cloves/participants";

// Progression affichée sur l'Accueil de l'espace participant (spec 5.5) : fonction pure, sans base.
const calendrier: CalendrierEdition = {
  statut: "publiee",
  inscriptionsOuvertesLe: null,
  inscriptionsFermeesLe: new Date("2027-01-20T23:59:00Z"),
  selectionOuverteLe: new Date("2027-01-25T00:00:00Z"),
  matchsRevelesLe: new Date("2027-02-01T00:00:00Z"),
  choixFinalOuvertLe: new Date("2027-02-04T00:00:00Z"),
  choixFinalFermeLe: new Date("2027-02-06T00:00:00Z"),
  rendezVousLe: new Date("2027-02-13T18:00:00Z"),
  finLe: new Date("2027-02-14T00:00:00Z"),
};
const etats = (statut: ParticipantCloves["statut"], identifiant: string | null, quand: string) =>
  etapesParcours({ statut, identifiant }, calendrier, new Date(quand)).map((e) => e.etat);

describe("etapesParcours", () => {
  it("huit étapes, libellés de la spec et dates du calendrier", () => {
    const etapes = etapesParcours({ statut: "valide", identifiant: null }, calendrier, new Date("2027-01-10T00:00:00Z"));
    expect(etapes.map((e) => e.libelle)).toEqual(["Inscription validée", "Paiement", "Profil anonyme créé",
      "Sélection des profils", "Révélation des matchs", "Échanges", "Choix final", "Rendez-vous"]);
    expect(etapes.map((e) => e.date)).toEqual([null, calendrier.selectionOuverteLe, null, calendrier.selectionOuverteLe,
      calendrier.matchsRevelesLe, calendrier.matchsRevelesLe, calendrier.choixFinalOuvertLe, calendrier.rendezVousLe]);
    // Fin de chaque période (Accueil : « du … au … ») : la sélection jusqu'à la révélation des matchs, les échanges
    // jusqu'au rendez-vous, le choix final jusqu'à sa fermeture, le rendez-vous jusqu'à sa fin (finLe).
    expect(etapes.map((e) => e.fin)).toEqual([null, null, null, calendrier.matchsRevelesLe, null, calendrier.rendezVousLe,
      calendrier.choixFinalFermeLe, calendrier.finLe]);
  });
  it("exclu : seules les trois étapes de sa participation, rien de la suite de l'aventure", () => {
    const etapes = etapesParcours({ statut: "exclu", identifiant: "CLV-027" }, calendrier, new Date("2027-01-28T00:00:00Z"));
    expect(etapes.map((e) => [e.cle, e.etat])).toEqual([["inscription", "faite"], ["paiement", "faite"], ["profil", "faite"]]);
  });
  it("en attente de validation", () => {
    expect(etats("en_attente", null, "2027-01-10T00:00:00Z")).toEqual(["en_cours", ...Array(7).fill("a_venir")]);
  });
  it("validé : paiement à faire", () => {
    expect(etats("valide", null, "2027-01-10T00:00:00Z")).toEqual(["faite", "en_cours", ...Array(6).fill("a_venir")]);
  });
  it("confirmé pendant la sélection", () => {
    expect(etats("confirme", "CLV-027", "2027-01-28T00:00:00Z"))
      .toEqual(["faite", "faite", "faite", "en_cours", "a_venir", "a_venir", "a_venir", "a_venir"]);
  });
  it("pendant le choix final, les échanges continuent", () => {
    expect(etats("confirme", "CLV-027", "2027-02-05T00:00:00Z"))
      .toEqual(["faite", "faite", "faite", "faite", "faite", "en_cours", "en_cours", "a_venir"]);
  });
  it("le soir du rendez-vous, puis après", () => {
    expect(etats("confirme", "CLV-027", "2027-02-13T20:00:00Z")).toEqual([...Array(7).fill("faite"), "en_cours"]);
    expect(etats("confirme", "CLV-027", "2027-02-15T00:00:00Z")).toEqual(Array(8).fill("faite"));
  });
});

describe("etatEspace", () => {
  const edition = { rendezVousLe: new Date("2027-02-13T18:00:00Z"), finLe: new Date("2027-02-14T01:00:00Z") };
  it.each([
    ["2027-02-13T20:00:00Z", "ouvert"], ["2027-02-14T00:59:00Z", "ouvert"], ["2027-02-14T01:00:00Z", "lecture_seule"],
    ["2027-03-15T17:59:00Z", "lecture_seule"], ["2027-03-15T18:00:00Z", "termine"],
  ])("à %s : %s", (quand, etat) => expect(etatEspace(edition, new Date(quand))).toBe(etat));
  it("sans heure de fin : lecture seule 6 heures après le début du rendez-vous", () => {
    const sansFin = { ...edition, finLe: null };
    expect(etatEspace(sansFin, new Date("2027-02-13T23:59:00Z"))).toBe("ouvert");
    expect(etatEspace(sansFin, new Date("2027-02-14T00:00:00Z"))).toBe("lecture_seule");
  });
  it("consultable jusqu'à 30 jours après le rendez-vous", () => {
    expect(finConsultationEspace(edition)).toEqual(new Date("2027-03-15T18:00:00Z"));
  });
  it("fermé à rendezVousLe + 30 jours même si la fin enregistrée est plus tardive (calendrier saisi autrement)", () => {
    const finTardive = { ...edition, finLe: new Date("2027-03-20T18:00:00Z") };
    expect(etatEspace(finTardive, new Date("2027-03-15T17:59:00Z"))).toBe("ouvert");
    expect(etatEspace(finTardive, new Date("2027-03-15T18:00:00Z"))).toBe("termine");
  });
});
