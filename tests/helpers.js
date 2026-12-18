export function twitterDate(ms) {
  const date = new Date(ms);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const pad = (n) => String(n).padStart(2, "0");
  return `${days[date.getUTCDay()]} ${months[date.getUTCMonth()]} ${pad(date.getUTCDate())} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000 ${date.getUTCFullYear()}`;
}

export function userResult(screenName, name = screenName) {
  return {
    __typename: "User",
    rest_id: `user-${screenName}`,
    legacy: {
      screen_name: screenName,
      name,
      profile_image_url_https: `https://pbs.twimg.com/profile_images/${screenName}_normal.jpg`,
    },
  };
}

export function rawTweet({
  id,
  text = "hello",
  createdAt = 1_700_000_000_000,
  screenName = "ada",
  name,
  media,
  quote,
  retweetOf,
  favorited = false,
  likes = 3,
  noteText,
  userShape = "legacy",
  replyToStatusId,
  replyToUserId,
  replyToScreenName,
  conversationId,
}) {
  const legacy = {
    full_text: text,
    created_at: typeof createdAt === "number" ? twitterDate(createdAt) : createdAt,
    id_str: String(id),
    favorite_count: likes,
    retweet_count: 1,
    reply_count: 2,
    favorited,
    is_quote_status: Boolean(quote),
  };
  if (quote?.rest_id) legacy.quoted_status_id_str = String(quote.rest_id);
  if (replyToStatusId) legacy.in_reply_to_status_id_str = String(replyToStatusId);
  if (replyToUserId) legacy.in_reply_to_user_id_str = String(replyToUserId);
  if (replyToScreenName) legacy.in_reply_to_screen_name = replyToScreenName;
  if (conversationId) legacy.conversation_id_str = String(conversationId);
  const author =
    userShape === "core"
      ? {
          __typename: "User",
          rest_id: `user-${screenName}`,
          avatar: { image_url: `https://pbs.twimg.com/profile_images/${screenName}_normal.jpg` },
          core: { screen_name: screenName, name: name || screenName },
        }
      : userResult(screenName, name);
  const result = {
    __typename: "Tweet",
    rest_id: String(id),
    core: { user_results: { result: author } },
    legacy,
    views: { count: "10" },
  };
  if (media) legacy.extended_entities = { media };
  if (noteText) {
    result.note_tweet = { note_tweet_results: { result: { text: noteText } } };
  }
  if (quote) result.quoted_status_result = { result: quote };
  if (retweetOf) {
    legacy.retweeted_status_id_str = String(retweetOf.rest_id || retweetOf.legacy?.id_str || "");
    legacy.retweeted_status_result = { result: retweetOf };
    const handle =
      retweetOf.core?.user_results?.result?.legacy?.screen_name ||
      retweetOf.core?.user_results?.result?.core?.screen_name ||
      retweetOf.tweet?.core?.user_results?.result?.legacy?.screen_name ||
      "someone";
    legacy.full_text = `RT @${handle}: ${retweetOf.legacy?.full_text || retweetOf.tweet?.legacy?.full_text || ""}`;
  }
  return result;
}

export function timelinePayload(results, { cursor = null, promoted = [], moduleItems = [], moduleEntryId = "conversation-1" } = {}) {
  const entries = results.map((result) => ({
    entryId: `tweet-${result.rest_id}`,
    content: {
      entryType: "TimelineTimelineItem",
      itemContent: {
        itemType: "TimelineTweet",
        tweet_results: { result },
      },
    },
  }));
  for (const result of promoted) {
    entries.push({
      entryId: `promoted-tweet-${result.rest_id}`,
      content: {
        entryType: "TimelineTimelineItem",
        promotedMetadata: { advertiser: "ad" },
        itemContent: {
          itemType: "TimelineTweet",
          promotedMetadata: { advertiser: "ad" },
          tweet_results: { result },
        },
      },
    });
  }
  if (moduleItems.length > 0) {
    entries.push({
      entryId: moduleEntryId,
      content: {
        entryType: "TimelineTimelineModule",
        items: moduleItems.map((result) => ({
          entryId: `module-${result.rest_id}`,
          item: {
            itemContent: { tweet_results: { result } },
          },
        })),
      },
    });
  }
  if (cursor) {
    entries.push({
      entryId: "cursor-bottom-0",
      content: {
        entryType: "TimelineTimelineCursor",
        cursorType: "Bottom",
        value: cursor,
      },
    });
  }
  return {
    data: {
      home: {
        home_timeline_urt: {
          instructions: [{ type: "TimelineAddEntries", entries }],
        },
      },
    },
  };
}

export function post(overrides = {}) {
  return {
    id: "1",
    sourceId: "1",
    kind: "original",
    createdAt: 1_000,
    contentCreatedAt: 1_000,
    text: "hello",
    author: { id: "u1", screenName: "ada", name: "Ada", avatar: "" },
    media: [],
    metrics: { replies: 0, reposts: 0, likes: 0, views: 0 },
    liked: false,
    repostedBy: null,
    quotedPostId: null,
    quotedPost: null,
    ...overrides,
  };
}

export function quotedSnapshot(overrides = {}) {
  return {
    id: "p",
    text: "launch photo",
    author: { id: "u-nasa", screenName: "nasa", name: "NASA", avatar: "" },
    media: [{ type: "photo", url: "https://pbs.twimg.com/media/rocket.jpg", previewUrl: "https://pbs.twimg.com/media/rocket.jpg", width: 800, height: 1800, alt: "rocket" }],
    createdAt: 500,
    metrics: { replies: 1, reposts: 2, likes: 9, views: 0 },
    liked: false,
    kind: "original",
    ...overrides,
  };
}
