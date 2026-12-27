import { beforeEach, describe, expect, it, vi } from "vitest";

// Server Functions de /cloves/connexion : validation des saisies et messages, sans base (sessions simulées).
vi.mock("@/lib/cloves/sessions", () => ({
  envoyerCodeCloves: vi.fn(async () => ({ ok: true })),
  connexionCloves: vi.fn(async () => true),
}));

const { envoyerCodeCloves, connexionCloves } = await import("@/lib/cloves/sessions");
const { demanderCodeCloves, entrerEspaceCloves } = await import("@/app/cloves/connexion/actions");

beforeEach(() => {
  vi.mocked(envoyerCodeCloves).mockClear();
  vi.mocked(connexionCloves).mockClear();
});

describe("demanderCodeCloves", () => {
  it("normalise l'adresse et renvoie l'email masqué", async () => {
    expect(await demanderCodeCloves("  Awa@Example.com ")).toEqual({ ok: true, emailMasque: "a•••@example.com" });
    expect(envoyerCodeCloves).toHaveBeenCalledWith("awa@example.com");
  });

  it("adresse invalide : message CLOVES, rien n'est envoyé", async () => {
    expect(await demanderCodeCloves("pas-un-email")).toEqual({
      ok: false,
      message: "Indique l’adresse email utilisée pour ton inscription CLOVES.",
    });
    expect(envoyerCodeCloves).not.toHaveBeenCalled();
  });

  // Une adresse inconnue n'atteint jamais les limites anti-abus : transmettre leur message révélerait qu'une
  // adresse participe à CLOVES (deux demandes rapprochées suffiraient). Même réponse que l'adresse soit
  // inscrite ou non (plan, contraintes globales) : le code déjà envoyé reste valable.
  it("limite anti-abus : même réponse qu'un code envoyé, sans révéler l'inscription", async () => {
    vi.mocked(envoyerCodeCloves).mockResolvedValueOnce({ ok: false, message: "Trop de demandes. Réessaie dans une heure." });
    expect(await demanderCodeCloves("awa@example.com")).toEqual({ ok: true, emailMasque: "a•••@example.com" });
  });

  // Même raison : une adresse inconnue ne tente aucun envoi, une panne de la messagerie ne doit pas trahir
  // une adresse inscrite. La panne est journalisée pour l'équipe, aucune erreur n'est levée.
  it("envoi impossible (base, messagerie) : journalisé, même réponse, pas d'erreur levée", async () => {
    const journal = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(envoyerCodeCloves).mockRejectedValueOnce(new Error("SMTP indisponible"));
    expect(await demanderCodeCloves("awa@example.com")).toEqual({ ok: true, emailMasque: "a•••@example.com" });
    expect(journal).toHaveBeenCalledWith("CLOVES : envoi du code impossible", expect.any(Error));
    journal.mockRestore();
  });
});

describe("entrerEspaceCloves", () => {
  it("garde les seuls chiffres du code", async () => {
    expect(await entrerEspaceCloves("awa@example.com", "12 34 56")).toEqual({ ok: true });
    expect(connexionCloves).toHaveBeenCalledWith("awa@example.com", "123456");
  });

  it("normalise l'adresse avant l'essai", async () => {
    await entrerEspaceCloves(" Awa@Example.COM ", "123456");
    expect(connexionCloves).toHaveBeenCalledWith("awa@example.com", "123456");
  });

  it("code de moins de 6 chiffres : refusé sans essai", async () => {
    expect(await entrerEspaceCloves("awa@example.com", "123")).toEqual({ ok: false, message: "Le code contient 6 chiffres." });
    expect(connexionCloves).not.toHaveBeenCalled();
  });

  it("code faux ou expiré", async () => {
    vi.mocked(connexionCloves).mockResolvedValueOnce(false);
    expect(await entrerEspaceCloves("awa@example.com", "123456")).toEqual({
      ok: false,
      message: "Code incorrect ou expiré. Vérifie-le ou demande un nouveau code.",
    });
  });
});
