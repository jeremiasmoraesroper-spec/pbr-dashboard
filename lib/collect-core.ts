// ==========================================================================
//  Núcleo da COLETA — monta o pacote de dados (seguidores, série diária,
//  posts, @/# dos comentários) a partir de uma função de consulta à
//  Supermetrics. Usado pelo robô diário (scripts/collect.ts, via API REST)
//  e pelo botão "Atualizar" do painel no Claude (via conector Supermetrics).
// ==========================================================================

export type Row = Record<string, string>;
export type QueryFn = (fields: string[], startDate: string, endDate: string) => Promise<Row[]>;

export interface CollectedPost {
  mediaId: string;
  timestamp: string;
  type: string;
  permalink: string;
  caption: string;
  thumbnailUrl: string;
  likes: number;
  comments: number;
  views: number;
  reach: number;
  saved: number;
  shares: number;
  interactions: number;
  commentTags: string[];
}

export interface CollectedSnapshot {
  date: string;
  followers: number;
  newFollowers: number | null;
  reach: number | null;
  profileViews: number | null;
}

export interface CollectedPackage {
  generatedAt: string;
  followers: { current: number; mediaCount: number; followsCount: number };
  snapshots: CollectedSnapshot[];
  posts: CollectedPost[];
}

export const TZ = "America/Sao_Paulo";

export function isoDateSP(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}
export function addDays(iso: string, days: number): string {
  const t = Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}
const num = (v: unknown): number => {
  const n = Number(String(v ?? "").replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

function classifyType(mediaType: string, productType: string): string {
  const pt = (productType || "").toUpperCase();
  const mt = (mediaType || "").toUpperCase();
  if (pt === "REELS") return "REELS";
  if (mt === "CAROUSEL_ALBUM") return "CAROUSEL";
  if (mt === "VIDEO") return "REELS";
  return "IMAGE";
}

export async function collectPackage(
  query: QueryFn,
  today: string,
  log: (msg: string) => void = () => {},
): Promise<CollectedPackage> {
  // 1) Snapshot de hoje: total de seguidores, follows, media_count.
  const infoRows = await query(
    ["username", "name", "followers_count", "follows_count", "media_count"],
    addDays(today, -7),
    today,
  );
  const info = infoRows[0] ?? {};
  const currentFollowers = num(info.followers_count);
  const mediaCount = num(info.media_count);
  const followsCount = num(info.follows_count);
  log(`Seguidores hoje: ${currentFollowers.toLocaleString("pt-BR")}`);
  if (!currentFollowers) throw new Error("followers_count veio vazio — verifique a API key/conta.");

  // 2) Série diária: a métrica "New followers" (follower_count) só permite consultar
  //    os ÚLTIMOS 30 DIAS EXCLUINDO O DIA ATUAL. Usamos -28/-1 pra ter margem de
  //    segurança contra diferença de fuso (UTC x SP) que empurra o limite de 30 dias.
  const start = addDays(today, -28);
  const yesterday = addDays(today, -1);
  const dailyRows = await query(["date", "follower_count", "reach", "profile_views"], start, yesterday);
  const daily = new Map<
    string,
    { newFollowers: number | null; reach: number | null; profileViews: number | null }
  >();
  for (const r of dailyRows) {
    const date = (r.date || "").slice(0, 10);
    if (!date) continue;
    const fc = num(r.follower_count);
    daily.set(date, {
      newFollowers: fc > 0 ? fc : null, // lag: dia atual e últimos ~7 dias voltam 0/null
      reach: r.reach !== "" ? num(r.reach) : null,
      profileViews: r.profile_views !== "" ? num(r.profile_views) : null,
    });
  }
  const validGains = [...daily.values()].map((d) => d.newFollowers).filter((v): v is number => v != null);
  const recent7 = validGains.slice(-7);
  const recentPace = recent7.length ? Math.round(recent7.reduce((a, b) => a + b, 0) / recent7.length) : 0;
  log(`Dias válidos: ${validGains.length} · ritmo recente ${recentPace}/dia`);

  // 3) Posts (inclui media_url p/ miniatura de imagens/carrosséis).
  const postRows = await query(
    [
      "media_id",
      "timestamp",
      "media_type",
      "media_product_type",
      "media_permalink",
      "media_caption",
      "media_thumbnail_url",
      "media_url",
      "media_like_count",
      "media_comments_count",
      "media_views",
      "media_reach",
      "media_saved",
      "media_shares",
      "interactions",
    ],
    addDays(today, -28),
    today,
  );
  log(`Posts coletados: ${postRows.length}`);
  const newest = postRows.reduce((a, r) => (r.timestamp > (a?.timestamp ?? "") ? r : a), postRows[0]);
  if (newest) log(`Post mais recente: ${newest.media_id} · ${newest.timestamp}`);

  // ---- Reconstrói os snapshots diários (totais de seguidores) ----
  // Geramos 33 dias de snapshots (mais que os 28 da consulta) pra a métrica de
  // "30 dias" ter ponto de partida. Os dias além dos 28 consultados são
  // reconstruídos pelo ritmo recente (aproximação leve, só na ponta do gráfico).
  const snapStart = addDays(today, -33);
  const dates: string[] = [];
  for (let d = snapStart; d <= today; d = addDays(d, 1)) dates.push(d);
  // de trás pra frente a partir de hoje; lag preenchido com o ritmo recente
  const followersByDate = new Map<string, number>();
  followersByDate.set(today, currentFollowers);
  for (let i = dates.length - 2; i >= 0; i--) {
    const next = dates[i + 1];
    const gainOnNext = daily.get(next)?.newFollowers ?? recentPace;
    followersByDate.set(dates[i], Math.round(followersByDate.get(next)! - gainOnNext));
  }

  // ---- Coleta os COMENTÁRIOS e extrai @menções e #hashtags por post ----
  // (Defensivo: se a consulta de comentários falhar, a coleta segue sem eles.)
  const commentTagsByPost = new Map<string, Set<string>>();
  try {
    const normTag = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
    const commentRows = await query(["media_id", "media_comment_text"], addDays(today, -16), today);
    for (const c of commentRows) {
      const mid = c.media_id;
      const text = c.media_comment_text || "";
      if (!mid || !text) continue;
      const tags = new Set<string>();
      for (const m of text.match(/[@#][a-zA-Z0-9_.]+/g) ?? []) {
        const t = normTag(m).replace(/^[@#]/, "").replace(/\.+$/, "");
        if (t.length >= 3) tags.add(t);
      }
      if (!tags.size) continue;
      const cur = commentTagsByPost.get(mid) ?? new Set<string>();
      tags.forEach((t) => cur.add(t));
      commentTagsByPost.set(mid, cur);
    }
    log(`Comentários processados: ${commentRows.length} · posts com @/# em comentário: ${commentTagsByPost.size}`);
  } catch (e) {
    log(`(aviso) coleta de comentários falhou, seguindo sem ela: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
  }

  // ---- Normaliza posts ----
  const posts: CollectedPost[] = postRows
    .filter((r) => r.media_id)
    .map((r) => {
      const likes = num(r.media_like_count);
      const comments = num(r.media_comments_count);
      const saved = num(r.media_saved);
      const shares = num(r.media_shares);
      const interactions = num(r.interactions) || likes + comments + saved + shares;
      const type = classifyType(r.media_type, r.media_product_type);
      // miniatura: vídeo usa thumbnail; imagem/carrossel usa media_url
      const thumb = r.media_thumbnail_url || (type !== "REELS" ? r.media_url : "") || "";
      const ts = r.timestamp && r.timestamp.includes(" ") ? r.timestamp.replace(" ", "T") + "Z" : r.timestamp;
      return {
        mediaId: r.media_id,
        timestamp: ts,
        type,
        permalink: r.media_permalink,
        caption: r.media_caption,
        thumbnailUrl: thumb,
        likes,
        comments,
        views: num(r.media_views),
        reach: num(r.media_reach),
        saved,
        shares,
        interactions,
        commentTags: [...(commentTagsByPost.get(r.media_id) ?? [])],
      };
    });

  const snapshots: CollectedSnapshot[] = dates.map((date) => {
    const d = daily.get(date);
    return {
      date,
      followers: date === today ? currentFollowers : followersByDate.get(date)!,
      newFollowers: d?.newFollowers ?? null,
      reach: d?.reach ?? null,
      profileViews: d?.profileViews ?? null,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    followers: { current: currentFollowers, mediaCount, followsCount },
    snapshots,
    posts,
  };
}
