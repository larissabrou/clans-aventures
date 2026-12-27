import { Activity, act, createElement, type ActivityProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProfilAnonyme } from "@/lib/cloves/profils";
import { cliquer, installerDocument, type ElementSimule } from "./setup/document-simule";

// Cœurs de l'onglet Profils montés avec le vrai React DOM (document simulé), là où le rendu serveur des autres
// tests ne montre que l'état de départ : nouvelles données du serveur, page masquée par <Activity> et échecs
// d'envoi. La Server Function et le routeur sont simulés.
const routeur = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  useRouter: () => routeur,
}));
vi.mock("@/app/cloves/espace/actions", () => ({ basculerSelectionCloves: vi.fn() }));

const document = installerDocument(); // avant react-dom/client, qui cherche le DOM au chargement
const { createRoot } = await import("react-dom/client");
const { redirect } = await import("next/navigation");
const { basculerSelectionCloves } = await import("@/app/cloves/espace/actions");
const { ProfilsCloves } = await import("@/app/cloves/espace/profils/profils-cloves");

let racine: ReturnType<typeof createRoot>;
let conteneur: ElementSimule;

beforeEach(() => {
  vi.mocked(basculerSelectionCloves).mockReset();
  routeur.refresh.mockReset();
  conteneur = document.body.appendChild(document.createElement("div"));
  racine = createRoot(conteneur as unknown as HTMLElement);
});
afterEach(async () => {
  await act(async () => racine.unmount());
  document.body.removeChild(conteneur);
});

// ---------- Aides ----------

/** Profil anonyme CLV-00n, choisi ou non. */
const profil = (n: number, selectionne = false): ProfilAnonyme => ({
  identifiant: `CLV-00${n}`,
  age: 30,
  interets: [],
  presentation: null,
  selectionne,
});

/**
 * Rend l'onglet avec cette liste, comme la page après une réponse du serveur. Toujours sous le même
 * <Activity> : le composant n'est jamais remonté, il est masqué (`visible` faux) comme une page quittée.
 */
async function afficher(profils: ProfilAnonyme[], visible = true, selectionsMax = 5) {
  await act(async () =>
    racine.render(
      createElement(
        Activity,
        // Enfant en troisième argument (règle react/no-children-prop), que le type d'<Activity> attend en propriété.
        { mode: visible ? "visible" : "hidden" } as ActivityProps,
        createElement(ProfilsCloves, { profils, selectionsMax, modifiable: true }),
      ),
    ),
  );
}

/**
 * Clic sur un cœur, puis attente de la réponse (simulée) de la Server Function et du rendu qui suit. Une erreur
 * qui remonte jusqu'à la racine fait échouer act() : dans Next.js, l'écran d'erreur ou, pour une redirection,
 * la navigation du routeur.
 */
async function cliquerCoeur(bouton: ElementSimule) {
  await act(async () => {
    cliquer(bouton);
    await new Promise((fin) => setTimeout(fin, 0));
  });
}

/** Bouton cœur qui porte ce libellé (aria-label). */
function coeur(libelle: string) {
  const [bouton] = conteneur.chercher((e) => e.localName === "button" && e.getAttribute("aria-label") === libelle);
  if (!bouton) throw new Error(`Aucun cœur « ${libelle} » : ${conteneur.textContent}`);
  return bouton;
}
const actif = (bouton: ElementSimule) => !bouton.hasAttribute("disabled");
/** Texte du message d'erreur affiché, ou null. */
const alerte = () => conteneur.chercher((e) => e.getAttribute("role") === "alert")[0]?.textContent ?? null;

// ---------- Tests ----------

describe("ProfilsCloves : état suivi depuis le serveur", () => {
  it("profil choisi exclu entre deux visites : compteur et cœurs repartent de la nouvelle liste", async () => {
    const choisis = [1, 2, 3, 4, 5].map((n) => profil(n, true));
    await afficher([...choisis, profil(6)]);
    expect(conteneur.textContent).toContain("5 / 5 sélections");
    expect(conteneur.textContent).toContain("Retire un cœur pour en choisir un autre.");
    expect(actif(coeur("Choisir CLV-006"))).toBe(false);
    // Le cœur désactivé par la limite dit pourquoi (aria-describedby vers le texte de la limite).
    const [limite] = conteneur.chercher((e) => e.textContent === "Retire un cœur pour en choisir un autre.");
    expect(coeur("Choisir CLV-006").getAttribute("aria-describedby")).toBe(limite.getAttribute("id"));
    expect(coeur("Choisir CLV-001").getAttribute("aria-describedby")).toBeNull();

    // Page quittée puis retrouvée (onglet Accueil, puis Profils) : le serveur ne renvoie plus CLV-001.
    await afficher([...choisis, profil(6)], false);
    expect(coeur("Choisir CLV-006").masque).toBe(true); // masquée, pas démontée
    await afficher([...choisis.slice(1), profil(6)]);
    expect(coeur("Choisir CLV-006").masque).toBe(false);
    expect(conteneur.textContent).toContain("4 / 5 sélections");
    expect(conteneur.textContent).not.toContain("Retire un cœur");
    expect(actif(coeur("Choisir CLV-006"))).toBe(true);
    expect(conteneur.textContent).not.toContain("CLV-001");
  });

  it("cœur donné dans un autre onglet : affiché plein au retour, un clic le retire", async () => {
    await afficher([profil(1), profil(2)]);
    expect(coeur("Choisir CLV-001").getAttribute("aria-pressed")).toBe("false");

    await afficher([profil(1, true), profil(2)]);
    expect(coeur("Choisir CLV-001").getAttribute("aria-pressed")).toBe("true");
    expect(conteneur.textContent).toContain("1 / 5 sélections");

    vi.mocked(basculerSelectionCloves).mockResolvedValueOnce({ ok: true, selectionne: false, total: 0 });
    await cliquerCoeur(coeur("Choisir CLV-001"));
    expect(coeur("Choisir CLV-001").getAttribute("aria-pressed")).toBe("false");
    expect(conteneur.textContent).toContain("0 / 5 sélections");
  });

  it("même liste rendue de nouveau : les réponses de la Server Function sont gardées", async () => {
    const profils = [profil(1), profil(2)];
    await afficher(profils);
    vi.mocked(basculerSelectionCloves).mockResolvedValueOnce({ ok: true, selectionne: true, total: 1 });
    await cliquerCoeur(coeur("Choisir CLV-001"));
    expect(basculerSelectionCloves).toHaveBeenCalledWith("CLV-001");
    expect(coeur("Choisir CLV-001").getAttribute("aria-pressed")).toBe("true");

    // Rendu sans nouvelle réponse du serveur (même tableau), page masquée puis réaffichée : rien n'est perdu.
    await afficher(profils);
    await afficher(profils, false);
    await afficher(profils);
    expect(coeur("Choisir CLV-001").getAttribute("aria-pressed")).toBe("true");
    expect(conteneur.textContent).toContain("1 / 5 sélections");
  });
});

describe("ProfilsCloves : refus et échecs d'envoi", () => {
  it("refus : message affiché, liste relue ; effacé quand l'onglet est quitté", async () => {
    const profils = [profil(1), profil(2)];
    await afficher(profils);
    const message = "Limite atteinte (5 / 5) : retire un cœur pour en choisir un autre.";
    vi.mocked(basculerSelectionCloves).mockResolvedValueOnce({ ok: false, message });
    await cliquerCoeur(coeur("Choisir CLV-001"));
    expect(alerte()).toBe(message);
    expect(routeur.refresh).toHaveBeenCalledOnce(); // compteur et profils relus en base
    expect(coeur("Choisir CLV-001").getAttribute("aria-pressed")).toBe("false");

    // La liste relue arrive : le message reste affiché.
    await afficher([profil(1), profil(2)]);
    expect(alerte()).toBe(message);

    await afficher(profils, false);
    await afficher(profils);
    expect(alerte()).toBeNull();
  });

  it("coupure réseau pendant l'envoi : message dans la page, aucune erreur remontée", async () => {
    await afficher([profil(1), profil(2)]);
    vi.mocked(basculerSelectionCloves).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await cliquerCoeur(coeur("Choisir CLV-001")); // aucune erreur ne remonte
    expect(alerte()).toBe("Connexion impossible. Vérifie ton réseau et réessaie.");
    expect(routeur.refresh).not.toHaveBeenCalled();
    // Envoi terminé : les cœurs sont de nouveau actifs, on peut réessayer.
    expect(actif(coeur("Choisir CLV-001"))).toBe(true);
    expect(conteneur.textContent).toContain("0 / 5 sélections");
  });

  it("session expirée : la redirection de l'action est laissée au routeur de Next.js", async () => {
    let redirection: unknown;
    try {
      redirect("/cloves/connexion");
    } catch (erreur) {
      redirection = erreur;
    }
    await afficher([profil(1)]);
    vi.mocked(basculerSelectionCloves).mockRejectedValueOnce(redirection);
    await expect(cliquerCoeur(coeur("Choisir CLV-001"))).rejects.toBe(redirection);
    expect(conteneur.textContent).not.toContain("Connexion impossible");
  });
});
