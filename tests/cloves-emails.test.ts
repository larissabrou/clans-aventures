import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/email", () => ({ envoyerEmail: vi.fn() }));
const { envoyerEmail } = await import("@/lib/email");
const { envoyerNotification } = await import("@/lib/notifications");
const envoi = () => vi.mocked(envoyerEmail).mock.calls[0][0];
const personne = { email: "awa@example.com", prenom: "Awa", titre: "Édition février 2027" };
beforeEach(() => vi.mocked(envoyerEmail).mockReset());

describe("emails CLOVES", () => {
  it("inscription reçue", async () => {
    await envoyerNotification({ modele: "cloves-inscription", ...personne });
    expect(envoi()).toMatchObject({ a: "awa@example.com", sujet: "CLOVES : ta demande d’inscription est bien reçue" });
    expect(envoi().html).toContain("Édition février 2027");
  });
  it("profil validé : bouton « Régler ma participation » vers l'espace CLOVES", async () => {
    await envoyerNotification({ modele: "cloves-valide", ...personne });
    expect(envoi().sujet).toBe("Ton profil CLOVES est validé");
    expect(envoi().html).toContain("Régler ma participation");
    expect(envoi().texte).toMatch(/Régler ma participation : https?:\/\/\S+\/cloves\/espace/);
    expect(envoi().texte).toContain("un code à 6 chiffres t’y est envoyé");
  });
  it("profil validé : la date limite du paiement et ce qui arrive après", async () => {
    await envoyerNotification({ modele: "cloves-valide", ...personne, dateLimite: "18 janvier 2027 — 09:00" });
    expect(envoi().texte).toContain(
      "À régler avant le 18 janvier 2027 — 09:00 : passé cette date, l’inscription est annulée.",
    );
  });
  it("non retenue : motif échappé s'il existe, absent sinon", async () => {
    await envoyerNotification({ modele: "cloves-refuse", ...personne, motif: "<b>Profil incomplet</b>" });
    expect(envoi().sujet).toBe("Ton inscription à CLOVES n’a pas été retenue");
    expect(envoi().html).toContain("&#60;b&#62;Profil incomplet");
    vi.mocked(envoyerEmail).mockReset();
    await envoyerNotification({ modele: "cloves-refuse", ...personne, motif: null });
    expect(envoi().html).not.toContain("Motif");
  });
  it("code de connexion à l'espace CLOVES : le code, valable 10 minutes, sans bouton", async () => {
    await envoyerNotification({ modele: "cloves-code", email: "awa@example.com", code: "042137" });
    expect(envoi()).toMatchObject({ a: "awa@example.com", sujet: "Ton code CLOVES" });
    expect(envoi().texte).toContain("Voici ton code pour ouvrir ton espace CLOVES :");
    expect(envoi().texte).toContain("042137");
    expect(envoi().texte).toContain("Il est valable 10 minutes.");
    expect(envoi().html).not.toContain("<a href");
  });
  // Revue UX : chaque bouton mène à l'onglet concerné, par la connexion CLOVES (?suite=) qui y mène directement
  // une personne connectée et y ramène les autres après leur code.
  it.each([
    ["selection", "CLOVES : la sélection des profils est ouverte", "Découvrir les profils", "/cloves/espace/profils"],
    ["matchs", "CLOVES : les matchs sont révélés", "Voir mes matchs", "/cloves/espace/matchs"],
    ["choix_final", "CLOVES : le choix final est ouvert", "Faire mon choix final", "/cloves/espace/final"],
  ] as const)("e-mail de phase %s : sujet, date limite, bouton vers l'onglet", async (etape, sujet, bouton, chemin) => {
    await envoyerNotification({ modele: "cloves-phase", ...personne, etape, dateLimite: "04 février 2027 — 00:00" });
    expect(envoi().sujet).toBe(sujet);
    expect(envoi().html).toContain("04 février 2027 — 00:00");
    expect(envoi().texte).toMatch(new RegExp(`${bouton} : https?://\\S+/cloves/connexion\\?suite=${chemin}$`));
  });
  it("e-mail de phase : prénom, titre et date échappés, « Bonjour {prénom}, » en premier", async () => {
    await envoyerNotification({
      modele: "cloves-phase",
      email: "awa@example.com",
      prenom: "<Awa>",
      titre: "<b>T</b> & 'Co'",
      etape: "selection",
      dateLimite: "<i>04</i>",
    });
    for (const brut of ["<Awa>", "<b>T", "<i>04"]) expect(envoi().html).not.toContain(brut);
    expect(envoi().html).toContain("Bonjour &#60;Awa&#62;,");
    expect(envoi().html).toContain("CLOVES · &#60;b&#62;T&#60;/b&#62; &#38; &#39;Co&#39;");
    expect(envoi().html).toContain("&#60;i&#62;04&#60;/i&#62;");
    expect(envoi().texte.startsWith("Bonjour <Awa>,")).toBe(true);
  });
  it("nouveau message : identifiant de l'expéditeur et bouton vers l'espace", async () => {
    await envoyerNotification({ modele: "cloves-message", ...personne, expediteur: "CLV-027" });
    expect(envoi().sujet).toBe("CLOVES : tu as un nouveau message");
    expect(envoi().html).toContain("CLV-027");
    // Directement la conversation avec l'expéditeur, par la connexion CLOVES (?suite=).
    expect(envoi().texte).toMatch(/Lire mes messages : https?:\/\/\S+\/cloves\/connexion\?suite=\/cloves\/espace\/matchs\/CLV-027$/);
  });
});

describe("e-mails CLOVES de fin d'aventure", () => {
  const date = "13 février 2027 — 18:00";
  it("résultat : duo", async () => {
    await envoyerNotification({ modele: "cloves-resultat", ...personne, duo: true, date });
    expect(envoi().sujet).toBe("CLOVES : vous vous êtes choisis mutuellement");
    expect(envoi().html).toContain(date);
    expect(envoi().texte).toMatch(/Voir mon résultat : https?:\/\/\S+\/cloves\/connexion\?suite=\/cloves\/espace\/final$/);
  });
  it("résultat : sans duo, message bienveillant et rendez-vous pour tous", async () => {
    await envoyerNotification({ modele: "cloves-resultat", ...personne, duo: false, date });
    expect(envoi().sujet).toBe("CLOVES : le résultat de ton choix final");
    expect(envoi().texte).toContain(`Tous les participants se retrouvent au rendez-vous du ${date}`);
    expect(envoi().texte).not.toContain("mutuellement");
  });
  it("rappel la veille : date, heure et lieu échappé ; sans lieu, pas de ligne « Lieu »", async () => {
    await envoyerNotification({ modele: "cloves-rappel", ...personne, date, lieu: "Cocody <Riviera>" });
    expect(envoi().sujet).toBe("CLOVES : rendez-vous demain !");
    expect(envoi().html).toContain(date);
    expect(envoi().html).toContain("Cocody &#60;Riviera&#62;");
    vi.mocked(envoyerEmail).mockReset();
    await envoyerNotification({ modele: "cloves-rappel", ...personne, date, lieu: null });
    expect(envoi().html).not.toContain("Lieu");
  });
});
