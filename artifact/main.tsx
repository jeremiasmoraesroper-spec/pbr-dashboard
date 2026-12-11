// ==========================================================================
//  Versão do painel publicada no Claude (artefato). Mesma tela do site, com
//  o botão "Atualizar": consulta a Supermetrics pelo conector de quem está
//  vendo, recalcula tudo e grava no banco do artefato para as outras telas.
// ==========================================================================

import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Dashboard from "@/components/Dashboard";
import { buildDashboard } from "@/lib/metrics";
import { COMPETITORS } from "@/lib/competitors";
import { collectPackage, isoDateSP, Row } from "@/lib/collect-core";
import type { DailySnapshot, DashboardData, Post } from "@/lib/types";

declare global {
  interface Window {
    claude?: { use: (name: string) => Promise<any> };
  }
}

const SM = "Supermetrics Marketing Analytics";
const ACCOUNT_ID = "17841401478253574";
const DS_ID = "IGI";
const DOC = "estado/atual";
const HOUR = 60 * 60 * 1000;

const readJson = <T,>(id: string, fallback: T): T => {
  try {
    return JSON.parse(document.getElementById(id)?.textContent || "") as T;
  } catch {
    return fallback;
  }
};
const THUMBS = readJson<Record<string, string>>("thumbs", {});
const INITIAL = readJson<DashboardData | null>("initial", null);

/** Imagens de fora não carregam dentro do Claude: só as miniaturas embutidas. */
function localThumbs(d: DashboardData): DashboardData {
  const fix = (p: Post): Post => ({ ...p, thumbnailUrl: THUMBS[p.mediaId] ?? "" });
  return { ...d, topPosts: { last7d: d.topPosts.last7d.map(fix), last30d: d.topPosts.last30d.map(fix) } };
}
function withoutThumbs(d: DashboardData): DashboardData {
  const strip = (p: Post): Post => ({ ...p, thumbnailUrl: "" });
  return { ...d, topPosts: { last7d: d.topPosts.last7d.map(strip), last30d: d.topPosts.last30d.map(strip) } };
}

const use = async (name: string) => {
  try {
    return (await window.claude?.use(name)) ?? null;
  } catch {
    return null;
  }
};

async function smQuery(mcp: any, fields: string[], start: string, end: string): Promise<Row[]> {
  const opts = { cache: false };
  let r = await mcp.callTool(
    SM,
    "data_query",
    {
      ds_id: DS_ID,
      ds_accounts: ACCOUNT_ID,
      fields: fields.join(","),
      date_range_type: "custom",
      start_date: start,
      end_date: end,
      max_rows: 10000,
      settings: { exclude_invalid_accounts: true },
    },
    opts,
  );
  const unwrap = (res: any) => {
    const p = typeof res?.payload === "string" ? JSON.parse(res.payload) : res?.payload;
    return p?.data;
  };
  let d = unwrap(r);
  for (let i = 0; i < 40 && d?.schedule_id && d.status !== "completed" && d.status !== "failed"; i++) {
    r = await mcp.callTool(SM, "get_async_query_results", { schedule_id: d.schedule_id }, opts);
    d = unwrap(r);
  }
  if (!d || d.status !== "completed" || !Array.isArray(d.data)) throw { code: "upstream_error" };
  const ids: string[] = Array.isArray(d.requested_field_ids) ? d.requested_field_ids : fields;
  return (d.data as unknown[][]).slice(1).map((row) => {
    const o: Row = {};
    ids.forEach((id, i) => {
      o[id] = row[i] != null ? String(row[i]) : "";
    });
    return o;
  });
}

function errorText(code: string | undefined): string {
  switch (code) {
    case "needs_reauth":
    case "server_not_connected":
    case "selection_required":
      return "Reconecte a Supermetrics em claude.ai › Configurações › Conectores e toque de novo.";
    case "approval_required":
    case "not_in_manifest":
    case "consent_required":
    case "not_granted":
      return "Toque em Atualizar e permita o acesso à Supermetrics.";
    case "blocked_by_policy":
    case "held_export":
    case "capability_disabled":
    case "capability_removed":
      return "Busca ao vivo indisponível neste acesso.";
    default:
      return "A Supermetrics não respondeu agora. Toque de novo em um minuto.";
  }
}

const hhmm = (iso: string) =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit" }).format(
    new Date(iso),
  );

function App() {
  const [data, setData] = useState<DashboardData | null>(INITIAL ? localThumbs(INITIAL) : null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const dataRef = useRef(data);
  dataRef.current = data;
  const busyRef = useRef(false);
  const dbRef = useRef<any>(null);

  const adopt = useCallback((d: DashboardData) => {
    const cur = dataRef.current;
    if (cur && Date.parse(d.meta.generatedAt) <= Date.parse(cur.meta.generatedAt)) return;
    setData(localThumbs(d));
  }, []);

  // Outras telas abertas recebem o dado novo assim que alguém atualiza.
  useEffect(() => {
    let off: (() => void) | undefined;
    (async () => {
      const db = await use("db");
      if (!db) return;
      dbRef.current = db;
      off = db.doc(DOC).onSnapshot(
        (s: any) => {
          if (!s.exists) return;
          try {
            adopt(JSON.parse(s.data().json));
          } catch {}
        },
        () => {},
      );
    })();
    return () => off?.();
  }, [adopt]);

  const refresh = useCallback(async (manual: boolean) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    if (manual) setStatus("Buscando na Supermetrics…");
    try {
      const mcp = await use("mcp");
      if (!mcp) {
        if (manual) setStatus("Busca ao vivo indisponível neste acesso. Abra pelo Claude com a Supermetrics conectada.");
        return;
      }
      let step = 0;
      const pkg = await collectPackage(
        (fields, start, end) => {
          step += 1;
          if (manual) setStatus(`Buscando na Supermetrics… ${step}/4`);
          return smQuery(mcp, fields, start, end);
        },
        isoDateSP(),
      );
      const fresh = buildDashboard({
        snapshots: pkg.snapshots as DailySnapshot[],
        posts: pkg.posts as Post[],
        athletes: COMPETITORS,
        accountName: "PBR Brazil",
        accountUsername: "pbrbrazil",
        mediaCount: pkg.followers.mediaCount,
        followsCount: pkg.followers.followsCount,
        isSeed: false,
      });
      fresh.meta.generatedAt = pkg.generatedAt;
      const lean = withoutThumbs(fresh);
      setData(localThumbs(lean));
      setStatus(`Atualizado às ${hhmm(pkg.generatedAt)}`);
      try {
        localStorage.setItem("pbr-live-ok", "1");
      } catch {}
      try {
        await dbRef.current?.doc(DOC).set({ json: JSON.stringify(lean), generatedAt: pkg.generatedAt });
      } catch {}
    } catch (e: any) {
      if (manual) setStatus(errorText(e?.code));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  // Depois da primeira atualização manual, a tela aberta se renova sozinha a cada hora.
  useEffect(() => {
    const liveOk = () => {
      try {
        return localStorage.getItem("pbr-live-ok") === "1";
      } catch {
        return false;
      }
    };
    const stale = () => {
      const cur = dataRef.current;
      return !cur || Date.now() - Date.parse(cur.meta.generatedAt) > HOUR;
    };
    const first = setTimeout(() => {
      if (liveOk() && stale()) refresh(false);
    }, 8000);
    const id = setInterval(() => {
      if (!document.hidden && liveOk()) refresh(false);
    }, HOUR);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, [refresh]);

  const button = (
    <div className="flex items-center gap-3">
      <span className="hidden max-w-[22rem] text-xs text-white/60 md:block" role="status">
        {status}
      </span>
      <button
        type="button"
        onClick={() => refresh(true)}
        disabled={busy}
        className="rounded-lg bg-gold px-4 py-2 font-display text-sm font-semibold uppercase tracking-wide text-black transition hover:bg-gold-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white disabled:cursor-wait disabled:opacity-60"
      >
        {busy ? "Atualizando…" : "Atualizar"}
      </button>
    </div>
  );

  if (!data) {
    return (
      <div className="wallboard bg-arena flex flex-col items-center justify-center gap-4 text-white">
        <p className="text-sm text-white/60">{status || "Sem dados ainda. Toque em Atualizar."}</p>
        {button}
      </div>
    );
  }
  return (
    <>
      <Dashboard initial={data} headerExtra={button} autoReload={false} />
      {status && (
        <div className="fixed inset-x-0 bottom-0 z-10 bg-black/80 px-4 py-2 text-center text-xs text-white/80 md:hidden" role="status">
          {status}
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
