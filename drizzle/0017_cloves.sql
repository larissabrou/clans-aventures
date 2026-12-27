CREATE TYPE "public"."genre_cloves" AS ENUM('femme', 'homme');--> statement-breakpoint
CREATE TYPE "public"."statut_edition_cloves" AS ENUM('brouillon', 'publiee', 'archivee');--> statement-breakpoint
CREATE TYPE "public"."statut_participant_cloves" AS ENUM('en_attente', 'refuse', 'valide', 'confirme', 'exclu', 'annule');--> statement-breakpoint
CREATE TABLE "cloves_blocages" (
	"id" serial PRIMARY KEY NOT NULL,
	"edition_id" integer NOT NULL,
	"auteur_id" uuid NOT NULL,
	"cible_id" uuid NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_choix_finaux" (
	"participant_id" uuid PRIMARY KEY NOT NULL,
	"edition_id" integer NOT NULL,
	"cible_id" uuid NOT NULL,
	"modifie_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_duos" (
	"id" serial PRIMARY KEY NOT NULL,
	"edition_id" integer NOT NULL,
	"femme_id" uuid NOT NULL,
	"homme_id" uuid NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_editions" (
	"id" serial PRIMARY KEY NOT NULL,
	"titre" text NOT NULL,
	"accroche" text NOT NULL,
	"description" text,
	"rendez_vous_le" timestamp with time zone NOT NULL,
	"fin_le" timestamp with time zone,
	"lieu" text,
	"places_femmes" integer DEFAULT 20 NOT NULL,
	"places_hommes" integer DEFAULT 20 NOT NULL,
	"age_min" integer DEFAULT 25 NOT NULL,
	"age_max" integer DEFAULT 45 NOT NULL,
	"prix_membre" integer NOT NULL,
	"prix_non_membre" integer NOT NULL,
	"reglement" text NOT NULL,
	"selections_max" integer DEFAULT 5 NOT NULL,
	"inscriptions_fermees_le" timestamp with time zone NOT NULL,
	"selection_ouverte_le" timestamp with time zone NOT NULL,
	"matchs_reveles_le" timestamp with time zone NOT NULL,
	"choix_final_ouvert_le" timestamp with time zone NOT NULL,
	"choix_final_ferme_le" timestamp with time zone NOT NULL,
	"statut" "statut_edition_cloves" DEFAULT 'brouillon' NOT NULL,
	"statistiques_figees" jsonb,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL,
	"modifie_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_exclusions" (
	"id" serial PRIMARY KEY NOT NULL,
	"edition_id" integer,
	"email" text NOT NULL,
	"telephone" text NOT NULL,
	"motif" text NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_messages" (
	"id" serial PRIMARY KEY NOT NULL,
	"edition_id" integer NOT NULL,
	"expediteur_id" uuid NOT NULL,
	"destinataire_id" uuid NOT NULL,
	"contenu" text NOT NULL,
	"lu" boolean DEFAULT false NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_paiements" (
	"reference" text PRIMARY KEY NOT NULL,
	"participant_id" uuid NOT NULL,
	"edition_id" integer NOT NULL,
	"montant" integer NOT NULL,
	"tarif" text NOT NULL,
	"devise" text NOT NULL,
	"operateur" text NOT NULL,
	"pays" text NOT NULL,
	"telephone_debite" text NOT NULL,
	"statut" "statut_paiement" DEFAULT 'en_attente' NOT NULL,
	"derniere_reponse" jsonb,
	"a_rembourser" boolean DEFAULT false NOT NULL,
	"motif_remboursement" text,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL,
	"confirme_le" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "cloves_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"edition_id" integer NOT NULL,
	"membre_id" uuid,
	"prenom" text NOT NULL,
	"nom" text NOT NULL,
	"email" text NOT NULL,
	"telephone" text NOT NULL,
	"date_naissance" date,
	"genre" "genre_cloves" NOT NULL,
	"interets" text[] DEFAULT '{}' NOT NULL,
	"presentation" text,
	"statut" "statut_participant_cloves" DEFAULT 'en_attente' NOT NULL,
	"identifiant" text,
	"motif_refus" text,
	"motif_exclusion" text,
	"masquages" integer DEFAULT 0 NOT NULL,
	"reglement_accepte_le" timestamp with time zone NOT NULL,
	"valide_le" timestamp with time zone,
	"confirme_le" timestamp with time zone,
	"exclure_le" timestamp with time zone,
	"annule_le" timestamp with time zone,
	"dernier_email_message_le" timestamp with time zone,
	"purge_le" timestamp with time zone,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_selections" (
	"id" serial PRIMARY KEY NOT NULL,
	"edition_id" integer NOT NULL,
	"auteur_id" uuid NOT NULL,
	"cible_id" uuid NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"expire_le" timestamp with time zone NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "cloves_signalements" (
	"id" serial PRIMARY KEY NOT NULL,
	"edition_id" integer NOT NULL,
	"message_id" integer,
	"auteur_id" uuid NOT NULL,
	"cible_id" uuid NOT NULL,
	"motif" text NOT NULL,
	"cree_le" timestamp with time zone DEFAULT now() NOT NULL,
	"traite_le" timestamp with time zone,
	"decision" text
);
--> statement-breakpoint
CREATE TABLE "cloves_taches_faites" (
	"edition_id" integer NOT NULL,
	"cle" text NOT NULL,
	"faite_le" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cloves_taches_faites_edition_id_cle_pk" PRIMARY KEY("edition_id","cle")
);
--> statement-breakpoint
CREATE TABLE "images_editions_cloves" (
	"edition_id" integer PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"donnees" "bytea" NOT NULL,
	"taille" integer NOT NULL,
	"modifie_le" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cloves_blocages" ADD CONSTRAINT "cloves_blocages_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_blocages" ADD CONSTRAINT "cloves_blocages_auteur_id_cloves_participants_id_fk" FOREIGN KEY ("auteur_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_blocages" ADD CONSTRAINT "cloves_blocages_cible_id_cloves_participants_id_fk" FOREIGN KEY ("cible_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_choix_finaux" ADD CONSTRAINT "cloves_choix_finaux_participant_id_cloves_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_choix_finaux" ADD CONSTRAINT "cloves_choix_finaux_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_choix_finaux" ADD CONSTRAINT "cloves_choix_finaux_cible_id_cloves_participants_id_fk" FOREIGN KEY ("cible_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_duos" ADD CONSTRAINT "cloves_duos_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_duos" ADD CONSTRAINT "cloves_duos_femme_id_cloves_participants_id_fk" FOREIGN KEY ("femme_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_duos" ADD CONSTRAINT "cloves_duos_homme_id_cloves_participants_id_fk" FOREIGN KEY ("homme_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_exclusions" ADD CONSTRAINT "cloves_exclusions_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_messages" ADD CONSTRAINT "cloves_messages_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_messages" ADD CONSTRAINT "cloves_messages_expediteur_id_cloves_participants_id_fk" FOREIGN KEY ("expediteur_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_messages" ADD CONSTRAINT "cloves_messages_destinataire_id_cloves_participants_id_fk" FOREIGN KEY ("destinataire_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_paiements" ADD CONSTRAINT "cloves_paiements_participant_id_cloves_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_paiements" ADD CONSTRAINT "cloves_paiements_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_participants" ADD CONSTRAINT "cloves_participants_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_participants" ADD CONSTRAINT "cloves_participants_membre_id_membres_id_fk" FOREIGN KEY ("membre_id") REFERENCES "public"."membres"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_selections" ADD CONSTRAINT "cloves_selections_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_selections" ADD CONSTRAINT "cloves_selections_auteur_id_cloves_participants_id_fk" FOREIGN KEY ("auteur_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_selections" ADD CONSTRAINT "cloves_selections_cible_id_cloves_participants_id_fk" FOREIGN KEY ("cible_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_signalements" ADD CONSTRAINT "cloves_signalements_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_signalements" ADD CONSTRAINT "cloves_signalements_message_id_cloves_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."cloves_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_signalements" ADD CONSTRAINT "cloves_signalements_auteur_id_cloves_participants_id_fk" FOREIGN KEY ("auteur_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_signalements" ADD CONSTRAINT "cloves_signalements_cible_id_cloves_participants_id_fk" FOREIGN KEY ("cible_id") REFERENCES "public"."cloves_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cloves_taches_faites" ADD CONSTRAINT "cloves_taches_faites_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "images_editions_cloves" ADD CONSTRAINT "images_editions_cloves_edition_id_cloves_editions_id_fk" FOREIGN KEY ("edition_id") REFERENCES "public"."cloves_editions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cloves_blocages_paire_idx" ON "cloves_blocages" USING btree ("auteur_id","cible_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cloves_duos_femme_idx" ON "cloves_duos" USING btree ("femme_id");--> statement-breakpoint
CREATE UNIQUE INDEX "cloves_duos_homme_idx" ON "cloves_duos" USING btree ("homme_id");--> statement-breakpoint
CREATE INDEX "cloves_messages_conversation_idx" ON "cloves_messages" USING btree ("expediteur_id","destinataire_id","cree_le");--> statement-breakpoint
CREATE INDEX "cloves_paiements_edition_idx" ON "cloves_paiements" USING btree ("edition_id","statut");--> statement-breakpoint
CREATE UNIQUE INDEX "cloves_participants_identifiant_idx" ON "cloves_participants" USING btree ("edition_id","identifiant");--> statement-breakpoint
CREATE INDEX "cloves_participants_statut_idx" ON "cloves_participants" USING btree ("edition_id","statut");--> statement-breakpoint
CREATE INDEX "cloves_participants_email_idx" ON "cloves_participants" USING btree ("email");--> statement-breakpoint
CREATE UNIQUE INDEX "cloves_selections_paire_idx" ON "cloves_selections" USING btree ("auteur_id","cible_id");--> statement-breakpoint
CREATE INDEX "cloves_sessions_email_idx" ON "cloves_sessions" USING btree ("email");