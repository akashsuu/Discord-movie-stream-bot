const {
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  MessageFlags,
} = require("discord.js");
const { PREFIX } = require("../config");

const NO_MENTIONS = { parse: [], users: [], roles: [], repliedUser: false };

module.exports = {
  name: "help",
  aliases: ["commands", "h"],
  description: "Display help information for the Stream Bot",
  async execute(message) {
    const container = new ContainerBuilder()
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `𝜗𝜚 **Stream Bot — Commands**\n-# prefix: \`${PREFIX}\`  ·  voice movie & media streamer`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "♡ **Media & Voice Stream**\n" +
          `• \`${PREFIX}movie <name>\` (\`.tmdb\`) — search movie/show on 7Movies to get verified stream buttons\n` +
          `• \`${PREFIX}stream <name|id>\` — stream movie or show directly in voice channel\n` +
          `• \`${PREFIX}stream <name|id> s<season> e<episode>\` — stream specific TV episode (e.g. \`${PREFIX}stream 1396 s1 e2\`)\n` +
          `• \`${PREFIX}stream <url>\` — stream 7Movies or custom video link in voice\n` +
          `• \`${PREFIX}stream stop\` — disconnect from voice and close browser\n` +
          `• \`${PREFIX}help\` — view this command reference`
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          "✦ **Access & Features**\n" +
          "• Automatic full-screen playback & tab capture\n" +
          "• Interactive stream & stop buttons in channel\n" +
          "• Automatically connects to your active voice channel or `.public`"
        )
      )
      .addSeparatorComponents(new SeparatorBuilder())
      .addTextDisplayComponents(
        new TextDisplayBuilder().setContent(
          `-# 𝜗𝜚 type \`${PREFIX}movie <title>\` to start streaming in voice`
        )
      );

    try {
      await message.reply({
        components: [container],
        flags: MessageFlags.IsComponentsV2,
        allowedMentions: NO_MENTIONS,
      });
    } catch (_) {
      const fallback =
        `𝜗𝜚 **Stream Bot — Commands**\n` +
        `• \`${PREFIX}movie <name>\` — search movie/show with stream buttons\n` +
        `• \`${PREFIX}stream <url|id>\` — stream video or TMDB ID\n` +
        `• \`${PREFIX}stream stop\` — stop stream and leave voice`;
      await message.reply({ content: fallback, allowedMentions: NO_MENTIONS });
    }
  },
};
