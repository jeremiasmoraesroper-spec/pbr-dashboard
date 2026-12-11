/* ==========================================================================
 *  Script de COLETA — roda 1x/dia (GitHub Actions), SEM seu computador ligado.
 *  Consulta a Supermetrics API (data source IGI = Instagram Insights,
 *  conta PBR Brazil) e grava os dados tratados.
 *
 *  Dois modos (automático):
 *   - Se houver Supabase configurado  -> grava no Supabase (histórico robusto).
 *   - Senão                            -> grava em lib/real-data.json
 *                                         (modo simples: o GitHub publica esse
 *                                          arquivo e a Vercel atualiza o site).
 *
 *  Rodar local:   npm run collect              (grava de verdade)
 *                 npm run collect -- --dry-run  (só imprime, não grava)
 *
 *  Variáveis (.env.local ou GitHub Secrets):
 *    SUPERMETRICS_API_KEY, SUPERMETRICS_ACCOUNT_ID, SUPERMETRICS_DS_ID
 *    (opcionais p/ modo Supabase) NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 * ======================================================================== */

import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { collectPackage, isoDateSP, Row, TZ } from "../lib/collect-core";

const DRY_RUN = process.argv.includes("--dry-run");

const API_KEY = (process.env.SUPERMETRICS_API_KEY ?? "").trim();
const ACCOUNT_ID = process.env.SUPERMETRICS_ACCOUNT_ID ?? "17841401478253574";
const DS_ID = process.env.SUPERMETRICS_DS_ID ?? "IGI";

// Endpoint oficial da Supermetrics API (Query API).
const SM_ENDPOINT = "https://api.supermetrics.com/enterprise/v2/query/data/json";

// ---------------------------------------------------- chamada à Supermetrics
/**
 * Executa uma query na Supermetrics (POST) e devolve as linhas como objetos
 * {fieldId: valor}. A resposta vem como matriz; a 1ª linha é o cabeçalho.
 * Mapeamos cada coluna pela ORDEM dos campos pedidos.
 */
async function smQuery(fields: string[], startDate: string, endDate: string): Promise<Row[]> {
  if (!API_KEY) throw new Error("SUPERMETRICS_API_KEY não definida.");

  const body = {
    ds_id: DS_ID,
    ds_accounts: ACCOUNT_ID, // string única (conta PBR Brazil)
    start_date: startDate,
    end_date: endDate,
    fields: fields.join(","), // a API espera texto separado por vírgula
    // timezone UTC: sem isso a API devolve o horário dos posts em outro fuso
    settings: { exclude_invalid_accounts: true, timezone: "UTC" },
    max_rows: 10000,
  };

  const res = await fetch(SM_ENDPOINT, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Authorization: `Bearer ${API_KEY}`, // chave no header (não na URL)
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Supermetrics HTTP ${res.status}: ${txt.slice(0, 400)}`);
  }
  const json = (await res.json()) as any;

  if (fields.includes("timestamp")) console.log(`   [diag] fuso da consulta: ${JSON.stringify(json?.meta?.query?.timezone ?? json?.meta?.query?.settings ?? null)}`);
  const matrix: unknown[][] = json?.data?.data ?? json?.data ?? [];
  if (!Array.isArray(matrix) || matrix.length === 0) return [];
  const rows = (matrix as unknown[][]).slice(1); // remove o cabeçalho

  return rows.map((r) => {
    const obj: Row = {};
    fields.forEach((id, i) => {
      obj[id] = r[i] != null ? String(r[i]) : "";
    });
    return obj;
  });
}

// ------------------------------------------------------------------- coleta
async function main() {
  const today = isoDateSP();
  console.log(`\n🐂 Coleta PBR · ${today} (TZ ${TZ})${DRY_RUN ? " · DRY-RUN" : ""}`);
  console.log(`   Conta ${ACCOUNT_ID} · data source ${DS_ID}\n`);
  // Diagnóstico seguro da chave (não expõe o valor): tamanho + códigos de chars fora do padrão.
  const bad = [...API_KEY].filter((c) => !/[A-Za-z0-9_-]/.test(c)).map((c) => c.charCodeAt(0));
  console.log(`   [diag] key len=${API_KEY.length} | chars fora do padrão (codes): [${bad.join(",")}]`);

  const pkg = await collectPackage(smQuery, today, (m) => console.log(`   ${m}`));
  const { snapshots, posts } = pkg;
  const mediaCount = pkg.followers.mediaCount;

  if (DRY_RUN) {
    console.log("\n--- DRY-RUN: nada gravado ---");
    console.log("Último snapshot:", snapshots[snapshots.length - 1]);
    console.log("Exemplo de post:", posts[0]);
    return;
  }

  const hasSupabase = process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (hasSupabase) {
    await writeToSupabase(snapshots, posts, mediaCount, today);
  } else {
    // Modo simples: grava o JSON que o site lê. O GitHub Action comita isso.
    const out = path.join(process.cwd(), "lib", "real-data.json");
    fs.writeFileSync(out, JSON.stringify(pkg));
    console.log(`\n✅ Gravado em lib/real-data.json (${snapshots.length} snapshots, ${posts.length} posts).`);
  }
}

// --------------------------------------------------------- gravação Supabase
async function writeToSupabase(
  snapshots: { date: string; followers: number; newFollowers: number | null; reach: number | null; profileViews: number | null }[],
  posts: any[],
  mediaCount: number,
  today: string,
) {
  const sb = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false } },
  );

  const snapRows = snapshots.map((s) => ({
    date: s.date,
    followers: s.followers,
    new_followers: s.newFollowers,
    reach: s.reach,
    profile_views: s.profileViews,
    media_count: s.date === today ? mediaCount : null,
  }));
  const postRows = posts.map((p) => ({
    media_id: p.mediaId,
    timestamp: p.timestamp,
    type: p.type,
    permalink: p.permalink,
    caption: p.caption,
    thumbnail_url: p.thumbnailUrl,
    likes: p.likes,
    comments: p.comments,
    views: p.views,
    reach: p.reach,
    saved: p.saved,
    shares: p.shares,
    interactions: p.interactions,
    updated_at: new Date().toISOString(),
  }));

  const e1 = (await sb.from("daily_snapshots").upsert(snapRows, { onConflict: "date" })).error;
  const e2 = postRows.length
    ? (await sb.from("posts").upsert(postRows, { onConflict: "media_id" })).error
    : null;
  if (e1 || e2) throw e1 || e2;
  console.log(`\n✅ Gravado no Supabase (${snapRows.length} snapshots, ${postRows.length} posts).`);
}

main().catch((err) => {
  console.error("\n❌ Falha na coleta:", err.message ?? err);
  process.exit(1);
});
