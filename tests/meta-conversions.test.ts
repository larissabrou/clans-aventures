import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { donneesEvenementMeta, envoyerEvenementMeta, type EvenementMeta } from "@/lib/meta-conversions";
import { PIXEL_META_ID } from "@/lib/suivi";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

const achat: EvenementMeta = {
  nom: "Purchase",
  idEvenement: "paiement-CLANS-ADH-1",
  date: new Date("2026-11-23T10:00:00Z"),
  chemin: "/inscription",
  personne: { email: "  Awa@Example.COM ", telephone: "+225 07 00 00 00 00", prenom: "Awa", nom: "", idExterne: "membre-1" },
  montant: 2500,
  contenu: "Adhésion CLANS",
};

describe("donneesEvenementMeta", () => {
  it("normalise puis hache les coordonnées, et retire les champs vides", () => {
    const donnees = donneesEvenementMeta(achat);
    expect(donnees.user_data).toEqual({
      em: [sha256("awa@example.com")],
      ph: [sha256("2250700000000")],
      fn: [sha256("awa")],
      external_id: [sha256("membre-1")],
    });
    expect(JSON.stringify(donnees)).not.toContain("awa@example.com");
  });

  it("décrit l'événement : date en secondes, page du site, montant en francs CFA", () => {
    const donnees = donneesEvenementMeta(achat);
    expect(donnees).toMatchObject({
      event_name: "Purchase",
      event_id: "paiement-CLANS-ADH-1",
      event_time: Date.parse("2026-11-23T10:00:00Z") / 1000,
      action_source: "website",
      custom_data: { value: 2500, currency: "XOF", content_name: "Adhésion CLANS" },
    });
    expect(donnees.event_source_url).toMatch(/\/inscription$/);
  });

  it("n'ajoute pas de montant à une inscription", () => {
    const donnees = donneesEvenementMeta({ ...achat, nom: "CompleteRegistration", montant: undefined });
    // custom_data n'existe pas dans tous les cas du type renvoyé : toHaveProperty compare comme toEqual.
    expect(donnees).toHaveProperty("custom_data", { content_name: "Adhésion CLANS" });
  });

  it("CLOVES : seulement l'identifiant externe quand la personne n'a ni email, ni téléphone, ni nom", () => {
    const donnees = donneesEvenementMeta({ ...achat, personne: { idExterne: "participant-1" }, contenu: "Expérience CLANS" });
    expect(donnees.user_data).toEqual({ external_id: [sha256("participant-1")] });
  });
});

describe("envoyerEvenementMeta", () => {
  const fetchSimule = vi.fn();
  let erreurs: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchSimule);
    fetchSimule.mockReset();
    erreurs = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    erreurs.mockRestore();
  });

  it("n'envoie rien sans jeton", async () => {
    vi.stubEnv("META_CAPI_TOKEN", "");
    expect(await envoyerEvenementMeta(achat)).toBe(false);
    expect(fetchSimule).not.toHaveBeenCalled();
  });

  it("envoie au pixel du site avec le jeton et, s'il existe, le code de test", async () => {
    vi.stubEnv("META_CAPI_TOKEN", "jeton-secret");
    vi.stubEnv("META_TEST_EVENT_CODE", "TEST123");
    fetchSimule.mockResolvedValue(new Response('{"events_received":1}', { status: 200 }));

    expect(await envoyerEvenementMeta(achat)).toBe(true);
    const [url, options] = fetchSimule.mock.calls[0];
    expect(url).toBe(`https://graph.facebook.com/v23.0/${PIXEL_META_ID}/events`);
    const corps = JSON.parse(options.body);
    expect(corps).toMatchObject({ access_token: "jeton-secret", test_event_code: "TEST123" });
    expect(corps.data).toHaveLength(1);
    expect(corps.data[0].event_name).toBe("Purchase");
  });

  it("signale un refus de Meta sans jamais journaliser le jeton", async () => {
    vi.stubEnv("META_CAPI_TOKEN", "jeton-secret");
    fetchSimule.mockResolvedValue(new Response('{"error":{"message":"Invalid OAuth access token"}}', { status: 400 }));

    expect(await envoyerEvenementMeta(achat)).toBe(false);
    expect(erreurs).toHaveBeenCalled();
    expect(JSON.stringify(erreurs.mock.calls)).not.toContain("jeton-secret");
  });

  it("ne lève jamais d'erreur si Meta est injoignable", async () => {
    vi.stubEnv("META_CAPI_TOKEN", "jeton-secret");
    fetchSimule.mockRejectedValue(new Error("réseau indisponible"));
    await expect(envoyerEvenementMeta(achat)).resolves.toBe(false);
  });
});
