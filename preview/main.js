import { patchLikeButtons, renderReader, updateReplyCounter } from "../src/content/render.js";
import { captureScrollAnchor, restoreScrollAnchor } from "../src/lib/scrollAnchor.js";

const now = Date.parse("2026-12-12T18:00:00Z");

function svg(width, height, label, color) {
  const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${color}"/><text x="24" y="64" fill="#f4efe6" font-size="42" font-family="Georgia, serif">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(markup)}`;
}

const tallRocket = svg(800, 1800, "Tall rocket", "#14302e");
const plume = svg(1200, 700, "Plume", "#3d3428");

function imageUrl(url) {
  if (typeof url === "string" && url.startsWith("data:image/")) return url;
  return null;
}

const rocket = {
  id: "rocket",
  text: "Liftoff. The vehicle cleared the tower and the long exposure makes the booster look like it fills the frame.",
  author: { id: "nasa", screenName: "nasa", name: "NASA", avatar: "" },
  media: [{ type: "photo", url: tallRocket, previewUrl: tallRocket, width: 800, height: 1800, alt: "A tall rocket on the pad" }],
  createdAt: now - 26 * 3600 * 1000,
  metrics: { replies: 40, reposts: 12, likes: 980, views: 0 },
  liked: false,
  kind: "original",
};

const state = {
  items: [
    {
      type: "post",
      id: "a",
      abbreviated: false,
      post: {
        id: "a",
        sourceId: "a",
        kind: "original",
        createdAt: now - 5 * 3600 * 1000,
        contentCreatedAt: now - 5 * 3600 * 1000,
        text: "Range is green. The next window opens after sunset, and the stack is already on the transporter.",
        author: { id: "ada", screenName: "ada", name: "Ada", avatar: "" },
        media: [{ type: "photo", url: plume, previewUrl: plume, width: 1200, height: 700, alt: "Exhaust plume" }],
        metrics: { replies: 3, reposts: 1, likes: 18, views: 0 },
        liked: false,
        repostedBy: null,
        quotedPostId: null,
        quotedPost: null,
      },
    },
    {
      type: "threadGroup",
      id: "thread:t1",
      posts: [
        {
          id: "t1",
          sourceId: "t1",
          kind: "original",
          createdAt: now - 4.5 * 3600 * 1000,
          contentCreatedAt: now - 4.5 * 3600 * 1000,
          text: "Thread part one. The count is short on purpose, under 280, and the next part should stay with it.",
          author: { id: "ada", screenName: "ada", name: "Ada", avatar: "" },
          media: [],
          metrics: { replies: 1, reposts: 0, likes: 3, views: 0 },
          liked: false,
          repostedBy: null,
          quotedPostId: null,
          quotedPost: null,
          conversationId: "t1",
        },
        {
          id: "t2",
          sourceId: "t2",
          kind: "original",
          createdAt: now - 4.2 * 3600 * 1000,
          contentCreatedAt: now - 4.2 * 3600 * 1000,
          text: "Part two, still Ada, even though other posts would have landed between these on the raw timeline.",
          author: { id: "ada", screenName: "ada", name: "Ada", avatar: "" },
          media: [],
          metrics: { replies: 0, reposts: 0, likes: 5, views: 0 },
          liked: false,
          repostedBy: null,
          quotedPostId: null,
          quotedPost: null,
          replyToStatusId: "t1",
          conversationId: "t1",
        },
        {
          id: "t3",
          sourceId: "t3",
          kind: "quote",
          createdAt: now - 3.6 * 3600 * 1000,
          contentCreatedAt: now - 3.6 * 3600 * 1000,
          text: "Part three quotes the launch photo without leaving the thread.",
          author: { id: "ada", screenName: "ada", name: "Ada", avatar: "" },
          media: [],
          metrics: { replies: 0, reposts: 0, likes: 1, views: 0 },
          liked: false,
          repostedBy: null,
          quotedPostId: "rocket",
          quotedPost: rocket,
          replyToStatusId: "t2",
          conversationId: "t1",
        },
      ],
    },
    {
      type: "quoteGroup",
      id: "group:rocket",
      targetId: "rocket",
      abbreviated: true,
      comments: [
        {
          id: "q1",
          kind: "quote",
          createdAt: now - 3 * 3600 * 1000,
          contentCreatedAt: now - 3 * 3600 * 1000,
          text: "That exposure is doing a lot of work. The tower lights are still visible at the bottom.",
          author: { id: "grace", screenName: "grace", name: "Grace", avatar: "" },
          media: [],
          metrics: { replies: 1, reposts: 0, likes: 6, views: 0 },
          liked: true,
          repostedBy: null,
          quotedPostId: "rocket",
          quotedPost: rocket,
        },
        {
          id: "q2",
          kind: "quote",
          createdAt: now - 2 * 3600 * 1000,
          contentCreatedAt: now - 2 * 3600 * 1000,
          text: "Second comment on the same post. The reader should show this above the quote, not as a second copy of the rocket.",
          author: { id: "bea", screenName: "bea", name: "Bea", avatar: "" },
          media: [],
          metrics: { replies: 0, reposts: 0, likes: 2, views: 0 },
          liked: false,
          repostedBy: { id: "fan", screenName: "fan", name: "Fan" },
          quotedPostId: "rocket",
          quotedPost: rocket,
        },
      ],
      quotedPost: rocket,
    },
  ],
  sortOrder: "oldest",
  sidebar: "wide",
  caughtUp: false,
  retentionDays: 5,
  initialWindowHours: 6,
  loading: false,
  statusText: "Pulled 2 posts.",
  errorText: "",
  windowLabel: "Showing Dec 12, 12:00 PM – 6:00 PM",
  droppedCount: 4,
  signature: {
    timeline: "live",
    like: "live",
    unlike: "live",
    reply: "live",
    auth: "captured",
    csrf: true,
  },
  expandedQuotes: {},
  expandedMedia: {},
  replyingId: null,
  drafts: {},
  replyNotes: {},
  now,
  watermark: now,
  storageWarning: "",
};

const root = document.getElementById("xfr-root");

const handlers = {
  onClose: () => {},
  onPull: () => {
    state.loading = !state.loading;
    state.statusText = state.loading ? "Pulling unread posts…" : "Pulled 2 posts.";
    draw();
  },
  onToggleSidebar: () => {
    state.sidebar = state.sidebar === "narrow" ? "wide" : "narrow";
    draw();
  },
  onOpenLoadOlder: () => {
    state.sidebar = "wide";
    draw();
    root.querySelector('.xfr-older input[type="number"]')?.focus();
  },
  onOpenConnection: () => {
    state.sidebar = "wide";
    state.connectionOpen = true;
    state.aboutOpen = false;
    draw();
  },
  onOpenAbout: () => {
    state.sidebar = "wide";
    state.aboutOpen = !state.aboutOpen;
    state.connectionOpen = false;
    draw();
  },
  onToggleSort: () => {
    state.sortOrder = state.sortOrder === "oldest" ? "newest" : "oldest";
    state.items = [...state.items].reverse();
    draw();
  },
  onRetention: (days) => {
    state.retentionDays = days;
    draw();
  },
  onInitialWindow: (hours) => {
    state.initialWindowHours = hours;
    draw();
  },
  onLoadOlder: (hours) => {
    state.statusText = `Would load ${hours}h older.`;
    state.errorText = "";
    draw();
  },
  onLoadSince: (value) => {
    state.statusText = value ? `Since ${value}` : "Pick a date to load back to.";
    state.errorText = "";
    draw();
  },
  onLike: (id) => {
    const flip = (post) => (post && post.id === id ? { ...post, liked: !post.liked, metrics: { ...post.metrics, likes: Math.max(0, post.metrics.likes + (post.liked ? -1 : 1)) } } : post);
    state.items = state.items.map((item) => {
      if (item.type === "quoteGroup") {
        return {
          ...item,
          comments: item.comments.map(flip),
          quotedPost: flip(item.quotedPost),
        };
      }
      if (item.type === "threadGroup") {
        return { ...item, posts: item.posts.map((part) => flip({ ...part, quotedPost: flip(part.quotedPost) })) };
      }
      return { ...item, post: flip(item.post) };
    });
    let liked = false;
    let likes = 0;
    const visit = (post) => {
      if (post?.id === id) {
        liked = post.liked;
        likes = post.metrics.likes;
      }
    };
    for (const item of state.items) {
      if (item.type === "quoteGroup") {
        for (const comment of item.comments) visit(comment);
        visit(item.quotedPost);
      } else if (item.type === "threadGroup") {
        for (const part of item.posts) {
          visit(part);
          visit(part.quotedPost);
        }
      } else {
        visit(item.post);
        visit(item.post?.quotedPost);
      }
    }
    patchLikeButtons(root, id, { liked, likes });
  },
  onReply: (id, text) => {
    state.replyNotes = { ...state.replyNotes, [id]: text.trim() ? "Reply sent." : "Write a reply first." };
    state.replyingId = null;
    draw();
  },
  onToggleQuote: (id) => {
    state.expandedQuotes = { ...state.expandedQuotes, [id]: !state.expandedQuotes[id] };
    draw();
  },
  onToggleMedia: (key) => {
    state.expandedMedia = { ...state.expandedMedia, [key]: !state.expandedMedia[key] };
    draw();
  },
  onStartReply: (id) => {
    state.replyingId = id;
    draw();
  },
  onCancelReply: () => {
    state.replyingId = null;
    draw();
  },
  onDraft: (id, text) => {
    state.drafts = { ...state.drafts, [id]: text };
    updateReplyCounter(root, id, text);
  },
  onScan: () => {
    state.statusText = "Scanned X's scripts.";
    draw();
  },
  onResetWatermark: () => {
    state.watermark = null;
    state.statusText = "Caught-up time cleared.";
    draw();
  },
  onClearSignatures: () => {
    state.signature = { ...state.signature, timeline: "missing" };
    draw();
  },
};

function draw() {
  const feed = root.querySelector(".xfr-feed");
  const anchor = captureScrollAnchor(feed);
  renderReader(root, state, handlers, { imageUrl });
  restoreScrollAnchor(root.querySelector(".xfr-feed"), anchor);
}

draw();
