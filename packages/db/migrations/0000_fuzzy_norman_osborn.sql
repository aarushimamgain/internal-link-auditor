CREATE TYPE "public"."canonicalisation_policy" AS ENUM('P0', 'P1', 'P2', 'P3', 'P4', 'P5');--> statement-breakpoint
CREATE TYPE "public"."crawl_status" AS ENUM('pending', 'running', 'completed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."discovery_channel" AS ENUM('link_graph', 'xml_sitemap', 'robots_sitemap', 'html_sitemap', 'rss_atom', 'llms_txt');--> statement-breakpoint
CREATE TYPE "public"."dom_context" AS ENUM('nav', 'header', 'footer', 'main', 'aside', 'unknown');--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "analysis_runs" (
	"id" serial PRIMARY KEY NOT NULL,
	"crawl_id" integer NOT NULL,
	"policy_id" "canonicalisation_policy" NOT NULL,
	"boilerplate_stripped" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "canonical_maps" (
	"id" serial PRIMARY KEY NOT NULL,
	"crawl_id" integer NOT NULL,
	"policy_id" "canonicalisation_policy" NOT NULL,
	"url_raw" text NOT NULL,
	"url_canonical" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "crawls" (
	"id" serial PRIMARY KEY NOT NULL,
	"site_id" integer NOT NULL,
	"status" "crawl_status" DEFAULT 'pending' NOT NULL,
	"config" jsonb NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "discovery_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"crawl_id" integer NOT NULL,
	"url_raw" text NOT NULL,
	"channel" "discovery_channel" NOT NULL,
	"discovered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "fix_recommendations" (
	"id" serial PRIMARY KEY NOT NULL,
	"analysis_run_id" integer NOT NULL,
	"target" text NOT NULL,
	"donor" text NOT NULL,
	"delta_pr" real NOT NULL,
	"importance" real NOT NULL,
	"confidence" real NOT NULL,
	"effort" real NOT NULL,
	"priority" real NOT NULL,
	"rank" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "link_observations" (
	"id" serial PRIMARY KEY NOT NULL,
	"crawl_id" integer NOT NULL,
	"source_page_id" integer NOT NULL,
	"href_raw" text NOT NULL,
	"resolved_url" text NOT NULL,
	"anchor_text" text,
	"rel_attrs" text[],
	"dom_context" "dom_context" DEFAULT 'unknown' NOT NULL,
	"position_index" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "page_metrics" (
	"id" serial PRIMARY KEY NOT NULL,
	"analysis_run_id" integer NOT NULL,
	"url_canonical" text NOT NULL,
	"pagerank" real NOT NULL,
	"harmonic" real NOT NULL,
	"depth" integer,
	"in_degree" integer DEFAULT 0 NOT NULL,
	"unique_in_degree" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "page_observations" (
	"id" serial PRIMARY KEY NOT NULL,
	"crawl_id" integer NOT NULL,
	"url_raw" text NOT NULL,
	"final_url" text,
	"status" integer,
	"redirect_chain" jsonb,
	"content_hash" text,
	"rel_canonical" text,
	"title" text,
	"word_count" integer,
	"template_signature" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sites" (
	"id" serial PRIMARY KEY NOT NULL,
	"domain" text NOT NULL,
	"name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sites_domain_unique" UNIQUE("domain")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "analysis_runs" ADD CONSTRAINT "analysis_runs_crawl_id_crawls_id_fk" FOREIGN KEY ("crawl_id") REFERENCES "public"."crawls"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "canonical_maps" ADD CONSTRAINT "canonical_maps_crawl_id_crawls_id_fk" FOREIGN KEY ("crawl_id") REFERENCES "public"."crawls"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "crawls" ADD CONSTRAINT "crawls_site_id_sites_id_fk" FOREIGN KEY ("site_id") REFERENCES "public"."sites"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "discovery_events" ADD CONSTRAINT "discovery_events_crawl_id_crawls_id_fk" FOREIGN KEY ("crawl_id") REFERENCES "public"."crawls"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "fix_recommendations" ADD CONSTRAINT "fix_recommendations_analysis_run_id_analysis_runs_id_fk" FOREIGN KEY ("analysis_run_id") REFERENCES "public"."analysis_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "link_observations" ADD CONSTRAINT "link_observations_crawl_id_crawls_id_fk" FOREIGN KEY ("crawl_id") REFERENCES "public"."crawls"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "link_observations" ADD CONSTRAINT "link_observations_source_page_id_page_observations_id_fk" FOREIGN KEY ("source_page_id") REFERENCES "public"."page_observations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "page_metrics" ADD CONSTRAINT "page_metrics_analysis_run_id_analysis_runs_id_fk" FOREIGN KEY ("analysis_run_id") REFERENCES "public"."analysis_runs"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "page_observations" ADD CONSTRAINT "page_observations_crawl_id_crawls_id_fk" FOREIGN KEY ("crawl_id") REFERENCES "public"."crawls"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "analysis_runs_crawl_id_idx" ON "analysis_runs" USING btree ("crawl_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "canonical_maps_crawl_policy_url_raw_key" ON "canonical_maps" USING btree ("crawl_id","policy_id","url_raw");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "discovery_events_crawl_id_idx" ON "discovery_events" USING btree ("crawl_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "fix_recommendations_run_id_priority_idx" ON "fix_recommendations" USING btree ("analysis_run_id","priority" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "link_observations_crawl_id_idx" ON "link_observations" USING btree ("crawl_id");--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "page_metrics_run_url_key" ON "page_metrics" USING btree ("analysis_run_id","url_canonical");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "page_observations_crawl_id_idx" ON "page_observations" USING btree ("crawl_id");