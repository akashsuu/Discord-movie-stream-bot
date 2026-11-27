const {
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require("discord.js");
const { fetch, Agent, ProxyAgent } = require("undici");
const dns = require("dns");
const fs = require("fs");
const path = require("path");
const { TMDB_API_KEY } = require("../config");

const NO_MENTIONS = { parse: [], users: [], roles: [], repliedUser: false };
const PROXIES_FILE = path.join(__dirname, "..", "data", "proxies.json");

// Secure DNS Resolver to bypass ISP DNS sinkholes (Jio, Airtel, etc.)
const secureResolver = new dns.Resolver();
try {
  secureResolver.setServers(["1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4"]);
} catch (_) {}

function dnsBypassLookup(hostname, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  if (hostname === "api.themoviedb.org") {
    secureResolver.resolve4(hostname, (err, addresses) => {
      if (!err && addresses && addresses.length > 0) {
        if (options && options.all) {
          return callback(null, addresses.map((ip) => ({ address: ip, family: 4 })));
        }
        return callback(null, addresses[0], 4);
      }
      dns.lookup(hostname, options, callback);
    });
  } else {
    dns.lookup(hostname, options, callback);
  }
}

const secureDnsAgent = new Agent({
  connect: { lookup: dnsBypassLookup },
});

let activeProxyUrl = null;

function getProxyList() {
  const envProxies = process.env.TMDB_PROXIES
    ? process.env.TMDB_PROXIES.split(",").map((p) => p.trim()).filter(Boolean)
    : [];
  if (envProxies.length > 0) return envProxies;

  if (fs.existsSync(PROXIES_FILE)) {
    try {
      const data = JSON.parse(fs.readFileSync(PROXIES_FILE, "utf-8"));
      if (Array.isArray(data.proxies)) {
        const urls = data.proxies.map((p) => p.url).filter(Boolean);
        if (urls.length > 0) return urls;
      }
    } catch (_) {}
  }
  return [];
}

/**
 * Verify whether a movie or TV show actually exists on Vumeto (vumeto.live)
 * @param {"movie" | "tv"} type
 * @param {string|number} id - TMDB ID
 * @returns {Promise<boolean>}
 */
async function verifyVumeto(type, id) {
  const mediaType = type === "tv" ? "tv" : "movie";
  const url = `https://vumeto.live/api/title?id=${id}&type=${mediaType}`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.status === 200) {
      const data = await res.json().catch(() => ({}));
      return !!data.item;
    }
    return false;
  } catch (_) {
    return false;
  }
}

/**
 * Fetch detailed TV series information (seasons & episodes) from Vumeto or TMDB
 * @param {string|number} tvId
 * @returns {Promise<Object|null>}
 */
async function getTvDetails(tvId) {
  // 1. Try Vumeto API first
  try {
    const url = `https://vumeto.live/api/title?id=${tvId}&type=tv`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const data = await res.json();
      if (data.item) {
        return {
          name: data.item.title,
          number_of_seasons: data.item.seasonCount || (data.item.seasons ? data.item.seasons.length : 0),
          number_of_episodes: data.item.episodes || 0,
          seasons: (data.item.seasons || []).map((s) => ({
            season_number: s.number,
            name: s.name,
            episode_count: s.count,
          })),
        };
      }
    }
  } catch (_) {}

  // 2. Fallback to TMDB API
  const url = `https://api.themoviedb.org/3/tv/${tvId}?api_key=${TMDB_API_KEY}`;
  try {
    const res = await fetch(url, {
      dispatcher: secureDnsAgent,
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(5000),
    });
    if (res && res.ok) {
      return await res.json();
    }
  } catch (_) {}
  return null;
}

/**
 * Search Vumeto catalog and TMDB, returning ONLY verified titles available on Vumeto
 */
async function searchVumeto(query) {
  const clean = query.replace(/^search\s+/i, "").trim();
  if (!clean) return [];

  // 1. Search directly via Vumeto's fast API
  try {
    const vumetoUrl = `https://vumeto.live/api/search?q=${encodeURIComponent(clean)}`;
    const res = await fetch(vumetoUrl, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(4500),
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.items) && data.items.length > 0) {
        return data.items.map((i) => ({
          id: i.id,
          media_type: i.type === "tv" ? "tv" : "movie",
          title: i.title,
          name: i.title,
          release_date: i.date || i.year,
          first_air_date: i.date || i.year,
          vote_average: i.rating ? Number(i.rating) : 0,
          overview: i.overview || "No overview available.",
          poster_path: i.poster && i.poster.startsWith("http")
            ? i.poster
            : (i.poster ? `https://image.tmdb.org/t/p/w500${i.poster}` : null),
          seasons: i.seasons || [],
          seasonCount: i.seasonCount || 0,
          episodes: i.episodes || 0,
        }));
      }
    }
  } catch (_) {}

  // 2. Fallback: Search TMDB and verify against Vumeto
  const tmdbUrl = `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(clean)}&api_key=${TMDB_API_KEY}&include_adult=false`;
  let rawTmdb = [];

  try {
    const res = await fetch(tmdbUrl, {
      dispatcher: secureDnsAgent,
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(5000),
    });
    if (res && res.ok) {
      const data = await res.json().catch(() => ({}));
      rawTmdb = (data.results || []).filter(
        (item) => item.media_type === "movie" || item.media_type === "tv"
      );
    }
  } catch (_) {}

  if (rawTmdb.length === 0) {
    const proxyList = getProxyList();
    if (proxyList.length > 0) {
      const candidates = [activeProxyUrl || proxyList[0], ...proxyList.filter((p) => p !== activeProxyUrl)];
      for (const proxy of candidates) {
        try {
          const res = await fetch(tmdbUrl, {
            dispatcher: new ProxyAgent(proxy),
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: AbortSignal.timeout(4000),
          });
          if (res && res.ok) {
            const data = await res.json().catch(() => ({}));
            rawTmdb = (data.results || []).filter(
              (item) => item.media_type === "movie" || item.media_type === "tv"
            );
            if (rawTmdb.length > 0) {
              activeProxyUrl = proxy;
              break;
            }
          }
        } catch (_) {}
      }
    }
  }

  if (rawTmdb.length === 0) return [];

  // Verify TMDB candidates against Vumeto
  const verificationPromises = rawTmdb.slice(0, 8).map(async (item) => {
    const verified = await verifyVumeto(item.media_type, item.id);
    if (!verified) return null;
    return {
      ...item,
      poster_path: item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : null,
    };
  });

  const verifiedItems = await Promise.all(verificationPromises);
  return verifiedItems.filter(Boolean);
}

module.exports = {
  name: "movie",
  aliases: ["tmdb", "film", "show"],
  description: "Search movies & TV shows on Vumeto (vumeto.live) and stream them in voice",
  guildOnly: false,
  verifyVumeto,
  verify7Movies: verifyVumeto, // backwards compatibility
  getTvDetails,
  searchVumeto,
  searchTMDB: searchVumeto, // backwards compatibility
  async execute(message, args) {
    const rawQuery = args.join(" ").trim();
    if (!rawQuery) {
      const helpMsg =
        "𝜗𝜚 **Vumeto Search & Stream**\n" +
        "♡ Search any verified movie or TV series on Vumeto to stream in voice.\n" +
        "• **Usage:** `.movie <name>` or `.movie search <name>`\n" +
        "• **Stream Episodes:** `.stream <id> s<season> e<episode>`\n" +
        "-# Examples: `.movie inception`, `.movie avengers`, `.movie breaking bad`";

      try {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(helpMsg));
        await message.reply({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: NO_MENTIONS });
      } catch (_) {
        await message.reply({ content: helpMsg, allowedMentions: NO_MENTIONS });
      }
      return;
    }

    const results = await searchVumeto(rawQuery);

    if (results.length === 0) {
      const notFoundMsg =
        `✗ **No verified movies or TV shows found on Vumeto matching** \`${rawQuery}\`\n` +
        `-# Only titles currently available on vumeto.live are shown. Please check spelling.`;

      try {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(notFoundMsg));
        await message.reply({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: NO_MENTIONS });
      } catch (_) {
        await message.reply({ content: notFoundMsg, allowedMentions: NO_MENTIONS });
      }
      return;
    }

    const top = results[0];
    const topTitle = top.title || top.name || "Unknown";
    const topId = top.id;
    const topType = top.media_type === "tv" ? "tv" : "movie";
    const topTypeLabel = top.media_type === "tv" ? "TV Series" : "Movie";
    const rawDate = top.release_date || top.first_air_date || "";
    const topYear = typeof rawDate === "string" && rawDate ? rawDate.slice(0, 4) : "—";
    const topRating = top.vote_average ? `${Number(top.vote_average).toFixed(1)}/10` : "No rating";
    const topOverview = top.overview
      ? (top.overview.length > 220 ? top.overview.slice(0, 217) + "..." : top.overview)
      : "No overview available.";
    const posterUrl = top.poster_path;

    // If TV show, fetch season and episode details
    let tvInfo = null;
    let seasonSummary = "";
    if (topType === "tv") {
      tvInfo = await getTvDetails(topId);
      if (tvInfo) {
        const regularSeasons = (tvInfo.seasons || []).filter((s) => s.season_number > 0);
        const totalSeasons = tvInfo.number_of_seasons || regularSeasons.length;
        const totalEpisodes = tvInfo.number_of_episodes || regularSeasons.reduce((acc, s) => acc + (s.episode_count || 0), 0);
        seasonSummary = `• **Seasons:** ${totalSeasons} Seasons · ${totalEpisodes} Episodes`;
        if (regularSeasons.length > 0) {
          const breakdown = regularSeasons
            .slice(0, 5)
            .map((s) => `S${s.season_number} (${s.episode_count} eps)`)
            .join(" · ");
          seasonSummary += `\n• **Episodes:** ${breakdown}${regularSeasons.length > 5 ? " · ..." : ""}`;
        }
      }
    }

    const similar = results.slice(1, 4);

    try {
      const container = new ContainerBuilder();

      // ── Main/Top Match Section ───────────────────────────────
      const descContent =
        `♡ **TMDB ID:** \`${topId}\`  ·  **Type:** ${topTypeLabel}  ·  rating: ${topRating}\n` +
        (seasonSummary ? `${seasonSummary}\n\n` : "\n") +
        `> *${topOverview}*`;

      const topSection = new SectionBuilder().addTextDisplayComponents(
        new TextDisplayBuilder().setContent(`𝜗𝜚 **${topTitle}** (${topYear})`),
        new TextDisplayBuilder().setContent(descContent)
      );

      if (posterUrl) {
        topSection.setThumbnailAccessory(
          new ThumbnailBuilder().setURL(posterUrl).setDescription(`${topTitle} poster`)
        );
      }
      container.addSectionComponents(topSection);

      // Buttons for main title
      const mainActionRow = new ActionRowBuilder();
      if (topType === "movie") {
        const topBtnLabel = `Stream: ${topTitle.length > 24 ? topTitle.slice(0, 22) + ".." : topTitle}`;
        mainActionRow.addComponents(
          new ButtonBuilder()
            .setCustomId(`btn_stream_movie:movie:${topId}`)
            .setLabel(topBtnLabel)
            .setStyle(ButtonStyle.Success)
        );
      } else {
        // TV Show Buttons: S1 E1, S1 E2 (if exists), S2 E1 (if exists)
        mainActionRow.addComponents(
          new ButtonBuilder()
            .setCustomId(`btn_stream_tv:${topId}:1:1`)
            .setLabel("Stream: S1 E1")
            .setStyle(ButtonStyle.Success)
        );

        const regularSeasons = (tvInfo?.seasons || []).filter((s) => s.season_number > 0);
        const s1 = regularSeasons.find((s) => s.season_number === 1);
        if (s1 && s1.episode_count >= 2) {
          mainActionRow.addComponents(
            new ButtonBuilder()
              .setCustomId(`btn_stream_tv:${topId}:1:2`)
              .setLabel("Stream: S1 E2")
              .setStyle(ButtonStyle.Secondary)
          );
        }
        if (regularSeasons.length >= 2) {
          mainActionRow.addComponents(
            new ButtonBuilder()
              .setCustomId(`btn_stream_tv:${topId}:2:1`)
              .setLabel("Stream: S2 E1")
              .setStyle(ButtonStyle.Secondary)
          );
        }
      }
      container.addActionRowComponents(mainActionRow);

      // ── Similar Shows Section ────────────────────────────────
      if (similar.length > 0) {
        container
          .addSeparatorComponents(new SeparatorBuilder())
          .addTextDisplayComponents(
            new TextDisplayBuilder().setContent("✦ **Similar Matches on Vumeto**")
          );

        for (const s of similar) {
          const sTitle = s.title || s.name || "Unknown";
          const sId = s.id;
          const sType = s.media_type === "tv" ? "tv" : "movie";
          const sTypeLabel = s.media_type === "tv" ? "TV Series" : "Movie";
          const sDate = s.release_date || s.first_air_date || "";
          const sYear = typeof sDate === "string" && sDate ? sDate.slice(0, 4) : "—";
          const sRating = s.vote_average ? `${Number(s.vote_average).toFixed(1)}/10` : "";
          const sPoster = s.poster_path;
          const sOverview = s.overview
            ? (s.overview.length > 120 ? s.overview.slice(0, 117) + "..." : s.overview)
            : null;

          container.addSeparatorComponents(new SeparatorBuilder());

          const simSection = new SectionBuilder().addTextDisplayComponents(
            new TextDisplayBuilder().setContent(
              `⨾𓍢ִ໋ **${sTitle}** (${sYear})\n` +
              `• **TMDB ID:** \`${sId}\`  ·  **Type:** ${sTypeLabel}${sRating ? `  ·  rating: ${sRating}` : ""}` +
              (sOverview ? `\n> *${sOverview}*` : "")
            )
          );

          if (sPoster) {
            simSection.setThumbnailAccessory(
              new ThumbnailBuilder().setURL(sPoster).setDescription(`${sTitle} poster`)
            );
          }

          container.addSectionComponents(simSection);

          if (sType === "tv") {
            container.addActionRowComponents(
              new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setCustomId(`btn_stream_tv:${sId}:1:1`)
                  .setLabel(`Stream S1 E1: ${sTitle.length > 20 ? sTitle.slice(0, 18) + ".." : sTitle}`)
                  .setStyle(ButtonStyle.Secondary)
              )
            );
          } else {
            const simBtnLabel = `Stream: ${sTitle.length > 25 ? sTitle.slice(0, 23) + ".." : sTitle}`;
            container.addActionRowComponents(
              new ActionRowBuilder().addComponents(
                new ButtonBuilder()
                  .setCustomId(`btn_stream_movie:movie:${sId}`)
                  .setLabel(simBtnLabel)
                  .setStyle(ButtonStyle.Secondary)
              )
            );
          }
        }
      }

      const footerText =
        topType === "tv"
          ? `-# 𝜗𝜚 Stream any episode: .stream ${topId} s<season> e<episode> (e.g. .stream ${topId} s1 e2)  ·  Platform: Vumeto`
          : `-# 𝜗𝜚 Click any Stream button above to broadcast in voice  ·  Platform: Vumeto`;

      container
        .addSeparatorComponents(new SeparatorBuilder())
        .addTextDisplayComponents(
          new TextDisplayBuilder().setContent(footerText)
        );

      await message.reply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: NO_MENTIONS,
      });
    } catch (err) {
      console.error("[movie v2 error]", err);
      await message.reply({ content: `✗ Failed to display movie card: ${err.message}`, allowedMentions: NO_MENTIONS });
    }
  },
};
