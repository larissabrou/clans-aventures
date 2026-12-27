import { createElement } from "react";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

// Dans Next.js, le composant client reçoit la Server Function sous forme de référence serveur : c'est elle
// qui donne au rendu serveur l'envoi sans JavaScript (POST vers l'action). Même référence ici, sans serveur.
vi.mock("@/app/cloves/inscription/actions", async () => {
  // @ts-expect-error -- client Flight compilé de Next.js, publié sans types.
  const { createServerReference } = await import("next/dist/compiled/react-server-dom-webpack/client.node");
  return {
    inscrireCloves: createServerReference("inscrireCloves", () => {
      throw new Error("Aucun appel au serveur dans ce test.");
    }),
  };
});

const { FormulaireInscriptionCloves } = await import("@/app/cloves/inscription/formulaire-inscription");

const edition = {
  titre: "Édition février 2027",
  dateRendezVous: "14/02/2027 à 19:00",
  ageMin: 25,
  ageMax: 45,
  reglement: "Respect et bienveillance.",
};

/** HTML du rendu serveur, celui que reçoit le navigateur avant l'hydratation. */
async function rendre(membre: { prenom: string; nom: string; email: string; telephone: string } | null) {
  const { prelude } = await prerender(createElement(FormulaireInscriptionCloves, { edition, membre }));
  return new Response(prelude).text();
}

/** Balise ouvrante du formulaire. */
const baliseForm = (html: string) => /<form[^>]*>/.exec(html)?.[0] ?? "";

describe("FormulaireInscriptionCloves", () => {
  it("sans JavaScript, part en POST vers la Server Function, jamais en GET avec les champs dans l'URL", async () => {
    const html = await rendre(null);
    const form = baliseForm(html);
    expect(form).toMatch(/method="POST"/i);
    expect(form).toMatch(/enctype="multipart\/form-data"/i);
    // Identifiant de l'action, que Next.js lit pour exécuter inscrireCloves.
    expect(html).toMatch(/<input type="hidden" name="\$ACTION_(REF|ID)_[^"]*"/);
    expect(html).toContain('name="prenom"');
  });

  it("formulaire d'un membre : signalé au serveur, sans champs d'identité", async () => {
    const html = await rendre({ prenom: "Yao", nom: "Kouassi", email: "yao@example.com", telephone: "0707070707" });
    expect(baliseForm(html)).toMatch(/method="POST"/i);
    expect(html).toContain('<input type="hidden" name="commeMembre" value="1"/>');
    expect(html).not.toContain('name="prenom"');
    expect(html).not.toContain('name="email"');
  });

  it("formulaire d'un non-membre : pas de marque de membre", async () => {
    expect(await rendre(null)).not.toContain('name="commeMembre"');
  });

  it("aides liées à leur champ (aria-describedby), date de naissance remplissable automatiquement", async () => {
    const html = await rendre(null);
    const champDate = /<input[^>]*id="dateNaissance"[^>]*>/.exec(html)?.[0] ?? "";
    expect(champDate).toContain('autoComplete="bday"');
    expect(champDate).toContain('aria-describedby="dateNaissance-aide"');
    expect(champDate).toContain('aria-invalid="false"');
    expect(html).toMatch(/<fieldset aria-describedby="genre-aide"/);
    expect(html).toMatch(/<fieldset aria-describedby="interets-aide"/);
    expect(html).toMatch(/<textarea[^>]*aria-describedby="presentation-aide"/);
    for (const id of ["dateNaissance-aide", "genre-aide", "interets-aide", "presentation-aide"]) {
      expect(html, id).toContain(`id="${id}"`);
    }
  });
});
