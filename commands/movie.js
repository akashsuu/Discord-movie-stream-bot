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
 * Verify whether a movie or TV show actually exists on 7movies.ws
 * @param {"movie" | "tv"} type
 * @param {string|number} id - TMDB ID
 * @returns {Promise<boolean>}
 */
async function verify7Movies(type, id) {
  const mediaType = type === "tv" ? "tv" : "movie";
  const url = `https://7movies.ws/${mediaType}/${id}`;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return false;
    const text = await res.text();
    if (text.includes("Title not found") || text.includes("<title>404")) {
      return false;
    }
    return text.includes("— Watch on 7Movies");
  } catch (_) {
    return false;
  }
}

/**
 * Fetch detailed TV series information (seasons & episodes) from TMDB
 * @param {string|number} tvId
 * @returns {Promise<Object|null>}
 */
async function getTvDetails(tvId) {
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
 * Search TMDB and filter ONLY results present on 7movies.ws
 */
async function searchTMDB(query) {
  const clean = query.replace(/^search\s+/i, "").trim();
  if (!clean) return [];

  const url = `https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(clean)}&api_key=${TMDB_API_KEY}&include_adult=false`;

  let rawResults = [];

  // 1. Direct fetch bypassing ISP DNS via Cloudflare/Google DNS
  try {
    const res = await fetch(url, {
      dispatcher: secureDnsAgent,
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(5000),
    });
    if (res && res.ok) {
      const data = await res.json().catch(() => ({}));
      rawResults = (data.results || []).filter(
        (item) => item.media_type === "movie" || item.media_type === "tv"
      );
    }
  } catch (_) {}

  // 2. Fallback: Proxy candidate
  if (rawResults.length === 0) {
    const proxyList = getProxyList();
    if (proxyList.length > 0) {
      const candidates = [activeProxyUrl || proxyList[0], ...proxyList.filter((p) => p !== activeProxyUrl)];
      for (const proxy of candidates) {
        try {
          const res = await fetch(url, {
            dispatcher: new ProxyAgent(proxy),
            headers: { "User-Agent": "Mozilla/5.0" },
            signal: AbortSignal.timeout(4000),
          });
          if (res && res.ok) {
            const data = await res.json().catch(() => ({}));
            rawResults = (data.results || []).filter(
              (item) => item.media_type === "movie" || item.media_type === "tv"
            );
            if (rawResults.length > 0) {
              activeProxyUrl = proxy;
              break;
            }
          }
        } catch (_) {}
      }
    }
  }

  // 3. Fallback: Standard fetch
  if (rawResults.length === 0) {
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0" },
        signal: AbortSignal.timeout(4000),
      });
      if (res && res.ok) {
        const data = await res.json().catch(() => ({}));
        rawResults = (data.results || []).filter(
          (item) => item.media_type === "movie" || item.media_type === "tv"
        );
      }
    } catch (_) {}
  }

  if (rawResults.length === 0) return [];

  // Concurrently verify candidate presence on 7movies.ws
  const verificationPromises = rawResults.slice(0, 8).map(async (item) => {
    const verified = await verify7Movies(item.media_type, item.id);
    return verified ? item : null;
  });

  const verifiedItems = await Promise.all(verificationPromises);
  return verifiedItems.filter(Boolean);
}

module.exports = {
  name: "movie",
  aliases: ["tmdb", "film", "show"],
  description: "Search movies & TV shows on 7movies.ws and stream them in voice",
  guildOnly: false,
  verify7Movies,
  getTvDetails,
  searchTMDB,
  async execute(message, args) {
    const rawQuery = args.join(" ").trim();
    if (!rawQuery) {
      const helpMsg =
        "𝜗𝜚 **7Movies Search & Stream**\n" +
        "♡ Search any verified movie or TV series on 7Movies to stream in voice.\n" +
        "• **Usage:** `.movie <name>` or `.movie search <name>`\n" +
        "• **Stream Episodes:** `.stream <id> s<season> e<episode>`\n" +
        "-# Example: `.movie split` or `.movie breaking bad`";

      try {
        const container = new ContainerBuilder()
          .addTextDisplayComponents(new TextDisplayBuilder().setContent(helpMsg));
        await message.reply({ components: [container], flags: MessageFlags.IsComponentsV2, allowedMentions: NO_MENTIONS });
      } catch (_) {
        await message.reply({ content: helpMsg, allowedMentions: NO_MENTIONS });
      }
      return;
    }

    const results = await searchTMDB(rawQuery);

    if (results.length === 0) {
      const notFoundMsg =
        `✗ **No verified movies or TV shows found on 7Movies matching** \`${rawQuery}\`\n` +
        `-# Only titles currently available on 7movies.ws are shown. Please check spelling.`;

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
    const topYear = rawDate ? rawDate.slice(0, 4) : "—";
    const topRating = top.vote_average ? `${top.vote_average.toFixed(1)}/10` : "No rating";
    const topOverview = top.overview
      ? (top.overview.length > 220 ? top.overview.slice(0, 217) + "..." : top.overview)
      : "No overview available.";
    const posterUrl = top.poster_path ? `https://image.tmdb.org/t/p/w500${top.poster_path}` : null;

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
            new TextDisplayBuilder().setContent("✦ **Similar Matches on 7Movies**")
          );

        for (const s of similar) {
          const sTitle = s.title || s.name || "Unknown";
          const sId = s.id;
          const sType = s.media_type === "tv" ? "tv" : "movie";
          const sTypeLabel = s.media_type === "tv" ? "TV Series" : "Movie";
          const sDate = s.release_date || s.first_air_date || "";
          const sYear = sDate ? sDate.slice(0, 4) : "—";
          const sRating = s.vote_average ? `${s.vote_average.toFixed(1)}/10` : "";
          const sPoster = s.poster_path ? `https://image.tmdb.org/t/p/w500${s.poster_path}` : null;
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
          ? `-# 𝜗𝜚 Stream any episode: .stream ${topId} s<season> e<episode> (e.g. .stream ${topId} s1 e2)  ·  Query: "${rawQuery}"`
          : `-# 𝜗𝜚 Click any Stream button above to broadcast in voice  ·  Query: "${rawQuery}"`;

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
