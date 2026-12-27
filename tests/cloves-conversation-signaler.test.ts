import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FormDataSimule,
  basculerCase,
  cliquer,
  envoyerFormulaire,
  installerDocument,
  saisir,
  type ElementSimule,
} from "./setup/document-simule";

// Formulaire « Signaler » de la conversation CLOVES monté avec le vrai React DOM (document simulé), là où le
// rendu serveur ne montre que le bouton : ce qui reste saisi et coché après un refus de la Server Function, et
// ce qui part au nouvel envoi. Les Server Functions sont simulées.
vi.mock("@/app/cloves/espace/matchs/[identifiant]/actions", () => ({
  bloquerAction: vi.fn(),
  envoyerMessageAction: vi.fn(),
  signalerAction: vi.fn(),
}));

const document = installerDocument(); // avant react-dom/client, qui cherche le DOM au chargement
const { createRoot } = await import("react-dom/client");
const { signalerAction } = await import("@/app/cloves/espace/matchs/[identifiant]/actions");
const { BoutonSignaler } = await import("@/app/cloves/espace/matchs/[identifiant]/elements-conversation");

let racine: ReturnType<typeof createRoot>;
let conteneur: ElementSimule;

beforeEach(() => {
  vi.mocked(signalerAction).mockReset();
  conteneur = document.body.appendChild(document.createElement("div"));
  racine = createRoot(conteneur as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => racine.unmount());
  document.body.removeChild(conteneur);
});

// ---------- Aides ----------

/** Bouton « Signaler » du message 12 de CLV-002, ou de toute la conversation (`messageId` null). */
async function afficher(messageId: number | null, libelle: string) {
  await act(async () => racine.render(createElement(BoutonSignaler, { identifiant: "CLV-002", messageId, libelle })));
}

/** Geste de l'utilisateur, puis attente de la réponse (simulée) de la Server Function et du rendu qui suit. */
async function agir(geste: () => void) {
  await act(async () => {
    geste();
    await new Promise((fin) => setTimeout(fin, 0));
  });
}

/** Seul élément qui vérifie `condition`. */
function element(description: string, condition: (e: ElementSimule) => boolean) {
  const trouves = conteneur.chercher(condition);
  if (trouves.length !== 1) throw new Error(`${trouves.length} × ${description} : ${conteneur.textContent}`);
  return trouves[0];
}
const bouton = (texte: string) => element(`bouton « ${texte} »`, (e) => e.localName === "button" && e.textContent === texte);
const formulaire = () => element("formulaire", (e) => e.localName === "form");
const motif = () => element("motif", (e) => e.localName === "textarea" && e.name === "motif");
const caseBloquer = () => element("case « Bloquer aussi »", (e) => e.localName === "input" && e.name === "aussiBloquer");
/** Le formulaire de signalement tel qu'il serait envoyé maintenant. */
const champs = () => Object.fromEntries(new FormDataSimule(formulaire()));
/** Texte du message d'erreur affiché, ou null. */
const alerte = () => conteneur.chercher((e) => e.getAttribute("role") === "alert")[0]?.textContent ?? null;
/** Champs reçus par signalerAction à son n-ième appel (à partir de 0), avec l'identifiant lié par bind(). */
function envoi(n: number) {
  const [identifiant, , donnees] = vi.mocked(signalerAction).mock.calls[n];
  return { identifiant, champs: Object.fromEntries(donnees) };
}

// ---------- Tests ----------

describe("BoutonSignaler : refus de la Server Function", () => {
  it("motif manquant : la case « Bloquer aussi » reste cochée et part avec le signalement corrigé", async () => {
    await afficher(12, "Signaler");
    await agir(() => cliquer(bouton("Signaler")));
    await agir(() => basculerCase(caseBloquer()));
    expect(caseBloquer().checked).toBe(true);

    vi.mocked(signalerAction).mockResolvedValueOnce({ ok: false, message: "Indique le motif du signalement." });
    await agir(() => envoyerFormulaire(formulaire()));
    expect(envoi(0)).toEqual({ identifiant: "CLV-002", champs: { messageId: "12", motif: "", aussiBloquer: "on" } });
    expect(alerte()).toBe("Indique le motif du signalement.");
    // Le formulaire n'a pas été réinitialisé : la case n'est pas décochée sans prévenir.
    expect(caseBloquer().checked).toBe(true);

    await agir(() => saisir(motif(), "Insultes répétées"));
    vi.mocked(signalerAction).mockResolvedValueOnce({ ok: true });
    await agir(() => envoyerFormulaire(formulaire()));
    expect(signalerAction).toHaveBeenCalledTimes(2);
    expect(envoi(1)).toEqual({
      identifiant: "CLV-002",
      champs: { messageId: "12", motif: "Insultes répétées", aussiBloquer: "on" },
    });
    // Succès : le formulaire se replie sur le remerciement.
    expect(conteneur.chercher((e) => e.localName === "form")).toHaveLength(0);
    expect(conteneur.textContent).toContain("Merci : ton signalement a été transmis à l’équipe CLOVES.");
  });

  it("session expirée : motif et case gardés ; « Annuler » puis rouvrir repart d'un formulaire vide", async () => {
    await afficher(null, "Signaler la conversation");
    await agir(() => cliquer(bouton("Signaler la conversation")));
    await agir(() => saisir(motif(), "Propos déplacés"));
    await agir(() => basculerCase(caseBloquer()));

    const message = "Ta session a expiré : reconnecte-toi à ton espace CLOVES.";
    vi.mocked(signalerAction).mockResolvedValueOnce({ ok: false, message });
    await agir(() => envoyerFormulaire(formulaire()));
    expect(envoi(0).champs).toEqual({ messageId: "", motif: "Propos déplacés", aussiBloquer: "on" });
    expect(alerte()).toBe(message);
    expect(champs()).toEqual({ messageId: "", motif: "Propos déplacés", aussiBloquer: "on" });

    await agir(() => cliquer(bouton("Annuler")));
    expect(conteneur.chercher((e) => e.localName === "form")).toHaveLength(0);
    await agir(() => cliquer(bouton("Signaler la conversation")));
    expect(champs()).toEqual({ messageId: "", motif: "" });
    expect(alerte()).toBeNull();
  });
});
