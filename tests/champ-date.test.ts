import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installerDocument, saisir, type ElementSimule } from "./setup/document-simule";

// Champs de date en français (jj/mm/aaaa), montés avec le vrai React DOM (document simulé) : message d'erreur
// visible et lié au champ, remplissage automatique d'une date ISO, noms distincts des saisies date / heure.
const document = installerDocument(); // avant react-dom/client, qui cherche le DOM au chargement
const { createRoot } = await import("react-dom/client");
const { ChampDateFr, ChampDateHeureFr } = await import("@/app/admin/(gestion)/champ-date");

let racine: ReturnType<typeof createRoot>;
let conteneur: ElementSimule;

beforeEach(() => {
  conteneur = document.body.appendChild(document.createElement("div"));
  racine = createRoot(conteneur as unknown as HTMLElement);
});
afterEach(() => act(() => racine.unmount()));

const MESSAGE = "Date de naissance incomplète ou invalide : écris-la au format jj/mm/aaaa, par exemple 14/02/1995.";
const champ = (id: string) => conteneur.chercher((e) => e.getAttribute("id") === id)[0];
/** Valeur transmise (champ caché, AAAA-MM-JJ) : propriété posée par React DOM. */
const transmise = () => conteneur.chercher((e) => e.getAttribute("type") === "hidden" || e.type === "hidden")[0].value;

describe("ChampDateFr", () => {
  it("date qui n'existe pas : message visible sous le champ, lié par aria-describedby avec l'aide", async () => {
    await act(async () =>
      racine.render(
        createElement(ChampDateFr, { id: "naissance", name: "dateNaissance", valeur: null, aideId: "aide", messageInvalide: MESSAGE }),
      ),
    );
    expect(champ("naissance").getAttribute("aria-describedby")).toBe("aide");
    await act(async () => saisir(champ("naissance"), "31/02/1995"));
    expect(champ("naissance").getAttribute("aria-invalid")).toBe("true");
    expect(champ("naissance-erreur").textContent).toBe(MESSAGE);
    expect(champ("naissance").getAttribute("aria-describedby")).toBe("aide naissance-erreur");
    expect(champ("naissance").getAttribute("title")).toBeNull();
    expect(transmise()).toBe("");
    await act(async () => saisir(champ("naissance"), "14/02/1995"));
    expect(champ("naissance-erreur")).toBeUndefined();
    expect(transmise()).toBe("1995-02-14");
  });

  it("remplissage automatique au format ISO (autoComplete=\"bday\") : converti, pas lu chiffre à chiffre", async () => {
    await act(async () =>
      racine.render(createElement(ChampDateFr, { id: "naissance", name: "dateNaissance", valeur: null, autoComplete: "bday" })),
    );
    expect(champ("naissance").getAttribute("autocomplete")).toBe("bday");
    await act(async () => saisir(champ("naissance"), "1995-02-14"));
    expect(champ("naissance").value).toBe("14/02/1995");
    expect(transmise()).toBe("1995-02-14");
  });
});

describe("ChampDateHeureFr", () => {
  it("saisies date et heure nommées d'après l'étiquette du champ : distinctes d'un champ à l'autre", async () => {
    await act(async () =>
      racine.render(createElement(ChampDateHeureFr, { id: "ouverture", name: "selectionOuverteLe", valeur: null, libelle: "Ouverture de la sélection" })),
    );
    const etiquettes = conteneur
      .chercher((e) => e.localName === "input" && e.getAttribute("type") === "text")
      .map((e) => e.getAttribute("aria-label"));
    expect(etiquettes).toEqual(["Ouverture de la sélection — date (jj/mm/aaaa)", "Ouverture de la sélection — heure (hh:mm, 24 h)"]);
  });
});
