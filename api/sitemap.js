// api/sitemap.js — Dynamic XML sitemap, generated fresh on each request
// (cached briefly at the edge) directly from Supabase, so it always
// reflects current data with no separate build/publish step.
//
// Reached via a vercel.json rewrite for /sitemap.xml, ahead of the SPA
// catch-all, exactly like the existing /gig/:slug, /artist/:slug,
// /venue/:slug and /festival/:slug crawler routes.

const { createClient } = require("@supabase/supabase-js");

const SUPABASE_URL      = process.env.VITE_SUPABASE_URL      || "https://fmlaaiolqwknowhtdeue.supabase.co";
const SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";
const BASE_URL          = process.env.VITE_BASE_URL          || "https://calendar.musicscenemagazine.co.uk";

// Page using a unique, stable public row ID, rather than trusting the
// Data API's maximum rows setting or an unordered result. Always page
// until an empty response and compare with the initial exact count, so
// a short page (including a lower-than-expected API cap) cannot cause
// silent truncation. A changing dataset can trigger a retry instead of
// silently publishing incomplete XML.
const PAGE_SIZE = 500;
async function fetchAllRows(label, queryForPage) {
  let cursor = null;
  let expected = null;
  const rows = [];
  while (true) {
    let query = queryForPage(expected === null).order("id", { ascending: true }).limit(PAGE_SIZE);
    if (cursor !== null) query = query.gt("id", cursor);
    const { data, error, count } = await query;
    if (error) throw new Error(label + ": " + error.message);
    if (!Array.isArray(data)) throw new Error(label + ": invalid page");
    if (expected === null) {
      if (!Number.isSafeInteger(count) || count < 0) throw new Error(label + ": invalid count");
      expected = count;
    }
    if (data.length === 0) break;
    for (const row of data) {
      if (typeof row.id !== "string" || !row.id || (cursor !== null && row.id <= cursor)) {
        throw new Error(label + ": duplicate or unordered row ID");
      }
      cursor = row.id;
      rows.push(row);
    }
    if (rows.length > expected) throw new Error(label + ": listing count changed");
  }
  if (rows.length !== expected) throw new Error(label + ": listing count mismatch");
  return rows;
}

function escapeXml(s) {
  return (s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

// <lastmod> uses only the date portion of a real updated_at timestamp --
// never a fabricated value. Omitted entirely when no timestamp exists.
function lastmodFrom(timestamp) {
  if (!timestamp) return null;
  const d = String(timestamp).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
}

function urlEntry(loc, lastmod) {
  return `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmod ? `\n    <lastmod>${lastmod}</lastmod>` : ""}\n  </url>`;
}

function buildXml(urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>`;
}

module.exports = async function handler(req, res) {
  try {
    const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    // Same eligibility condition as the live "Public can view active
    // profiles" RLS policy on profiles (profile_type in the public set
    // AND disabled = false) -- kept deliberately identical, not broader
    // or narrower, so this sitemap can never claim a URL is public when
    // RLS itself would actually hide it (or vice versa).
    const select = (table, slugField, first) =>
      supabase.from(table).select("id, " + slugField + ", updated_at",
        first ? { count: "exact" } : undefined)
        .not(slugField, "is", null).neq(slugField, "");

    const [artists, festivals, venues, gigs] = await Promise.all([
      fetchAllRows("artists", first => select("public_profiles", "band_slug", first)
        .in("profile_type", ["band", "solo_artist"])
        .eq("disabled", false)),
      fetchAllRows("festivals", first => select("public_profiles", "band_slug", first)
        .eq("profile_type", "festival")
        .eq("disabled", false)),
      fetchAllRows("venues", first => select("public_venues", "slug", first)),
      fetchAllRows("gigs", first => select("public_gigs", "slug", first)
        .eq("status", "approved")),
    ]);

    const seen = new Set(); // belt-and-braces de-dupe, in addition to each query's own natural uniqueness
    const urls = [];
    const add = (loc, lastmod) => {
      if (!loc || seen.has(loc)) return;
      seen.add(loc);
      urls.push(urlEntry(loc, lastmod));
    };

    add(`${BASE_URL}/`, null);

    artists.forEach(r => add(`${BASE_URL}/artist/${r.band_slug}`, lastmodFrom(r.updated_at)));
    festivals.forEach(r => add(`${BASE_URL}/festival/${r.band_slug}`, lastmodFrom(r.updated_at)));
    venues.forEach(r => add(`${BASE_URL}/venue/${r.slug}`, lastmodFrom(r.updated_at)));
    gigs.forEach(r => add(`${BASE_URL}/gig/${r.slug}`, lastmodFrom(r.updated_at)));

    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "s-maxage=3600, stale-while-revalidate=86400");
    return res.status(200).send(buildXml(urls));

  } catch (err) {
    console.error("Sitemap generation error:", err.message);
    // Do not advertise an incomplete sitemap as a successful response.
    // A temporary error lets clients and crawlers retry.
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Retry-After", "300");
    return res.status(503).send("Sitemap temporarily unavailable.");
  }
};
