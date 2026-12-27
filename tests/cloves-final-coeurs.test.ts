import { Activity, act, createElement, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MatchAnonyme } from "@/lib/cloves/matchs";
import { cliquer, installerDocument, type ElementSimule } from "./setup/document-simule";

// Choix final de l'onglet Final monté avec le vrai React DOM (document simulé), là où le rendu serveur de
// cloves-final-action.test.ts ne montre que l'état de départ : clics, nouvelles données du serveur, page
// masquée par <Activity> et échecs d'envoi. La Server Function et le routeur sont simulés.
const routeur = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => routeur,
}));
vi.mock("@/app/cloves/espace/actions", () => ({ choisirFinalCloves: vi.fn() }));

const document = installerDocument(); // avant react-dom/client, qui cherche le DOM au chargement
const { createRoot } = await import("react-dom/client");
const { redirect } = await import("next/navigation");
const { choisirFinalCloves } = await import("@/app/cloves/espace/actions");
const { ChoixFinalCloves } = await import("@/app/cloves/espace/final/choix-final");

let racine: ReturnType<typeof createRoot>;
let conteneur: ElementSimule;

beforeEach(() => {
  vi.mocked(choisirFinalCloves).mockReset();
  routeur.refresh.mockReset();
  conteneur = document.body.appendChild(document.createElement("div"));
  racine = createRoot(conteneur as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => racine.unmount());
  document.body.removeChild(conteneur);
});

// ---------- Aides ----------

/** Match disponible CLV-00n. */
const match = (n: number): MatchAnonyme => ({
  identifiant: `CLV-00${n}`,
  age: 30,
  interets: [],
  presentation: null,
  bloque: false,
  nonLus: 0,
});
const SANS_CHOIX = "Tu n’as pas encore fait ton choix.";

/**
 * Rend le choix final avec ces options et ce choix, comme la page après une réponse du serveur. Toujours sous
 * le même <Activity> : le composant n'est jamais remonté, il est masqué (`visible` faux) comme une page quittée.
 */
async function afficher(options: MatchAnonyme[], choix: string | null = null, visible = true) {
  await act(async () =>
    racine.render(
      createElement(
        Activity,
        // Enfant en troisième argument (règle react/no-children-prop), que le type d'<Activity> attend en propriété.
        { mode: visible ? "visible" : "hidden" } as ActivityProps,
        createElement(ChoixFinalCloves, { options, choix }),
      ),
    ),
  );
}

/**
 * Clic sur un bouton, puis attente de la réponse (simulée) de la Server Function et du rendu qui suit. Une
 * erreur qui remonte jusqu'à la racine fait échouer act() : dans Next.js, l'écran d'erreur ou, pour une
 * redirection, la navigation du routeur.
 */
async function cliquerBouton(bouton: ElementSimule) {
  await act(async () => {
    cliquer(bouton);
    await new Promise((fin) => setTimeout(fin, 0));
  });
}

/** Bouton dont le texte est `libelle` (l'icône n'a pas de texte), ou une erreur s'il est absent. */
function bouton(libelle: string) {
  const [trouve] = conteneur.chercher((e) => e.localName === "button" && e.textContent === libelle);
  if (!trouve) throw new Error(`Aucun bouton « ${libelle} » : ${conteneur.textContent}`);
  return trouve;
}
/** Libellés de tous les boutons affichés, dans l'ordre. */
const boutons = () => conteneur.chercher((e) => e.localName === "button").map((e) => e.textContent);
const actif = (element: ElementSimule) => !element.hasAttribute("disabled");
/** État (actif ou non) de tous les boutons affichés, dans l'ordre. */
const boutonsActifs = () => conteneur.chercher((e) => e.localName === "button").map(actif);
/** aria-busy de la liste des options : « true » pendant qu'un choix part. */
const listeOccupee = () => conteneur.chercher((e) => e.localName === "ul")[0]?.getAttribute("aria-busy");
/** Carte (élément de la liste des options) du match `identifiant`. */
function carte(identifiant: string) {
  const [trouvee] = conteneur.chercher((e) => e.localName === "li" && e.textContent.startsWith(`${identifiant} · `));
  if (!trouvee) throw new Error(`Aucune carte ${identifiant} : ${conteneur.textContent}`);
  return trouvee;
}
/** Identifiants des cartes qui portent la pastille « Mon choix final ». */
const pastilles = () =>
  conteneur
    .chercher((e) => e.localName === "li" && /^CLV-\d{3} · /.test(e.textContent))
    .filter((e) => e.textContent.includes("Mon choix final"))
    .map((e) => e.textContent.slice(0, "CLV-000".length));
/** Texte du choix en cours (« Ton choix : … » ou « Tu n’as pas encore… »). */
const etatDuChoix = () => conteneur.chercher((e) => e.getAttribute("aria-live") === "polite")[0]?.textContent;
/** Texte du message d'erreur affiché, ou null. */
const alerte = () => conteneur.chercher((e) => e.getAttribute("role") === "alert")[0]?.textContent ?? null;

// ---------- Tests ----------

describe("ChoixFinalCloves : choix", () => {
  it("clic accepté : choix affiché, pastille sur la carte, « Choisir plutôt » pour les autres", async () => {
    await afficher([match(1), match(2)]);
    expect(etatDuChoix()).toBe(SANS_CHOIX);
    expect(boutons()).toEqual(["Choisir CLV-001", "Choisir CLV-002"]);

    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: true });
    await cliquerBouton(bouton("Choisir CLV-002"));
    expect(choisirFinalCloves).toHaveBeenCalledExactlyOnceWith("CLV-002");
    expect(etatDuChoix()).toBe("Ton choix : CLV-002");
    expect(pastilles()).toEqual(["CLV-002"]);
    expect(carte("CLV-002").chercher((e) => e.localName === "button")).toEqual([]);
    expect(boutons()).toEqual(["Choisir plutôt CLV-001"]);
    expect(alerte()).toBeNull();
    expect(routeur.refresh).not.toHaveBeenCalled();

    // Changement d'avis : la pastille passe sur l'autre carte.
    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: true });
    await cliquerBouton(bouton("Choisir plutôt CLV-001"));
    expect(choisirFinalCloves).toHaveBeenLastCalledWith("CLV-001");
    expect(etatDuChoix()).toBe("Ton choix : CLV-001");
    expect(pastilles()).toEqual(["CLV-001"]);
    expect(boutons()).toEqual(["Choisir plutôt CLV-002"]);
  });

  it("pendant l'envoi : tous les boutons inactifs ; de nouveau actifs à la réponse", async () => {
    await afficher([match(1), match(2), match(3)]);
    let repondre!: (resultat: { ok: true }) => void;
    vi.mocked(choisirFinalCloves).mockReturnValueOnce(new Promise((fin) => (repondre = fin)));
    await cliquerBouton(bouton("Choisir CLV-001")); // réponse pas encore arrivée
    expect(boutons()).toEqual(["Choisir CLV-001", "Choisir CLV-002", "Choisir CLV-003"]);
    expect(boutonsActifs()).toEqual([false, false, false]);
    expect(listeOccupee()).toBe("true");
    expect(etatDuChoix()).toBe(SANS_CHOIX);

    // Un second clic pendant l'envoi ne part pas (bouton inactif, React ignore le clic).
    await cliquerBouton(bouton("Choisir CLV-002"));
    expect(choisirFinalCloves).toHaveBeenCalledOnce();

    await act(async () => repondre({ ok: true }));
    expect(etatDuChoix()).toBe("Ton choix : CLV-001");
    expect(boutons()).toEqual(["Choisir plutôt CLV-002", "Choisir plutôt CLV-003"]);
    expect(boutonsActifs()).toEqual([true, true]);
    expect(listeOccupee()).toBe("false");
  });
});

describe("ChoixFinalCloves : état suivi depuis le serveur", () => {
  it("nouvelles options sans choix après un choix local : le choix repart de la base", async () => {
    await afficher([match(1), match(2)]);
    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: true });
    await cliquerBouton(bouton("Choisir CLV-002"));
    expect(etatDuChoix()).toBe("Ton choix : CLV-002");

    // Page quittée puis retrouvée : le serveur renvoie un nouveau tableau, sans choix (CLV-002 bloqué entre-temps).
    await afficher([match(1), match(2)], null, false);
    await afficher([match(1)], null);
    expect(etatDuChoix()).toBe(SANS_CHOIX);
    expect(pastilles()).toEqual([]);
    expect(boutons()).toEqual(["Choisir CLV-001"]);
    expect(conteneur.textContent).not.toContain("CLV-002");
  });

  it("choix fait dans un autre onglet : affiché au retour", async () => {
    await afficher([match(1), match(2)]);
    await afficher([match(1), match(2)], "CLV-001");
    expect(etatDuChoix()).toBe("Ton choix : CLV-001");
    expect(pastilles()).toEqual(["CLV-001"]);
    expect(boutons()).toEqual(["Choisir plutôt CLV-002"]);
  });

  it("même tableau rendu de nouveau : le choix renvoyé par la Server Function est gardé", async () => {
    const options = [match(1), match(2)];
    await afficher(options);
    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: true });
    await cliquerBouton(bouton("Choisir CLV-001"));

    // Rendu sans nouvelle réponse du serveur (même tableau), page masquée puis réaffichée : rien n'est perdu.
    await afficher(options);
    await afficher(options, null, false);
    await afficher(options);
    expect(etatDuChoix()).toBe("Ton choix : CLV-001");
    expect(pastilles()).toEqual(["CLV-001"]);
  });
});

describe("ChoixFinalCloves : refus et échecs d'envoi", () => {
  it("refus : message affiché, options relues ; effacé quand l'onglet est quitté", async () => {
    const options = [match(1), match(2)];
    await afficher(options);
    const message = "Ce match n’est plus disponible pour le choix final.";
    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: false, message });
    await cliquerBouton(bouton("Choisir CLV-002"));
    expect(alerte()).toBe(message);
    expect(routeur.refresh).toHaveBeenCalledOnce(); // options et choix relus en base
    expect(etatDuChoix()).toBe(SANS_CHOIX);
    expect(pastilles()).toEqual([]);

    // Les options relues arrivent (CLV-002 n'y est plus) : le message reste affiché.
    await afficher([match(1)]);
    expect(alerte()).toBe(message);

    // Onglet quitté puis retrouvé : l'ancien refus ne s'affiche plus.
    await afficher([match(1)], null, false);
    expect(alerte()).toBeNull();
    await afficher([match(1)]);
    expect(alerte()).toBeNull();
  });

  it("nouveau clic : l'ancien refus est effacé", async () => {
    await afficher([match(1), match(2)]);
    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: false, message: "Le choix final est fermé." });
    await cliquerBouton(bouton("Choisir CLV-002"));
    expect(alerte()).toBe("Le choix final est fermé.");

    vi.mocked(choisirFinalCloves).mockResolvedValueOnce({ ok: true });
    await cliquerBouton(bouton("Choisir CLV-001"));
    expect(alerte()).toBeNull();
    expect(etatDuChoix()).toBe("Ton choix : CLV-001");
  });

  it("coupure réseau pendant l'envoi : message dans la page, aucune erreur remontée", async () => {
    await afficher([match(1), match(2)]);
    vi.mocked(choisirFinalCloves).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await cliquerBouton(bouton("Choisir CLV-001")); // aucune erreur ne remonte
    expect(alerte()).toBe("Connexion impossible. Vérifie ton réseau et réessaie.");
    expect(routeur.refresh).not.toHaveBeenCalled();
    // Envoi terminé : les boutons sont de nouveau actifs, on peut réessayer ; le choix n'a pas changé.
    expect(actif(bouton("Choisir CLV-001"))).toBe(true);
    expect(etatDuChoix()).toBe(SANS_CHOIX);
  });

  it("session expirée : la redirection de l'action est laissée au routeur de Next.js", async () => {
    let redirection: unknown;
    try {
      redirect("/cloves/connexion");
    } catch (erreur) {
      redirection = erreur;
    }
    await afficher([match(1)]);
    vi.mocked(choisirFinalCloves).mockRejectedValueOnce(redirection);
    await expect(cliquerBouton(bouton("Choisir CLV-001"))).rejects.toBe(redirection);
    expect(conteneur.textContent).not.toContain("Connexion impossible");
  });
});
