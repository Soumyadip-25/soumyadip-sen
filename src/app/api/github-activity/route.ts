import { NextResponse } from "next/server";
import type { ContributionDay, ContributionsPayload } from "@/data/github-contributions";

export const dynamic = "force-dynamic";

const GITHUB_USERNAME = "Soumyadip-25";
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes fresh cache

// In-memory cache across requests
let cachedPayload: ContributionsPayload | null = null;
let lastCacheTime = 0;
const pastYearsCache = new Map<number, { total: number; days: ContributionDay[] }>();

function parseGitHubContributionsHtml(html: string): { days: ContributionDay[]; total: number } {
  const daysById = new Map<string, ContributionDay>();
  const daysByDate = new Map<string, ContributionDay>();

  // Match table cells with contribution info
  const tdRegex = /<td\s+([^>]*class="[^"]*ContributionCalendar-day[^"]*"[^>]*)>/g;
  let match: RegExpExecArray | null;
  while ((match = tdRegex.exec(html)) !== null) {
    const attrs = match[1];
    const dateM = attrs.match(/data-date="([^"]+)"/);
    const levelM = attrs.match(/data-level="([^"]+)"/);
    const idM = attrs.match(/id="([^"]+)"/);

    if (dateM) {
      const date = dateM[1];
      const level = levelM ? parseInt(levelM[1], 10) : 0;
      const dayObj: ContributionDay = { date, count: 0, level };
      if (idM) daysById.set(idM[1], dayObj);
      daysByDate.set(date, dayObj);
    }
  }

  // Fallback if class names change
  if (daysByDate.size === 0) {
    const fallbackTd = /<td\s+([^>]*data-date="[^"]+"[^>]*)>/g;
    while ((match = fallbackTd.exec(html)) !== null) {
      const attrs = match[1];
      const dateM = attrs.match(/data-date="([^"]+)"/);
      const levelM = attrs.match(/data-level="([^"]+)"/);
      const idM = attrs.match(/id="([^"]+)"/);
      if (dateM) {
        const date = dateM[1];
        const level = levelM ? parseInt(levelM[1], 10) : 0;
        const dayObj: ContributionDay = { date, count: 0, level };
        if (idM) daysById.set(idM[1], dayObj);
        daysByDate.set(date, dayObj);
      }
    }
  }

  // Parse tool-tips: e.g. <tool-tip for="...">(10 contributions on ... | No contributions on ...)</tool-tip>
  const ttRegex = /<tool-tip\s+([^>]*)>([\s\S]*?)<\/tool-tip>/g;
  while ((match = ttRegex.exec(html)) !== null) {
    const attrs = match[1];
    const text = match[2].trim();
    const forM = attrs.match(/for="([^"]+)"/);
    if (forM) {
      const dayObj = daysById.get(forM[1]);
      if (dayObj) {
        const countM = text.match(/^(\d+)\s+contribution/i);
        if (countM) {
          dayObj.count = parseInt(countM[1], 10);
        } else if (/^No\s+contribution/i.test(text)) {
          dayObj.count = 0;
        }
      }
    }
  }

  // Fallback level inference if count remains 0 but level > 0
  for (const day of daysByDate.values()) {
    if (day.count === 0 && day.level > 0) {
      day.count = day.level === 1 ? 1 : day.level === 2 ? 3 : day.level === 3 ? 6 : 10;
    }
  }

  const days = Array.from(daysByDate.values());
  const sumCount = days.reduce((sum, d) => sum + d.count, 0);

  return { days, total: sumCount };
}

async function fetchYearContributions(year: number): Promise<{ days: ContributionDay[]; total: number } | null> {
  // If past year already cached, return immediately
  const currentYear = new Date().getFullYear();
  if (year < currentYear && pastYearsCache.has(year)) {
    return pastYearsCache.get(year)!;
  }

  try {
    const url = `https://github.com/users/${GITHUB_USERNAME}/contributions?from=${year}-01-01&to=${year}-12-31`;
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
      next: { revalidate: 600 },
    });

    if (!res.ok) return null;
    const html = await res.text();
    const parsed = parseGitHubContributionsHtml(html);

    if (parsed.days.length > 0) {
      if (year < currentYear) {
        pastYearsCache.set(year, parsed);
      }
      return parsed;
    }
  } catch (err) {
    console.error(`Failed to fetch GitHub contributions for year ${year}:`, err);
  }

  return null;
}

async function fetchFromGitHubDirect(): Promise<ContributionsPayload | null> {
  const currentYear = new Date().getFullYear();
  const years: number[] = [];
  for (let y = 2024; y <= currentYear; y++) {
    years.push(y);
  }

  const results = await Promise.all(
    years.map(async (year) => {
      const data = await fetchYearContributions(year);
      return data ? { year, ...data } : null;
    })
  );

  const successful = results.filter((r): r is NonNullable<typeof r> => r !== null && r.days.length > 0);
  if (successful.length === 0) return null;

  const totalMap: Record<string, number> = {};
  const allDays: ContributionDay[] = [];
  const seenDates = new Set<string>();

  for (const res of successful) {
    totalMap[String(res.year)] = res.total;
    for (const d of res.days) {
      if (!seenDates.has(d.date)) {
        seenDates.add(d.date);
        allDays.push(d);
      }
    }
  }

  allDays.sort((a, b) => a.date.localeCompare(b.date));

  return {
    total: totalMap,
    contributions: allDays,
  };
}

async function fetchFromJogruberFallback(): Promise<ContributionsPayload | null> {
  try {
    const res = await fetch(`https://github-contributions-api.jogruber.de/v4/${GITHUB_USERNAME}`, {
      headers: { Accept: "application/json" },
      next: { revalidate: 600 },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.contributions && Array.isArray(data.contributions)) {
      return {
        total: data.total || {},
        contributions: data.contributions,
      };
    }
  } catch (err) {
    console.error("Jogruber fallback fetch error:", err);
  }
  return null;
}

export async function GET() {
  const now = Date.now();

  // Return fresh in-memory cached payload if still valid
  if (cachedPayload && now - lastCacheTime < CACHE_TTL_MS) {
    return NextResponse.json(cachedPayload, {
      headers: {
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
        "X-Cache-Status": "HIT",
      },
    });
  }

  // 1. Primary: Direct GitHub HTML calendar scrape
  let freshData = await fetchFromGitHubDirect();

  // 2. Secondary fallback: Jogruber API
  if (!freshData || freshData.contributions.length === 0) {
    freshData = await fetchFromJogruberFallback();
  }

  if (freshData && freshData.contributions.length > 0) {
    cachedPayload = freshData;
    lastCacheTime = now;

    return NextResponse.json(freshData, {
      headers: {
        "Cache-Control": "public, s-maxage=600, stale-while-revalidate=1200",
        "X-Cache-Status": "MISS",
      },
    });
  }

  // 3. Stale cache fallback if available
  if (cachedPayload) {
    return NextResponse.json(cachedPayload, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
        "X-Cache-Status": "STALE",
      },
    });
  }

  // 4. Graceful error response without hardcoded dummy data
  return NextResponse.json(
    {
      error: "GitHub contribution data is temporarily unavailable. Please try again shortly.",
      total: {},
      contributions: [],
    },
    {
      status: 503,
      headers: {
        "Cache-Control": "no-store, max-age=0",
      },
    }
  );
}
