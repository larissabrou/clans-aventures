// Document minimal pour monter de vrais composants clients avec react-dom/client dans Node, sans dépendance de
// plus. Il couvre ce que React DOM utilise pour créer, modifier et retirer des nœuds, poser des attributs,
// masquer un <Activity>, propager un clic jusqu'à la racine, et pour les formulaires : saisie, case à cocher,
// envoi (FormData lu sur le formulaire) et réinitialisation. Ce n'est pas un navigateur : pas de mise en page,
// pas de CSS, pas de focus, pas de validation. À installer avant d'importer react-dom/client, qui cherche le
// DOM au chargement.

type Ecouteur = { type: string; fonction: (evenement: EvenementSimule) => void; capture: boolean };

const HTML = "http://www.w3.org/1999/xhtml";

export class EvenementSimule {
  target: NoeudSimule | null = null;
  currentTarget: NoeudSimule | null = null;
  defaultPrevented = false;
  arrete = false;
  readonly timeStamp = Date.now();
  constructor(
    readonly type: string,
    readonly bubbles = true,
  ) {}
  preventDefault() {
    this.defaultPrevented = true;
  }
  stopPropagation() {
    this.arrete = true;
  }
}

export class NoeudSimule {
  parentNode: NoeudSimule | null = null;
  childNodes: NoeudSimule[] = [];
  private ecouteurs: Ecouteur[] = [];

  constructor(
    readonly nodeType: number,
    readonly nodeName: string,
    readonly ownerDocument: DocumentSimule | null,
  ) {}

  get firstChild(): NoeudSimule | null {
    return this.childNodes[0] ?? null;
  }
  get lastChild(): NoeudSimule | null {
    return this.childNodes.at(-1) ?? null;
  }
  get nextSibling(): NoeudSimule | null {
    const freres = this.parentNode?.childNodes ?? [];
    return freres[freres.indexOf(this) + 1] ?? null;
  }
  get nodeValue(): string | null {
    return null;
  }
  set nodeValue(_valeur: string | null) {}
  get textContent(): string {
    return this.childNodes.map((enfant) => enfant.textContent).join("");
  }
  set textContent(valeur: string | null) {
    for (const enfant of this.childNodes) enfant.parentNode = null;
    this.childNodes = [];
    if (valeur) this.appendChild(new TexteSimule(String(valeur), this.ownerDocument));
  }

  appendChild<T extends NoeudSimule>(noeud: T): T {
    return this.insertBefore(noeud, null);
  }
  insertBefore<T extends NoeudSimule>(noeud: T, reference: NoeudSimule | null): T {
    noeud.parentNode?.removeChild(noeud);
    const position = reference ? this.childNodes.indexOf(reference) : -1;
    if (position < 0) this.childNodes.push(noeud);
    else this.childNodes.splice(position, 0, noeud);
    noeud.parentNode = this;
    return noeud;
  }
  removeChild<T extends NoeudSimule>(noeud: T): T {
    const position = this.childNodes.indexOf(noeud);
    if (position >= 0) this.childNodes.splice(position, 1);
    noeud.parentNode = null;
    return noeud;
  }
  contains(noeud: NoeudSimule | null): boolean {
    for (let courant = noeud; courant; courant = courant.parentNode) if (courant === this) return true;
    return false;
  }
  getRootNode(): NoeudSimule {
    return this.cheminVersRacine().at(-1)!;
  }
  /** Ce nœud, puis ses ancêtres jusqu'à la racine. */
  cheminVersRacine(): NoeudSimule[] {
    return [this, ...(this.parentNode?.cheminVersRacine() ?? [])];
  }

  addEventListener(type: string, fonction: Ecouteur["fonction"], options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.ecouteurs.push({ type, fonction, capture });
  }
  removeEventListener(type: string, fonction: Ecouteur["fonction"], options?: boolean | { capture?: boolean }) {
    const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
    this.ecouteurs = this.ecouteurs.filter((e) => !(e.type === type && e.fonction === fonction && e.capture === capture));
  }
  /** Phase de capture de la racine vers la cible, puis remontée de la cible vers la racine (React écoute la racine). */
  dispatchEvent(evenement: EvenementSimule): boolean {
    const chemin = this.cheminVersRacine();
    evenement.target = this;
    const appeler = (noeud: NoeudSimule, capture: boolean) => {
      for (const ecouteur of [...noeud.ecouteurs]) {
        if (evenement.arrete || ecouteur.type !== evenement.type || ecouteur.capture !== capture) continue;
        evenement.currentTarget = noeud;
        ecouteur.fonction.call(noeud, evenement);
      }
    };
    for (const noeud of [...chemin].reverse()) appeler(noeud, true);
    if (evenement.bubbles) for (const noeud of chemin) appeler(noeud, false);
    return !evenement.defaultPrevented;
  }
}

export class TexteSimule extends NoeudSimule {
  constructor(
    public data: string,
    document: DocumentSimule | null,
  ) {
    super(3, "#text", document);
  }
  override get nodeValue(): string {
    return this.data;
  }
  override set nodeValue(valeur: string | null) {
    this.data = valeur ?? "";
  }
  override get textContent(): string {
    return this.data;
  }
  override set textContent(valeur: string | null) {
    this.data = valeur ?? "";
  }
}

export class ElementSimule extends NoeudSimule {
  readonly attributs = new Map<string, string>();
  // Valeur et état des champs de formulaire, que React DOM pose lui-même : simples propriétés, sans suivi.
  declare value?: string;
  declare defaultValue?: string;
  declare checked?: boolean;
  declare defaultChecked?: boolean;
  /** Seule `display` compte ici : <Activity mode="hidden"> masque ses nœuds par `display: none`. */
  readonly style: Record<string, unknown> & { setProperty(nom: string, valeur: string): void; removeProperty(nom: string): void } = {
    setProperty(nom, valeur) {
      this[nom] = valeur;
    },
    removeProperty(nom) {
      delete this[nom];
    },
  };

  constructor(
    readonly localName: string,
    readonly namespaceURI: string,
    document: DocumentSimule | null,
  ) {
    super(1, namespaceURI === HTML ? localName.toUpperCase() : localName, document);
  }
  get tagName() {
    return this.nodeName;
  }
  // `name` et `type` reflètent leur attribut, comme dans un navigateur : React DOM pose l'un ou l'autre selon
  // l'élément (propriété pour un <input>, attribut pour un <textarea>).
  get name() {
    return this.getAttribute("name") ?? "";
  }
  set name(valeur: string) {
    this.setAttribute("name", valeur);
  }
  get type() {
    return this.getAttribute("type") ?? "";
  }
  set type(valeur: string) {
    this.setAttribute("type", valeur);
  }
  setAttribute(nom: string, valeur: unknown) {
    this.attributs.set(nom.toLowerCase(), String(valeur));
  }
  getAttribute(nom: string) {
    return this.attributs.get(nom.toLowerCase()) ?? null;
  }
  hasAttribute(nom: string) {
    return this.attributs.has(nom.toLowerCase());
  }
  removeAttribute(nom: string) {
    this.attributs.delete(nom.toLowerCase());
  }
  /** Descendants (lui compris) qui vérifient `condition`, dans l'ordre du document. */
  chercher(condition: (element: ElementSimule) => boolean): ElementSimule[] {
    const trouves: ElementSimule[] = condition(this) ? [this] : [];
    for (const enfant of this.childNodes) if (enfant instanceof ElementSimule) trouves.push(...enfant.chercher(condition));
    return trouves;
  }
  /** Masqué par lui-même ou par un ancêtre (`display: none`). */
  get masque(): boolean {
    return this.cheminVersRacine().some((noeud) => noeud instanceof ElementSimule && noeud.style.display === "none");
  }
  /**
   * form.reset() : chaque champ reprend sa valeur par défaut, une case son état par défaut. React DOM l'appelle
   * après chaque action passée par la prop `action` du formulaire, réussie ou non.
   */
  reset() {
    for (const champ of this.chercher((e) => e !== this && CHAMPS.has(e.localName))) {
      if (estUneCase(champ)) champ.checked = Boolean(champ.defaultChecked);
      else champ.value = champ.defaultValue ?? "";
    }
  }
}

/** Éléments qui portent une valeur dans un formulaire (pas de <select> ici). */
const CHAMPS = new Set(["input", "textarea"]);
const estUneCase = (champ: ElementSimule) => champ.type === "checkbox" || champ.type === "radio";
/** Boutons : jamais envoyés, sauf celui qui a déclenché l'envoi. */
const BOUTONS = new Set(["submit", "button", "reset", "image"]);

/**
 * FormData qui sait lire un formulaire simulé (`new FormData(formulaire)`, comme React DOM et le code des
 * composants) : champs nommés et actifs, dans l'ordre du document, une case seulement si elle est cochée
 * (valeur « on » par défaut). Sans formulaire, c'est le FormData de Node.
 */
export class FormDataSimule extends FormData {
  constructor(formulaire?: unknown, envoyeur?: unknown) {
    super();
    if (!(formulaire instanceof ElementSimule)) return;
    for (const champ of formulaire.chercher((e) => CHAMPS.has(e.localName))) {
      if (!champ.name || champ.hasAttribute("disabled")) continue;
      if (champ.localName === "input" && BOUTONS.has(champ.type)) continue;
      if (estUneCase(champ)) {
        if (champ.checked) this.append(champ.name, champ.value ?? "on");
      } else {
        this.append(champ.name, champ.value ?? "");
      }
    }
    if (envoyeur instanceof ElementSimule && envoyeur.name) this.append(envoyeur.name, envoyeur.value ?? "");
  }
}

export class DocumentSimule extends NoeudSimule {
  readonly documentElement: ElementSimule;
  readonly head: ElementSimule;
  readonly body: ElementSimule;
  defaultView: unknown = null;
  /**
   * Présent pour React DOM, qui vérifie au chargement que l'évènement input existe (« oninput » in document) :
   * sinon il suit la saisie à la manière d'Internet Explorer 9 et n'entend plus `saisir`.
   */
  oninput = null;

  constructor() {
    super(9, "#document", null);
    this.documentElement = this.appendChild(this.createElement("html"));
    this.head = this.documentElement.appendChild(this.createElement("head"));
    this.body = this.documentElement.appendChild(this.createElement("body"));
  }
  get activeElement() {
    return this.body;
  }
  createElement(nom: string) {
    return new ElementSimule(nom.toLowerCase(), HTML, this);
  }
  createElementNS(espace: string, nom: string) {
    return new ElementSimule(nom, espace, this);
  }
  createTextNode(texte: string) {
    return new TexteSimule(texte, this);
  }
  createComment(texte: string) {
    return new TexteSimule(texte, this); // jamais lu ici : React ne crée de commentaires qu'à l'hydratation
  }
}

/** Installe `window`, `document` et un FormData qui lit les formulaires simulés, globaux ; renvoie le document. */
export function installerDocument(): DocumentSimule {
  const document = new DocumentSimule();
  const fenetre = {
    document,
    event: undefined,
    HTMLIFrameElement: class HTMLIFrameElement {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  };
  document.defaultView = fenetre;
  Object.assign(globalThis, { window: fenetre, document, FormData: FormDataSimule, IS_REACT_ACT_ENVIRONMENT: true });
  return document;
}

/** Clic de souris sur cet élément, propagé comme dans un navigateur. */
export function cliquer(element: ElementSimule) {
  element.dispatchEvent(new EvenementSimule("click"));
}

/** Clic sur une case à cocher : comme dans un navigateur, elle change d'état avant que le clic ne se propage. */
export function basculerCase(element: ElementSimule) {
  element.checked = !element.checked;
  cliquer(element);
}

/** Texte tapé dans un champ : sa nouvelle valeur, puis l'évènement input (onChange de React). */
export function saisir(element: ElementSimule, texte: string) {
  element.value = texte;
  element.dispatchEvent(new EvenementSimule("input"));
}

/** Envoi d'un formulaire (bouton d'envoi, touche Entrée) : l'évènement submit, propagé comme dans un navigateur. */
export function envoyerFormulaire(formulaire: ElementSimule) {
  formulaire.dispatchEvent(new EvenementSimule("submit"));
}
