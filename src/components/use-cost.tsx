"use client";

import { useEffect, useState } from "react";

type CostMap = Record<string, { eur: number | null }>;

// One request a minute for the whole page, however many tickets ask.
let cache: { at: number; data: CostMap; p?: Promise<CostMap> } = { at: 0, data: {} };
function load(): Promise<CostMap> {
  if (Date.now() - cache.at < 60_000) return Promise.resolve(cache.data);
  cache.p ??= fetch("/api/cost", { cache: "no-store" })
    .then((r) => r.json())
    .then((d: { tickets: CostMap }) => {
      cache = { at: Date.now(), data: d.tickets ?? {} };
      return cache.data;
    })
    .catch(() => cache.data)
    .finally(() => (cache.p = undefined));
  return cache.p;
}

/** The estimated Claude cost of each ticket in € (subscription share; null until Settings has the seat price and weekly %). */
export function useTicketCosts(): CostMap {
  const [data, setData] = useState<CostMap>(cache.data);
  useEffect(() => {
    let alive = true;
    const tick = () => void load().then((d) => alive && setData(d));
    tick();
    const id = setInterval(tick, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return data;
}

export const fmtEur = (eur?: number | null) => (eur === null || eur === undefined ? undefined : eur < 0.01 ? "<€0.01" : `≈€${eur < 10 ? eur.toFixed(2) : Math.round(eur)}`);
