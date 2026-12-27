import { describe, expect, it } from "vitest";
import { masquerCoordonnees } from "@/lib/cloves/regles";

describe("masquerCoordonnees", () => {
  it("remplace chaque coordonnée et compte les masquages", () => {
    expect(masquerCoordonnees("Appelle-moi au 07 07 07 07 07 ou awa.kone@gmail.com")).toEqual({
      texte: "Appelle-moi au [coordonnée masquée] ou [coordonnée masquée]", masques: 2,
    });
  });

  it.each([
    "+225 07-07-07-07-07", "07.07.07.07.07", "0707070707", "07 07 07 07",
    // Espaces insécables (typographie française, numéro copié depuis les contacts du téléphone).
    "07 07 07 07 07", "07 07 07 07 07",
    "https://exemple.com/awa", "www.awa-kone.ci", "awa.ci", "wa.me/2250707070707",
    "@awa_k", "snap : kofi225", "insta: awa.k", "tiktok awa_225", "whatsapp 0707070707", "Facebook = awa.kone",
    "snap kofi225", "insta awa.k", "telegram 225awa", "tiktok 225_225",
    "CLANS-000123",
    // Déguisements : caractères invisibles, blancs ou ponctuation entre les chiffres, chiffres Unicode ou en
    // lettres, arobase et point écrits en toutes lettres, domaines hors des extensions courantes.
    "07\u200b07\u00ad07\u206007\u200b07", "07\n07\n07\n07\n07", "07  07\t07 07 07", "07 - 07 - 07 - 07 - 07",
    "07/07/07/07/07", "07_07_07_07_07", "07,07,07,07,07",
    "０７ ０７ ０７ ０７ ０７", "٠٧٠٧٠٧٠٧٠٧", "𝟎𝟕𝟎𝟕𝟎𝟕𝟎𝟕𝟎𝟕", "zéro sept zéro sept zéro sept zéro sept zéro sept",
    "bel_ange\u200b@\u200bgmail\u200b.com", "bel_ange arobase gmail point com", "bel_ange (at) gmail (dot) com",
    "belange[.]com", "linktr.ee/bel_ange", "is.gd/abc12", "belange.xyz",
    "IG : bel_ange", "Twitter : bel_ange", "@ bel_ange", "＠bel_ange", "CLANS 000123",
  ])("masque « %s » d'un seul tenant", (coordonnee) => {
    expect(masquerCoordonnees(`Mon contact : ${coordonnee} !`)).toEqual({ texte: "Mon contact : [coordonnée masquée] !", masques: 1 });
  });

  it("ne remplace que la coordonnée : le reste du texte reste tel qu'il a été écrit", () => {
    // Espace insécable gardé, espace sans chasse hors de la coordonnée gardée, ligature non convertie.
    expect(masquerCoordonnees("Bisous\u00a0! Écris à bel_ange (at) gmail (dot) com\u200b. Ma passion : l’ﬁtness.")).toEqual({
      texte: "Bisous\u00a0! Écris à [coordonnée masquée]\u200b. Ma passion : l’ﬁtness.",
      masques: 1,
    });
    expect(masquerCoordonnees("Signé Mari\u200bam, 07\u200b07 07 07 07.", { prenom: "Mariam", nom: "Traoré" })).toEqual({
      texte: "Signé [coordonnée masquée], [coordonnée masquée].",
      masques: 2,
    });
  });

  // Review Focus 3 : pas de faux positif sur une présentation ordinaire.
  it.each([
    "J’ai 2 enfants et 10 ans de salsa.",
    "Fan de TikTok et de danse.",
    "J’aime Facebook.",
    "Facebook me sert à garder le lien avec ma famille.",
    "Rendez-vous vers 18 h 30, budget 25 000 FCFA.",
    "Née en 1994, j’aime la mode et le cinéma.",
    // Un nombre ordinaire juste après le nom du réseau n'est pas un identifiant.
    "Accro à TikTok 2 heures par jour.",
    "Sur Facebook 10 ans déjà.",
    "Instagram 3 fois par semaine.",
    "Inscrite sur Facebook 2010.",
    "Fan de TikTok 2.0.",
    // Faux positifs à éviter depuis l'élargissement du masquage (séparateurs, domaines, chiffres en lettres).
    "M. Kouassi m’a fait découvrir la randonnée.",
    "M.Kone et Mme.Ba m’ont fait découvrir la lagune.",
    "Une balade de 2,5 km au bord de la lagune.",
    "Budget : 25 000 - 30 000 FCFA par sortie.",
    "Budget : 25\u00a0000 – 30\u00a0000 FCFA par sortie.",
    "Née le 12/03/1994, j’ai voyagé en 2019, 2021 et 2023.",
    "Saison 2023/2024 et 2024-2025 au club de danse.",
    "J’adore la danse.Je suis curieuse.",
    "Un, deux, trois : je compte jusqu’à neuf avant de plonger.",
    // Chiffres écrits avec la lettre O : tolérés (« O7 » se confond avec trop de mots et de sigles).
    "O7 O7 O7 O7 O7",
  ])("laisse intact « %s »", (texte) => expect(masquerCoordonnees(texte)).toEqual({ texte, masques: 0 }));

  // Review Focus 4 : le prénom et le nom, sans accents ni capitales, en mots entiers.
  it("masque le prénom et le nom de l'auteur", () => {
    const identite = { prenom: "Aïcha", nom: "Koné" };
    expect(masquerCoordonnees("Ici aicha, alias KONE.", identite)).toEqual({
      texte: "Ici [coordonnée masquée], alias [coordonnée masquée].", masques: 2,
    });
    expect(masquerCoordonnees("Une konéphile ? Non, j’aime la danse.", identite).masques).toBe(0);
    expect(masquerCoordonnees("Marie et Claire", { prenom: "Marie-Claire", nom: "Ba" }).masques).toBe(2);
    expect(masquerCoordonnees("Signé nguessan", { prenom: "Awa", nom: "N’Guessan" }).masques).toBe(1);
  });
});

describe("masquerCoordonnees dans les messages", () => {
  it.each(["07 07 07\n07 07", "07 07\r\n07 07 07", "0 7 0 7 0 7 0 7 0 7", "07.07.0707"])(
    "masque le numéro %j d'un seul tenant, même coupé par un retour à la ligne",
    (numero) => expect(masquerCoordonnees(`Note bien : ${numero} !`))
      .toEqual({ texte: "Note bien : [coordonnée masquée] !", masques: 1 }),
  );

  // Review Focus 3 : dates, heures et questions ordinaires d'une conversation.
  it.each([
    "On se voit le 13.02.2027 à 18h30 ?",
    "Le 13-02-2027 vers 18:30, ça te va ?",
    "Rendez-vous le 13/02/2027.",
    "Date : 2027-02-13",
    "Tu es sur Insta ?",
    "Tu as WhatsApp ? Moi je préfère parler ici.",
    "Snap ou insta, peu importe.",
    // Une simple date après le nom d'un réseau n'est pas un identifiant (vaut aussi pour la présentation).
    "Inscrite sur Facebook 12.03.2010.",
    "Live TikTok 13.02.2027 à 20h ?",
    "Sur Facebook : 12/03/2010",
    "Insta 2027-02-13",
  ])("laisse intact « %s »", (texte) => expect(masquerCoordonnees(texte)).toEqual({ texte, masques: 0 }));

  // Prolongée par un pseudo ou par un numéro, la date après le nom d'un réseau reste masquée.
  it.each([
    ["insta 13.02.2027abc", "[coordonnée masquée]abc"],
    ["insta 13.02.2027.kofi", "[coordonnée masquée].kofi"],
    ["whatsapp 07.07.2007 07", "[coordonnée masquée]"],
    ["insta +13.02.2027", "[coordonnée masquée]"],
  ])("masque « %s » (réseau suivi d'une date prolongée)", (texte, masque) =>
    expect(masquerCoordonnees(texte)).toEqual({ texte: masque, masques: 1 }));

  // La date est mise de côté avant la recherche des numéros : l'heure ou la date écrite à côté ne forme pas
  // un numéro avec elle.
  it.each([
    "On se voit le 13.02.2027 18.30 ?",
    "Le 13/02/2027 18:30, ça te va ?",
    "Samedi 13.02.2027, 18h30 ?",
    "Le 2027-02-13 18:30.",
    "Du 13.02.2027 - 14.02.2027.",
  ])("laisse intact « %s » (date suivie d'une heure ou d'une date)", (texte) =>
    expect(masquerCoordonnees(texte)).toEqual({ texte, masques: 0 }));

  // Collée à d'autres chiffres, directement ou par une ponctuation, ou précédée du « + » initial d'un numéro,
  // une date n'en est plus une.
  it.each(["05.06.2007.89", "07.13.02.2027", "13.02.20270", "113.02.2027", "+13.02.2027"])(
    "masque %j, numéro déguisé en date",
    (numero) => expect(masquerCoordonnees(`Note bien : ${numero} !`))
      .toEqual({ texte: "Note bien : [coordonnée masquée] !", masques: 1 }),
  );

  it("masque le numéro et garde la date et l'heure du même message", () => {
    expect(masquerCoordonnees("Mon numéro 0707070707, rdv le 13.02.2027 18:30")).toEqual({
      texte: "Mon numéro [coordonnée masquée], rdv le 13.02.2027 18:30", masques: 1,
    });
  });

  // La date mise de côté garde sa longueur dans le texte où l'on cherche : le numéro écrit après elle est masqué
  // à sa place, pas à côté.
  it("masque à sa place le numéro écrit après une date", () => {
    expect(masquerCoordonnees("Le 13.02.2027, appelle le 0707070707 !")).toEqual({
      texte: "Le 13.02.2027, appelle le [coordonnée masquée] !", masques: 1,
    });
  });

  it("compte chaque coordonnée et masque le prénom de l'expéditeur", () => {
    expect(masquerCoordonnees("C’est Yao ! 07 07 07 07 07 ou 05 05 05 05 05", { prenom: "Yao", nom: "Kouassi" }))
      .toEqual({ texte: "C’est [coordonnée masquée] ! [coordonnée masquée] ou [coordonnée masquée]", masques: 3 });
  });
});
