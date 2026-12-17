import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import {
  getCursos,
  getEstados,
  getPolos,
  getPreco,
  getCursoConteudo,
  postInteressado,
  diagnostico,
  limparCache,
} from "./server/ucService";

// Integração UniCesumar: ver server/ucService.ts (espelhada em public/api.php)

async function startServer() {
  const app = express();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3001;

  app.use(express.json());

  app.all('/api/uc', async (req, res) => {
    const origin = (req.headers['origin'] as string) || '*';
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (req.method === 'OPTIONS') return res.status(204).end();

    const q = (req.query || {}) as Record<string, string>;
    const { action, idCurso, idEstado, idPolo } = q;

    try {
      switch (action) {
        case 'cursos':
          return res.json(await getCursos());

        case 'estados':
          if (!idCurso) throw new Error('idCurso obrigatório');
          return res.json(await getEstados(idCurso));

        case 'polos':
          if (!idCurso || !idEstado) throw new Error('idCurso e idEstado obrigatórios');
          return res.json(await getPolos(idCurso, idEstado));

        case 'preco':
          if (!idCurso || !idPolo) throw new Error('idCurso e idPolo obrigatórios');
          return res.json(await getPreco(idCurso, idPolo));

        case 'cursoConteudo':
          if (!idCurso) throw new Error('idCurso obrigatório');
          return res.json(await getCursoConteudo(idCurso));

        case 'interessado':
          if (req.method !== 'POST') throw new Error('Use POST');
          return res.json(await postInteressado(req.body || {}));

        case 'diagnostico':
          return res.json(await diagnostico());

        case 'limparCache':
          limparCache();
          return res.json({ ok: true });

        default:
          return res.status(400).json({ error: 'Ação desconhecida: ' + action });
      }
    } catch (e: any) {
      console.error('[proxy] Erro:', e.message);
      return res.status(500).json({ error: e.message });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: { port: process.env.HMR_PORT ? parseInt(process.env.HMR_PORT, 10) : 24679 } },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
