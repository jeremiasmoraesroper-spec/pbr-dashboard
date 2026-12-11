// Monta a versão do painel para o Claude (artefato) em dist-artifact/.
// Uso: node artifact/build.mjs
// Os dados iniciais vêm do site já publicado (o mesmo que o robô diário gera).
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SITE = "https://jeremiasmoraesroper-spec.github.io/pbr-dashboard/";
const OUT = "dist-artifact";
fs.mkdirSync(OUT, { recursive: true });

// ---- dados iniciais: extraídos do HTML publicado ----
const html = await (await fetch(`${SITE}?v=${Date.now()}`)).text();
let flight = "";
for (const m of html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)) flight += JSON.parse(m[1]);
const at = flight.indexOf('"initial":');
if (at < 0) throw new Error("dados iniciais não encontrados no site publicado");
let i = flight.indexOf("{", at);
const from = i;
for (let depth = 0, inStr = false; i < flight.length; i++) {
  const c = flight[i];
  if (inStr) {
    if (c === "\\") i++;
    else if (c === '"') inStr = false;
  } else if (c === '"') inStr = true;
  else if (c === "{") depth++;
  else if (c === "}" && --depth === 0) break;
}
const initial = JSON.parse(flight.slice(from, i + 1));

// ---- miniaturas do Top Conteúdo embutidas (imagens de fora não carregam no Claude) ----
const thumbs = {};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pbr-thumb-"));
for (const p of [...initial.topPosts.last7d, ...initial.topPosts.last30d]) {
  if (p.thumbnailUrl && !thumbs[p.mediaId]) {
    try {
      const res = await fetch(p.thumbnailUrl);
      if (res.ok) {
        const file = path.join(tmp, `${p.mediaId}.jpg`);
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
        execFileSync("sips", ["-Z", "520", "-s", "format", "jpeg", "-s", "formatOptions", "70", file], { stdio: "ignore" });
        thumbs[p.mediaId] = `data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}`;
      }
    } catch {}
  }
  p.thumbnailUrl = "";
}

// ---- JS e CSS ----
await build({
  entryPoints: ["artifact/main.tsx"],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  jsx: "automatic",
  outfile: `${OUT}/app.js`,
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.GOAL_TARGET": "undefined",
    "process.env.GOAL_DATE": "undefined",
  },
  logLevel: "warning",
});
execFileSync(
  "npx",
  ["tailwindcss", "-c", "tailwind.config.ts", "-i", "app/globals.css", "-o", `${OUT}/app.css`, "--minify",
   "--content", "./components/**/*.tsx,./artifact/**/*.tsx,./lib/**/*.ts"],
  { stdio: "inherit" },
);

const embed = (v) => JSON.stringify(v).replace(/</g, "\\u003c");
fs.writeFileSync(
  `${OUT}/index.html`,
  `<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PBR Brasil Instagram</title>
<meta name="claude:search" content="Painel do Instagram da PBR Brasil para TV: total de seguidores, progresso da meta de 2 milhões, ritmo diário, ganhos, alcance, engajamento, gráficos de crescimento, melhores posts da semana, competidores que mais engajam e melhor dia e horário. Fundo escuro com dourado. Tem um botão Atualizar que busca os números na Supermetrics na hora.">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Oswald:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>:root{--font-inter:"Inter";--font-oswald:"Oswald"}</style>
<link rel="stylesheet" href="app.css">
</head>
<body class="font-sans antialiased">
<div id="root"></div>
<script id="initial" type="application/json">${embed(initial)}</script>
<script id="thumbs" type="application/json">${embed(thumbs)}</script>
<script src="app.js"></script>
</body>
</html>
`,
);
console.log(
  `ok · seguidores ${initial.followers.current} · gerado ${initial.meta.generatedAt} · ${Object.keys(thumbs).length} miniaturas`,
);
for (const f of fs.readdirSync(OUT)) console.log(`  ${f}  ${(fs.statSync(`${OUT}/${f}`).size / 1024).toFixed(0)} KB`);
