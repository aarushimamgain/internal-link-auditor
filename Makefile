.PHONY: up down migrate crawl analyse experiment

up:
	docker compose up -d

down:
	docker compose down

migrate:
	pnpm --filter @internal-link-auditor/db run migrate

crawl:
	pnpm --filter @internal-link-auditor/worker run crawl

analyse:
	pnpm --filter @internal-link-auditor/core run analyse

experiment:
	pnpm --filter @internal-link-auditor/experiments run start
