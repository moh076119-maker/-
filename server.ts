import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { ensureOwnerStaffSeeded } from './src/server/adminAuth.ts';
import { registerApiRoutes } from './src/server/routes.ts';
import { attachWebSocketServer } from './src/server/wsHub.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

async function startServer() {
  await ensureOwnerStaffSeeded();
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  app.use((err: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.parse.failed') {
      res.status(400).json({ error: 'صيغة البيانات المرسلة (JSON) غير صالحة' });
      return;
    }
    next(err);
  });

  app.get('/sw.js', (_req, res, next) => {
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    next();
  });

  app.get('/manifest.webmanifest', (_req, res, next) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    next();
  });

  app.get('/bawsala-presentation.pptx', (_req, res) => {
    const prodFile = path.resolve(__dirname, 'dist', 'bawsala-presentation.pptx');
    const publicFile = path.resolve(__dirname, 'public', 'bawsala-presentation.pptx');
    const filePath = isProduction && fs.existsSync(prodFile) ? prodFile : publicFile;
    if (!fs.existsSync(filePath)) {
      res.status(404).send('Presentation file not found');
      return;
    }
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    );
    res.setHeader('Content-Disposition', 'attachment; filename="bawsala-presentation.pptx"');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(filePath);
  });

  registerApiRoutes(app);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'نقطة النهاية غير موجودة' });
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) {
        next();
        return;
      }
      const indexHtml = path.join(distPath, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found');
      }
    });
  }

  const httpServer = http.createServer(app);
  attachWebSocketServer(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Bawsala server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Bawsala server:', err);
  process.exit(1);
});
