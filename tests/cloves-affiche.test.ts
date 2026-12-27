import { describe, expect, it } from "vitest";
import { horaireAffiche } from "@/components/cloves/affiche-cloves";

// Abidjan = UTC+0 toute l'année : les heures UTC sont les heures locales.
describe("horaireAffiche", () => {
  it("affiche la date sans zéro initial et la plage « 18h – minuit » quand la fin est à 23:59 le même jour", () => {
    expect(horaireAffiche(new Date("2027-02-13T18:00:00Z"), new Date("2027-02-13T23:59:00Z"))).toEqual({
      date: "13 février 2027",
      heure: "18h – minuit",
    });
  });

  it("garde les minutes quand elles ne sont pas rondes", () => {
    expect(horaireAffiche(new Date("2027-04-10T18:30:00Z"), new Date("2027-04-10T22:00:00Z")).heure).toBe(
      "18h30 – 22h",
    );
  });

  it("n'affiche que l'heure de début si la fin tombe un autre jour ou est absente", () => {
    expect(horaireAffiche(new Date("2027-04-10T18:00:00Z"), new Date("2027-04-15T23:59:00Z")).heure).toBe("18h");
    expect(horaireAffiche(new Date("2027-04-10T18:00:00Z"), null).heure).toBe("18h");
  });

  it("ignore une fin antérieure au début", () => {
    expect(horaireAffiche(new Date("2027-04-10T18:00:00Z"), new Date("2027-04-10T10:00:00Z")).heure).toBe("18h");
  });
});
