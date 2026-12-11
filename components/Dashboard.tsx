"use client";

import { useEffect, type ReactNode } from "react";
import { DashboardData } from "@/lib/types";
import Header from "./Header";
import Hero from "./Hero";
import GoalPanel from "./GoalPanel";
import KpiStrip from "./KpiStrip";
import ChartCard from "./ChartCard";
import TopPosts from "./TopPosts";
import AthleteRanking from "./AthleteRanking";
import FollowerGrowthChart from "./charts/FollowerGrowthChart";
import PostsEngagementChart from "./charts/PostsEngagementChart";
import EngagementTypeDonut from "./charts/EngagementTypeDonut";
import BestTimeHeatmap from "./charts/BestTimeHeatmap";

const REFRESH_MS = 10 * 60 * 1000; // recarrega a tela a cada 10 minutos

export default function Dashboard({
  initial,
  headerExtra,
  autoReload = true,
}: {
  initial: DashboardData;
  headerExtra?: ReactNode;
  autoReload?: boolean;
}) {
  const data = initial;

  // Wallboard (site estático): os dados ficam embutidos no HTML gerado no build.
  // Pra TV mostrar o dado novo sem ninguém apertar F5, recarregamos a página inteira
  // de tempos em tempos, com cache-bust (?t=) pra garantir a versão mais recente.
  useEffect(() => {
    if (!autoReload) return;
    const id = setInterval(() => {
      const base = window.location.href.split("?")[0];
      window.location.replace(`${base}?t=${Date.now()}`);
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [autoReload]);

  return (
    <div className="wallboard bg-arena flex flex-col text-white">
      <Header data={data} extra={headerExtra} />

      <main className="flex flex-1 flex-col gap-3 p-3 xl:min-h-0 xl:gap-3 xl:p-4 2xl:gap-4 2xl:p-5">
        {/* Linha 1 — destaque seguidores + status da meta */}
        <section className="grid grid-cols-1 gap-3 lg:grid-cols-12 xl:min-h-0 xl:flex-[1.45] 2xl:gap-4">
          <div className="min-h-0 lg:col-span-8">
            <Hero data={data} />
          </div>
          <div className="min-h-0 lg:col-span-4">
            <GoalPanel goal={data.goal} />
          </div>
        </section>

        {/* Linha 2 — KPIs */}
        <section className="min-h-0 xl:flex-[0.72]">
          <KpiStrip kpis={data.kpis} />
        </section>

        {/* Linha 3 — gráficos principais */}
        <section className="grid grid-cols-1 gap-3 lg:grid-cols-12 xl:min-h-0 xl:flex-[1.15] 2xl:gap-4">
          <div className="min-h-[240px] lg:col-span-6 xl:min-h-0">
            <ChartCard
              title="Crescimento de seguidores"
              right="real vs. trajetória ideal (---)"
            >
              <FollowerGrowthChart data={data.charts.followerGrowth} />
            </ChartCard>
          </div>
          <div className="min-h-[240px] lg:col-span-3 xl:min-h-0">
            <ChartCard title="Posts × engajamento" right="28 dias">
              <PostsEngagementChart data={data.charts.postsEngagement} />
            </ChartCard>
          </div>
          <div className="min-h-[240px] lg:col-span-3 xl:min-h-0">
            <ChartCard title="Engajamento por tipo" right="30 dias">
              <EngagementTypeDonut data={data.charts.engagementByType} />
            </ChartCard>
          </div>
        </section>

        {/* Linha 4 — top conteúdo, atletas, melhor horário */}
        <section className="grid grid-cols-1 gap-3 lg:grid-cols-12 xl:min-h-0 xl:flex-[1.12] 2xl:gap-4">
          <div className="min-h-[200px] lg:col-span-5 xl:min-h-0">
            <TopPosts posts={data.topPosts.last7d} />
          </div>
          <div className="min-h-[200px] lg:col-span-4 xl:min-h-0">
            <AthleteRanking rows={data.athletes} />
          </div>
          <div className="min-h-[200px] lg:col-span-3 xl:min-h-0">
            <ChartCard title="Melhor dia/horário" right="por engajamento">
              <BestTimeHeatmap cells={data.charts.bestTime} />
            </ChartCard>
          </div>
        </section>
      </main>
    </div>
  );
}
