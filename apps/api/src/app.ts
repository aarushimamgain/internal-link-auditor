import express, { type ErrorRequestHandler, type Express } from 'express';
import { createCrawlsRouter } from './routes/crawls.js';

export function createApp(): Express {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use(createCrawlsRouter());

  // TODO: mount graph and prioritised-fix-list routes.

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: err instanceof Error ? err.message : 'Internal error' });
  };
  app.use(onError);

  return app;
}
