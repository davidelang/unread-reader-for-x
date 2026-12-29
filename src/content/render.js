import { replyCounterLabel, replyLength, STANDARD_REPLY_LIMIT } from "../lib/actions.js";
import { isRankedView, viewHeading } from "../lib/views.js";
import { combinedQuotesLabel, groupedThreadsLabel } from "../lib/statusLine.js";
import { shouldBlockMiddleAutoscroll, statusClickUrl } from "../lib/statusClick.js";
import { READER_VERSION } from "../lib/version.js";
import { isUnpackedBuild } from "../lib/buildChannel.js";
import { biggerAvatar, formatCount, isTallMedia, linkifyParts, safeMediaUrl, statusUrl } from "../lib/text.js";
import { sanitizeLinks } from "../lib/links.js";
import { formatClock, formatRelative } from "../lib/time.js";
import { disposeReaderVideos, removeOrphanedSpeedControllers, watchSpeedControllers } from "./videoCleanup.js";

const SOURCE_LABEL = {
  live: "captured from X",
  bundle: "found in X scripts",
  fallback: "built-in fallback",
  missing: "not seen yet",
  captured: "captured from X",
  "public-fallback": "public web client",
};

export const TIMELINE_MISSING_BANNER =
  "The reader has not seen X's Following request yet. Click Following and scroll once, or scan X's scripts, then pull unread.";
export const TIMELINE_FALLBACK_BANNER =
  "Using a built-in query id. If the pull fails, scroll the Following tab so the reader can learn the current one.";

export function sourceLabel(value) {
  return SOURCE_LABEL[value] || value || "not seen yet";
}

export function connectionValueText(signature) {
  const sig = signature || {};
  return {
    timeline: sourceLabel(sig.timeline),
    forYou: sourceLabel(sig.forYou),
    relevant: sourceLabel(sig.relevant),
    like: sourceLabel(sig.like),
    unlike: sourceLabel(sig.unlike),
    reply: sourceLabel(sig.reply),
    note: sourceLabel(sig.note),
    auth: sourceLabel(sig.auth),
    csrf: sig.csrf ? "present" : "missing",
    version: READER_VERSION,
  };
}

export function timelineBannerText(signature, view) {
  const status =
    view === "for-you" ? signature?.forYou : view === "following-relevant" ? signature?.relevant : signature?.timeline;
  if (status === "missing" || !status) return TIMELINE_MISSING_BANNER;
  if (status === "fallback") return TIMELINE_FALLBACK_BANNER;
  return "";
}

/** Text the Connection panel and timeline warning actually show. */
export function quietChromeKey(signature, errorText) {
  return JSON.stringify({
    values: connectionValueText(signature),
    banner: errorText ? "" : timelineBannerText(signature),
  });
}

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = String(value);
    else if (key === "onClick") node.addEventListener("click", value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null || child === false) continue;
    node.append(child);
  }
  return node;
}

function avatarSrc(user, imageUrl) {
  if (!user?.avatar) return null;
  const bigger = biggerAvatar(user.avatar);
  if (bigger) return imageUrl(bigger) || bigger;
  return imageUrl(user.avatar);
}

function renderAvatar(doc, user, imageUrl) {
  const src = avatarSrc(user, imageUrl);
  if (src) return el(doc, "img", { class: "xfr-avatar", src, alt: "" });
  const letter = (user?.name || user?.screenName || "?").slice(0, 1).toUpperCase();
  return el(doc, "span", { class: "xfr-avatar xfr-avatar-fallback", text: letter, "aria-hidden": "true" });
}

function timeLink(doc, when, createdAt, href) {
  if (!when) return null;
  if (!href) return doc.createTextNode(when);
  return el(doc, "a", {
    class: "xfr-time",
    href,
    target: "_blank",
    rel: "noopener noreferrer",
    text: when,
    title: formatClock(createdAt),
  });
}

function renderAuthor(doc, user, createdAt, now, imageUrl, href) {
  const name = user?.name || user?.screenName || "Post";
  const handle = user?.screenName ? `@${user.screenName}` : "";
  const when = formatRelative(createdAt, now);
  const line = el(doc, "p", { class: "xfr-handle", title: formatClock(createdAt) });
  if (handle) line.append(doc.createTextNode(handle));
  if (handle && when) line.append(doc.createTextNode(" · "));
  const time = timeLink(doc, when, createdAt, href);
  if (time) line.append(time);
  return el(doc, "div", { class: "xfr-author" }, [
    renderAvatar(doc, user, imageUrl),
    el(doc, "div", {}, [el(doc, "p", { class: "xfr-name", text: name }), line]),
  ]);
}

function bindStatusSurface(node, href) {
  if (!href) return;
  node.dataset.statusUrl = href;
  node.addEventListener("mousedown", (event) => {
    if (!shouldBlockMiddleAutoscroll(event, node)) return;
    event.preventDefault();
  });
  const openFrom = (event) => {
    const url = statusClickUrl(event, node);
    if (!url) return;
    event.preventDefault();
    event.stopPropagation();
    const view = event.view || node.ownerDocument?.defaultView;
    if (typeof view?.open === "function") view.open(url, "_blank", "noopener,noreferrer");
  };
  node.addEventListener("click", openFrom);
  node.addEventListener("auxclick", openFrom);
}

function renderText(doc, text, className) {
  const paragraph = el(doc, "p", { class: className || "xfr-text" });
  for (const part of linkifyParts(text || "")) {
    if (part.type === "link") {
      paragraph.append(
        el(doc, "a", {
          href: part.href,
          text: part.text,
          target: "_blank",
          rel: "noopener noreferrer",
        }),
      );
    } else {
      paragraph.append(doc.createTextNode(part.text));
    }
  }
  return paragraph;
}

/**
 * Link summaries below a post's text: destination domain and URL, bold title,
 * and description / first lines when X attached a card. Links without card
 * data show a compact strip with the resolved destination instead of t.co.
 */
function renderLinks(doc, rawLinks, imageUrl) {
  const links = sanitizeLinks(rawLinks);
  if (!links.length) return null;
  const list = el(doc, "div", { class: "xfr-links" });
  for (const link of links) {
    const rich = Boolean(link.title || link.description);
    const anchor = el(doc, "a", {
      class: rich ? "xfr-link" : "xfr-link xfr-link-bare",
      href: link.url,
      target: "_blank",
      rel: "noopener noreferrer",
      title: link.url,
      "data-link-kind": link.kind || "link",
    });
    const image = link.image ? imageUrl(link.image) || link.image : null;
    if (rich && image) {
      anchor.append(el(doc, "img", { class: "xfr-link-image", src: image, alt: "", loading: "lazy" }));
    }
    const body = el(doc, "span", { class: "xfr-link-body" });
    const site = link.domain || link.display;
    if (rich) {
      body.append(el(doc, "span", { class: "xfr-link-site", text: site }));
      if (link.title) body.append(el(doc, "span", { class: "xfr-link-title", text: link.title }));
      if (link.description) body.append(el(doc, "span", { class: "xfr-link-desc", text: link.description }));
      if (link.display && link.display !== site && link.kind !== "article") {
        body.append(el(doc, "span", { class: "xfr-link-url", text: link.display }));
      }
    } else {
      body.append(el(doc, "span", { class: "xfr-link-site", text: "Link" }));
      body.append(el(doc, "span", { class: "xfr-link-url", text: link.display || link.url }));
    }
    anchor.append(body);
    list.append(anchor);
  }
  return list;
}

function heart(doc, filled) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M12 20s-7-4.4-7-9a4 4 0 0 1 7-2 4 4 0 0 1 7 2c0 4.6-7 9-7 9z");
  path.setAttribute("fill", filled ? "currentColor" : "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.7");
  svg.append(path);
  return svg;
}

function statusLink(doc, post) {
  const href = statusUrl(post.author?.screenName, post.id);
  if (!href) return null;
  return el(doc, "a", {
    class: "xfr-action",
    href,
    target: "_blank",
    rel: "noopener noreferrer",
    text: "Open",
  });
}

function renderActions(doc, post, handlers, { disabled = false } = {}) {
  const liked = Boolean(post.liked);
  return el(doc, "div", { class: "xfr-actions" }, [
    el(
      doc,
      "button",
      {
        type: "button",
        class: liked ? "xfr-action is-liked" : "xfr-action",
        "aria-pressed": liked ? "true" : "false",
        disabled,
        "data-like-for": post.id,
        onClick: () => handlers.onLike(post.id),
      },
      [
        heart(doc, liked),
        el(doc, "span", { class: "xfr-like-label", text: liked ? "Unlike" : "Like" }),
        el(doc, "span", { class: "xfr-count", text: formatCount(post.metrics?.likes) }),
      ],
    ),
    el(doc, "button", {
      type: "button",
      class: "xfr-action",
      text: "Reply",
      disabled,
      onClick: () => handlers.onStartReply(post.id),
    }),
    statusLink(doc, post),
    el(doc, "span", { class: "xfr-quiet", text: `${formatCount(post.metrics?.replies)} replies` }),
  ]);
}

function renderComposer(doc, post, state, handlers) {
  const draft = state.drafts?.[post.id] || "";
  const textarea = el(doc, "textarea", {
    "data-reply-for": post.id,
    placeholder: "Reply",
  });
  textarea.value = draft;
  textarea.addEventListener("input", () => handlers.onDraft(post.id, textarea.value));
  const count = replyLength(draft);
  const form = el(doc, "form", { class: "xfr-composer" }, [
    textarea,
    el(doc, "div", { class: "xfr-composer-row" }, [
      el(doc, "button", { type: "submit", class: "xfr-button", text: "Send reply" }),
      el(doc, "button", {
        type: "button",
        class: "xfr-ghost",
        text: "Cancel",
        onClick: () => handlers.onCancelReply(),
      }),
      el(doc, "span", {
        class: count > STANDARD_REPLY_LIMIT ? "xfr-quiet xfr-reply-count is-long" : "xfr-quiet xfr-reply-count",
        text: replyCounterLabel(draft),
      }),
    ]),
  ]);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    handlers.onReply(post.id, textarea.value);
  });
  return form;
}

function reserveMediaSize(node, media) {
  const width = Number(media?.width);
  const height = Number(media?.height);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  node.setAttribute("width", String(Math.round(width)));
  node.setAttribute("height", String(Math.round(height)));
  node.style.aspectRatio = `${width} / ${height}`;
}

/** Update like buttons without rebuilding the feed, so scroll position stays put. */
function cssEscape(value) {
  const text = String(value);
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(text);
  return text.replace(/(["\\])/g, "\\$&");
}

/** Refresh the reply counter in place so typing does not rebuild the feed. */
export function updateReplyCounter(root, postId, text) {
  if (!root || postId == null) return;
  removeOrphanedSpeedControllers(root);
  const textarea = root.querySelector(`textarea[data-reply-for="${cssEscape(postId)}"]`);
  const count = textarea?.parentElement?.querySelector(".xfr-reply-count");
  if (!count) return;
  count.textContent = replyCounterLabel(text);
  count.classList.toggle("is-long", replyLength(text) > STANDARD_REPLY_LIMIT);
}

export function patchLikeButtons(root, tweetId, { liked, likes }) {
  if (!root || tweetId == null) return;
  removeOrphanedSpeedControllers(root);
  const selector = `[data-like-for="${cssEscape(tweetId)}"]`;
  for (const button of root.querySelectorAll(selector)) {
    button.classList.toggle("is-liked", Boolean(liked));
    button.setAttribute("aria-pressed", liked ? "true" : "false");
    const label = button.querySelector(".xfr-like-label");
    if (label) label.textContent = liked ? "Unlike" : "Like";
    const count = button.querySelector(".xfr-count");
    if (count) count.textContent = formatCount(likes);
    const path = button.querySelector("path");
    if (path) path.setAttribute("fill", liked ? "currentColor" : "none");
  }
}

function renderMedia(doc, media, postId, state, handlers, imageUrl, { thumbs = false } = {}) {
  const items = (media || [])
    .map((item) => ({
      ...item,
      url: imageUrl(item.url),
      previewUrl: imageUrl(item.previewUrl || item.url),
    }))
    .filter((item) => item.url || item.previewUrl);
  if (items.length === 0) return null;
  if (thumbs) {
    const strip = el(doc, "div", { class: "xfr-thumbs" });
    for (const item of items) {
      const src = item.previewUrl || item.url;
      if (!src) continue;
      const thumb = el(doc, "img", { src, alt: item.alt || "" });
      reserveMediaSize(thumb, item);
      strip.append(thumb);
    }
    return strip.childNodes.length ? strip : null;
  }
  const grid = el(doc, "div", { class: items.length > 1 ? "xfr-media is-grid" : "xfr-media" });
  items.forEach((item, index) => {
    const key = `${postId}:${index}`;
    const expanded = Boolean(state.expandedMedia?.[key]);
    const figure = el(doc, "figure", {
      class: expanded ? "xfr-figure is-expanded" : "xfr-figure",
      "data-tall": isTallMedia(item) ? "true" : "false",
    });
    if ((item.type === "video" || item.type === "animated_gif") && item.url) {
      const video = el(doc, "video", { src: item.url, preload: "metadata" });
      if (item.previewUrl) video.poster = item.previewUrl;
      if (item.type === "video") video.controls = true;
      if (item.type === "animated_gif") {
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
      }
      reserveMediaSize(video, item);
      // Give each video its own containing block. Video Speed Controller inserts
      // an absolutely positioned controller here and calculates its position once.
      figure.append(el(doc, "div", { class: "xfr-video-frame" }, [video]));
    } else if (item.url || item.previewUrl) {
      const image = el(doc, "img", { src: item.url || item.previewUrl, alt: item.alt || "" });
      reserveMediaSize(image, item);
      figure.append(image);
    }
    const tall = isTallMedia(item);
    if (tall || expanded) {
      figure.append(
        el(doc, "button", {
          type: "button",
          class: "xfr-text-button",
          text: expanded ? "Collapse image" : "Expand image",
          onClick: (event) => {
            event.stopPropagation();
            handlers.onToggleMedia(key);
          },
        }),
      );
      figure.addEventListener("click", (event) => {
        if (event.target.closest("button, a, video, vsc-controller, .vsc-controller")) return;
        handlers.onToggleMedia(key);
      });
    }
    grid.append(figure);
  });
  return grid;
}

function renderQuoted(doc, quoted, targetId, state, handlers, imageUrl, abbreviated) {
  const expanded = Boolean(state.expandedQuotes?.[targetId]);
  const showFull = !abbreviated || expanded;
  const article = el(doc, "article", {
    class: showFull ? "xfr-quoted" : "xfr-quoted xfr-abbreviated",
    "data-quoted-id": targetId || quoted?.id || "",
    "data-abbreviated": abbreviated && !expanded ? "true" : "false",
  });
  if (!quoted) {
    article.append(el(doc, "p", { class: "xfr-quiet", text: "Quoted post is unavailable." }));
    return article;
  }
  const quotedHref = statusUrl(quoted.author?.screenName, quoted.id);
  article.append(renderAuthor(doc, quoted.author, quoted.createdAt, state.now, imageUrl, quotedHref));
  bindStatusSurface(article, quotedHref);
  article.append(renderText(doc, quoted.text, showFull ? "xfr-text" : "xfr-text xfr-clamp"));
  if (showFull) {
    const quotedLinks = renderLinks(doc, quoted.links, imageUrl);
    if (quotedLinks) article.append(quotedLinks);
  }
  const media = renderMedia(doc, quoted.media, quoted.id, state, handlers, imageUrl, { thumbs: !showFull });
  if (media) article.append(media);
  if (abbreviated) {
    article.append(
      el(doc, "button", {
        type: "button",
        class: "xfr-text-button",
        text: expanded ? "Collapse post" : "Show full post",
        onClick: () => handlers.onToggleQuote(targetId),
      }),
    );
  }
  article.append(renderActions(doc, quoted, handlers, { disabled: state.loading }));
  if (showFull && state.replyingId === quoted.id) article.append(renderComposer(doc, quoted, state, handlers));
  if (state.replyNotes?.[quoted.id]) {
    article.append(el(doc, "p", { class: "xfr-note", text: state.replyNotes[quoted.id] }));
  }
  return article;
}

function renderPostBody(doc, post, state, handlers, imageUrl, { includeQuote = true, abbreviated = false } = {}) {
  const href = statusUrl(post.author?.screenName, post.id);
  const block = el(doc, "div", { class: "xfr-post", "data-post-id": post.id });
  bindStatusSurface(block, href);
  if (post.repostedBy) {
    const who = post.repostedBy.name || post.repostedBy.screenName || "someone";
    const handle = post.repostedBy.screenName ? `@${post.repostedBy.screenName}` : "";
    const when = formatRelative(post.createdAt, state.now);
    const line = el(doc, "p", { class: "xfr-repost" });
    line.append(doc.createTextNode(`Reposted by ${who}${handle ? ` ${handle}` : ""}`));
    if (when) {
      line.append(doc.createTextNode(" · "));
      const time = timeLink(doc, when, post.createdAt, href);
      if (time) line.append(time);
    }
    block.append(line);
  }
  block.append(renderAuthor(doc, post.author, post.contentCreatedAt || post.createdAt, state.now, imageUrl, href));
  block.append(renderText(doc, post.text));
  const links = renderLinks(doc, post.links, imageUrl);
  if (links) block.append(links);
  const media = renderMedia(doc, post.media, post.id, state, handlers, imageUrl);
  if (media) block.append(media);
  block.append(renderActions(doc, post, handlers, { disabled: state.loading }));
  if (state.replyingId === post.id) block.append(renderComposer(doc, post, state, handlers));
  if (state.replyNotes?.[post.id]) block.append(el(doc, "p", { class: "xfr-note", text: state.replyNotes[post.id] }));
  if (includeQuote && post.kind === "quote") {
    block.append(
      renderQuoted(doc, post.quotedPost, post.quotedPostId, state, handlers, imageUrl, abbreviated),
    );
  }
  return block;
}

function renderThread(doc, item, state, handlers, imageUrl) {
  const posts = item.posts || [];
  const section = el(doc, "section", {
    class: "xfr-card xfr-thread",
    "data-item-id": item.id,
  });
  const countLabel = posts.length === 1 ? "1 post" : `${posts.length} posts`;
  const title = item.kind === "conversation" ? "Conversation" : "Thread";
  if (item.kind === "conversation") section.classList.add("xfr-conversation");
  section.append(el(doc, "p", { class: "xfr-thread-label", text: `${title} · ${countLabel}` }));
  const parts = el(doc, "div", { class: "xfr-thread-parts" });
  posts.forEach((part, index) => {
    const piece = el(doc, "div", { class: "xfr-thread-part" });
    piece.append(el(doc, "p", { class: "xfr-thread-index", text: `${index + 1}/${posts.length}` }));
    piece.append(
      renderPostBody(doc, part, state, handlers, imageUrl, { abbreviated: Boolean(part.abbreviated) }),
    );
    parts.append(piece);
  });
  section.append(parts);
  return section;
}

function renderItem(doc, item, state, handlers, imageUrl) {
  if (item.type === "threadGroup") return renderThread(doc, item, state, handlers, imageUrl);
  if (item.type === "quoteGroup") {
    const section = el(doc, "section", {
      class: "xfr-card xfr-group",
      "data-item-id": item.id,
    });
    const comments = el(doc, "div", { class: "xfr-comments" });
    for (const comment of item.comments) {
      const commentNode = el(doc, "div", { class: "xfr-comment" });
      commentNode.append(renderPostBody(doc, comment, state, handlers, imageUrl, { includeQuote: false }));
      comments.append(commentNode);
    }
    section.append(comments);
    section.append(el(doc, "p", { class: "xfr-quoting", text: "Quoting" }));
    section.append(
      renderQuoted(
        doc,
        item.quotedPost,
        item.targetId,
        state,
        handlers,
        imageUrl,
        Boolean(item.abbreviated),
      ),
    );
    return section;
  }
  const article = el(doc, "article", {
    class: "xfr-card",
    "data-item-id": item.id,
    "data-kind": item.post?.kind || "original",
    "data-abbreviated": item.abbreviated ? "true" : "false",
  });
  article.append(
    renderPostBody(doc, item.post, state, handlers, imageUrl, { abbreviated: Boolean(item.abbreviated) }),
  );
  return article;
}

function renderSelect(doc, { label, value, options, onChange, disabled }) {
  const select = el(doc, "select", { disabled });
  for (const option of options) {
    const node = el(doc, "option", { value: String(option.value), text: option.label });
    if (String(option.value) === String(value)) node.selected = true;
    select.append(node);
  }
  select.addEventListener("change", () => onChange(select.value));
  return el(doc, "label", { class: "xfr-field" }, [el(doc, "span", { text: label }), select]);
}

function renderConnection(doc, state, handlers) {
  const values = connectionValueText(state.signature);
  const rows = [
    ["timeline", "Following recent"],
    ["forYou", "For you"],
    ["relevant", "Following relevant"],
    ["like", "Like"],
    ["unlike", "Unlike"],
    ["reply", "Reply"],
    ["note", "Long reply"],
    ["auth", "Auth header"],
    ["csrf", "Session cookie"],
    ["version", "Version"],
  ];
  const list = el(doc, "div", { class: "xfr-sig" });
  for (const [key, label] of rows) {
    list.append(el(doc, "span", { text: label }));
    list.append(el(doc, "span", { text: values[key], "data-connection-value": key }));
  }
  const details = el(doc, "details", { class: "xfr-details xfr-connection" }, [
    el(doc, "summary", { text: "Connection" }),
    list,
    el(doc, "div", { class: "xfr-sig-actions" }, [
      el(doc, "button", { type: "button", class: "xfr-ghost", text: "Scan X scripts", onClick: () => handlers.onScan() }),
      el(doc, "button", {
        type: "button",
        class: "xfr-ghost",
        text: "Reset caught-up time",
        onClick: () => handlers.onResetWatermark(),
      }),
      el(doc, "button", {
        type: "button",
        class: "xfr-ghost",
        text: "Clear saved signatures",
        onClick: () => handlers.onClearSignatures(),
      }),
      el(doc, "button", {
        type: "button",
        class: "xfr-ghost",
        text: "Copy diagnostics",
        onClick: () => handlers.onCopyDiagnostics?.(),
      }),
      el(doc, "button", {
        type: "button",
        class: "xfr-ghost",
        text: "Copy topic metadata",
        onClick: () => handlers.onCopyTopicMetadata?.(),
      }),
    ]),
  ]);
  return details;
}

/**
 * Update Connection values and the timeline warning without touching the feed.
 * Returns true when displayed text changed.
 */
export function patchQuietChrome(root, { signature, errorText } = {}) {
  if (!root) return false;
  removeOrphanedSpeedControllers(root);
  let changed = false;
  const values = connectionValueText(signature);
  for (const [key, text] of Object.entries(values)) {
    const node = root.querySelector(`[data-connection-value="${key}"]`);
    if (!node || node.textContent === text) continue;
    node.textContent = text;
    changed = true;
  }
  if (!errorText) {
    const next = timelineBannerText(signature);
    const banner = root.querySelector("[data-xfr-timeline-banner]");
    if (!next) {
      if (banner) {
        banner.remove();
        changed = true;
      }
    } else if (!banner) {
      const notes = root.querySelector(".xfr-feed-status");
      if (notes) {
        const node = root.ownerDocument.createElement("p");
        node.className = "xfr-banner is-warn";
        node.setAttribute("data-xfr-timeline-banner", "true");
        node.textContent = next;
        notes.insertBefore(node, notes.querySelector(".xfr-status"));
        changed = true;
      }
    } else if (banner.textContent !== next) {
      banner.textContent = next;
      changed = true;
    }
  }
  return changed;
}

function questionIcon(doc) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  const circle = doc.createElementNS("http://www.w3.org/2000/svg", "circle");
  circle.setAttribute("cx", "12");
  circle.setAttribute("cy", "12");
  circle.setAttribute("r", "8");
  circle.setAttribute("fill", "none");
  circle.setAttribute("stroke", "currentColor");
  circle.setAttribute("stroke-width", "1.8");
  const mark = doc.createElementNS("http://www.w3.org/2000/svg", "text");
  mark.setAttribute("x", "12");
  mark.setAttribute("y", "16.5");
  mark.setAttribute("text-anchor", "middle");
  mark.setAttribute("font-size", "13");
  mark.setAttribute("font-weight", "700");
  mark.setAttribute("fill", "currentColor");
  mark.textContent = "?";
  svg.append(circle, mark);
  return svg;
}

function externalLink(doc, href, text) {
  return el(doc, "a", { href, target: "_blank", rel: "noopener noreferrer", text });
}

function renderAbout(doc, state) {
  const summary = el(doc, "summary", { title: "About", "aria-label": "About" });
  summary.append(questionIcon(doc), doc.createTextNode("About"));
  const body = el(doc, "div", { class: "xfr-about-body" }, [
    el(doc, "p", { class: "xfr-about-title", text: `Unread Reader for X ${READER_VERSION}` }),
    el(doc, "p", { text: "Independent open-source extension, not affiliated with X Corp." }),
    el(doc, "p", { class: "xfr-side-label", text: "Source" }),
    externalLink(doc, "https://unread-reader-for-x.lang.hm/", "unread-reader-for-x.lang.hm"),
    externalLink(doc, "https://github.com/davidelang/unread-reader-for-x", "github.com/davidelang/unread-reader-for-x"),
    el(doc, "p", { class: "xfr-side-label", text: "Support / Optional Tips" }),
    el(doc, "p", { text: "Voluntary tips to the author, not Google." }),
    externalLink(doc, "https://paypal.me/todlang", "PayPal"),
    el(doc, "p", { text: "PayPal keeps $0.51 of a $1 donation, so a larger tip or Zelle goes further." }),
    el(doc, "p", { text: "Zelle: david@lang.hm (no fees)." }),
    el(doc, "p", { class: "xfr-side-label", text: "Privacy" }),
    el(doc, "p", {
      text: "I don't need your data, I don't want your data, and this extension sends nothing to me or any third party. Seen post IDs, watermarks, and settings stay locally in your browser, and requests only go to x.com using your existing session. If you send me a diagnostic bundle, I may anonymize it and use it as a test case in the public repo.",
    }),
    externalLink(
      doc,
      "https://unread-reader-for-x.lang.hm/privacy/",
      "Privacy policy",
    ),
  ]);
  const details = el(doc, "details", { class: "xfr-details xfr-about" }, [summary, body]);
  if (state.aboutOpen) details.open = true;
  return details;
}

function svgIcon(doc, paths) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "20");
  svg.setAttribute("height", "20");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", "currentColor");
    path.setAttribute("stroke-width", "1.8");
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    svg.append(path);
  }
  return svg;
}

const ICONS = {
  expand: ["M9 6l6 6-6 6"],
  collapse: ["M15 6l-6 6 6 6"],
  pull: ["M12 4v10", "M8 10l4 4 4-4", "M5 19h14"],
  sortOldest: ["M6 5v14", "M3.5 16.5L6 19l2.5-2.5", "M11 7h4", "M11 12h7", "M11 17h10"],
  sortNewest: ["M6 19V5", "M3.5 7.5L6 5l2.5 2.5", "M11 7h10", "M11 12h7", "M11 17h4"],
  sortRanked: ["M8 7h11", "M8 12h7", "M8 17h4", "M4 7v10"],
  older: ["M12 7v5l3 2", "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z"],
  connection: ["M8 8h8v8H8z", "M12 4v4", "M12 16v4", "M4 12h4", "M16 12h4"],
  native: ["M7 7l10 10", "M17 7L7 17"],
  advanced: ["M4 7h10", "M18 7h2", "M4 17h4", "M12 17h8", "M16 5v4", "M10 15v4"],
  testing: ["M9 3h6", "M10 3v6l-5 9a2 2 0 0 0 1.8 3h10.4a2 2 0 0 0 1.8-3l-5-9V3", "M7.5 15h9"],
};

function iconButton(doc, { label, className, onClick, icon, disabled = false, pressed = null, data = {} }) {
  return el(
    doc,
    "button",
    {
      type: "button",
      class: className,
      title: label,
      "aria-label": label,
      "aria-pressed": pressed == null ? null : String(Boolean(pressed)),
      disabled,
      onClick,
      ...data,
    },
    [icon === "about" ? questionIcon(doc) : svgIcon(doc, ICONS[icon])],
  );
}

function pullLabel(state) {
  return state.loading ? "Pulling…" : "Pull unread";
}

function pullClass(state, base) {
  return state.caughtUp && !state.loading ? `${base} xfr-pull is-caught-up` : `${base} xfr-pull`;
}

function renderOlder(doc, state, handlers) {
  const form = el(doc, "form", { class: "xfr-older" });
  form.append(el(doc, "p", { class: "xfr-side-label", text: "Load older" }));
  const hours = el(doc, "input", {
    type: "number",
    min: "1",
    max: "168",
    step: "1",
    placeholder: "Hours",
    "aria-label": "Hours",
  });
  const hoursRow = el(doc, "div", { class: "xfr-older-row" }, [
    hours,
    el(doc, "button", { type: "submit", class: "xfr-button", text: "Load", disabled: state.loading }),
  ]);
  const dateInput = el(doc, "input", {
    type: "date",
    "aria-label": "Since date",
    max: localDateInputValue(state.now),
  });
  const sinceRow = el(doc, "div", { class: "xfr-older-row" }, [
    dateInput,
    el(doc, "button", {
      type: "button",
      class: "xfr-button xfr-since-load",
      text: "Load",
      disabled: state.loading,
      "aria-label": "Load since date",
      onClick: () => handlers.onLoadSince?.(dateInput.value),
    }),
  ]);
  form.append(hoursRow, sinceRow);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    handlers.onLoadOlder(hours.value);
  });
  return form;
}

function statusSummary(state) {
  const statusBits = [state.statusText, state.windowLabel].filter(Boolean);
  if (!filteringOn(state)) statusBits.push("Filtering off");
  else if (state.droppedCount > 0) statusBits.push(`Hid ${state.droppedCount} plain reposts already seen`);
  const combined = combinedQuotesLabel(state.items);
  if (combined) statusBits.push(combined);
  const threads = groupedThreadsLabel(state.items);
  if (threads) statusBits.push(threads);
  return statusBits.join(" · ") || "Ready";
}

function sortLabelFor(state) {
  if (state.sortOrder === "ranked") return "Ranked";
  if (state.sortOrder === "newest") return "Newest first";
  return "Oldest first";
}

function sortIconFor(state) {
  if (state.sortOrder === "ranked") return "sortRanked";
  if (state.sortOrder === "newest") return "sortNewest";
  return "sortOldest";
}

function filteringOn(state) {
  return state.filtering !== false;
}


const ADVANCED_TOGGLES = [
  [
    "filtering",
    "Filter already-seen posts",
    "Hide posts and plain reposts you already saw. Turn off to show them again.",
  ],
  ["threading", "Group threads", "Group self-threads and conversations into one card."],
  [
    "combineQuotes",
    "Combine quotes / replies",
    "Combine several quotes of the same post into one group.",
  ],
];

/** Collapsible Advanced section with the three independent display toggles. */
function renderAdvanced(doc, state, handlers) {
  const body = el(doc, "div", { class: "xfr-advanced-body" });
  for (const [key, label, hint] of ADVANCED_TOGGLES) {
    const on = state[key] !== false;
    const input = el(doc, "input", {
      type: "checkbox",
      checked: on,
      "data-xfr-advanced": key,
    });
    input.checked = on;
    input.addEventListener("change", () => handlers.onSetAdvanced?.(key, input.checked));
    body.append(
      el(doc, "label", { class: "xfr-advanced-toggle", title: hint }, [
        input,
        el(doc, "span", { text: label }),
      ]),
    );
  }
  const details = el(doc, "details", { class: "xfr-details xfr-advanced" }, [
    el(doc, "summary", { title: "Advanced", "aria-label": "Advanced", text: "Advanced" }),
    body,
  ]);
  if (state.advancedOpen) details.open = true;
  details.addEventListener("toggle", () => handlers.onAdvancedToggle?.(details.open));
  return details;
}

function plusButton(doc, state, handlers, { compact }) {
  const plusTitle = filteringOn(state) ? "Load next 50 unseen posts" : "Load next 50 posts";
  return el(doc, "button", {
    type: "button",
    class: compact ? "xfr-plus-pill" : "xfr-button xfr-plus",
    text: compact ? "+50" : "Load +50",
    title: plusTitle,
    "aria-label": plusTitle,
    disabled: state.loading,
    "data-action": "plus",
    onClick: () => handlers.onLoadMore?.(),
  });
}

function renderLoadControl(doc, state, handlers) {
  if (isRankedView(state.view)) return plusButton(doc, state, handlers, { compact: false });
  return renderOlder(doc, state, handlers);
}

function renderSidebar(doc, state, handlers, testingVisible = false) {
  const narrow = state.sidebar === "narrow";
  const ranked = isRankedView(state.view);
  const sortLabel = sortLabelFor(state);
  const aside = el(doc, "aside", {
    class: narrow ? "xfr-sidebar is-narrow" : "xfr-sidebar is-wide",
    "data-sidebar": narrow ? "narrow" : "wide",
  });
  if (narrow) {
    const controls = [
      iconButton(doc, {
        label: "Expand sidebar",
        className: "xfr-icon-button",
        icon: "expand",
        onClick: () => handlers.onToggleSidebar?.(),
      }),
    ];
    if (!ranked) {
      controls.push(
        iconButton(doc, {
          label: pullLabel(state),
          className: pullClass(state, "xfr-icon-button"),
          icon: "pull",
          disabled: state.loading,
          onClick: () => handlers.onPull(),
        }),
      );
    }
    controls.push(
      iconButton(doc, {
        label: sortLabel,
        className: "xfr-icon-button",
        icon: sortIconFor(state),
        onClick: () => handlers.onToggleSort(),
      }),
    );
    if (ranked) controls.push(plusButton(doc, state, handlers, { compact: true }));
    else {
      controls.push(
        iconButton(doc, {
          label: "Load older",
          className: "xfr-icon-button",
          icon: "older",
          onClick: () => handlers.onOpenLoadOlder?.(),
        }),
      );
    }
    controls.push(
      iconButton(doc, {
        label: "Advanced",
        className: "xfr-icon-button xfr-advanced-button",
        icon: "advanced",
        data: { "data-xfr-advanced-button": "true" },
        onClick: () => handlers.onOpenAdvanced?.(),
      }),
    );
    controls.push(
      iconButton(doc, {
        label: "Connection",
        className: "xfr-icon-button",
        icon: "connection",
        onClick: () => handlers.onOpenConnection?.(),
      }),
      iconButton(doc, {
        label: "About",
        className: "xfr-icon-button",
        icon: "about",
        onClick: () => handlers.onOpenAbout?.(),
      }),
      ...(testingVisible
        ? [
            iconButton(doc, {
              label: "Testing",
              className: "xfr-icon-button xfr-testing-button",
              icon: "testing",
              onClick: () => handlers.onOpenTesting?.(),
            }),
          ]
        : []),
      iconButton(doc, {
        label: "Native X",
        className: "xfr-icon-button",
        icon: "native",
        onClick: () => handlers.onClose(),
      }),
    );
    aside.append(...controls);
    return aside;
  }

  const connection = renderConnection(doc, state, handlers);
  if (state.connectionOpen) connection.open = true;
  const about = renderAbout(doc, state);
  const wide = [
    el(doc, "div", { class: "xfr-side-top" }, [
      iconButton(doc, {
        label: "Collapse sidebar",
        className: "xfr-icon-button",
        icon: "collapse",
        onClick: () => handlers.onToggleSidebar?.(),
      }),
      el(doc, "div", { class: "xfr-brand" }, [
        el(doc, "p", { class: "xfr-eyebrow", text: "UNREAD READER" }),
        el(doc, "h1", { class: "xfr-title", text: viewHeading(state.view) }),
      ]),
    ]),
  ];
  if (!ranked) {
    wide.push(
      el(doc, "button", {
        type: "button",
        class: pullClass(state, "xfr-button"),
        text: pullLabel(state),
        disabled: state.loading,
        onClick: () => handlers.onPull(),
      }),
    );
  }
  wide.push(
    el(doc, "button", {
      type: "button",
      class: "xfr-ghost",
      text: sortLabel,
      onClick: () => handlers.onToggleSort(),
    }),
    renderLoadControl(doc, state, handlers),
    renderSelect(doc, {
      label: "Remember seen",
      value: state.retentionDays,
      options: Array.from({ length: 14 }, (_, index) => {
        const days = index + 1;
        return { value: days, label: days === 1 ? "1 day" : `${days} days` };
      }),
      onChange: (value) => handlers.onRetention(Number(value)),
    }),
    renderAdvanced(doc, state, handlers),
    connection,
    about,
    ...(testingVisible
      ? [
          el(doc, "button", {
            type: "button",
            class: "xfr-ghost xfr-testing-button",
            text: "Testing",
            title: "Testing (unpacked build only)",
            "data-xfr-testing-button": "true",
            onClick: () => handlers.onOpenTesting?.(),
          }),
        ]
      : []),
    el(doc, "button", {
      type: "button",
      class: "xfr-ghost",
      text: "Native X",
      onClick: () => handlers.onClose(),
    }),
  );
  aside.append(...wide);
  return aside;
}

function localDateInputValue(now) {
  const date = new Date(Number.isFinite(now) ? now : Date.now());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}


export const PERSONAL_INFO_WARNING =
  "The downloaded report will probably contain personal information (it includes snippets from your live X timeline and page).";

function renderTestingPanel(doc, state, handlers) {
  const report = state.testingReport;
  const panel = el(doc, "div", {
    class: "xfr-testing-panel",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": "Testing",
    "data-xfr-testing-panel": "true",
  });
  const card = el(doc, "div", { class: "xfr-testing-card" });
  card.append(
    el(doc, "h2", { class: "xfr-testing-title", text: "Testing (unpacked build only)" }),
    el(doc, "p", {
      class: "xfr-testing-intro",
      text: "Read-only live X compatibility check. It does not change seen posts or this tab's saved session. Only failing checks are listed.",
    }),
  );
  if (state.testingRunning || !report) {
    card.append(el(doc, "p", { class: "xfr-testing-summary", "data-xfr-testing-summary": "true", text: "Running checks…" }));
  } else {
    card.append(
      el(doc, "p", {
        class: report.failureCount ? "xfr-testing-summary is-fail" : "xfr-testing-summary is-pass",
        "data-xfr-testing-summary": "true",
        text: report.summary,
      }),
    );
    const failures = Array.isArray(report.failures) ? report.failures : [];
    if (failures.length) {
      const list = el(doc, "ul", { class: "xfr-testing-failures", "data-xfr-testing-failures": "true" });
      for (const failure of failures) {
        const item = el(doc, "li", { class: "xfr-testing-failure", "data-xfr-testing-failure": failure.id });
        item.append(
          el(doc, "p", { class: "xfr-testing-failure-name" }, [
            el(doc, "span", { class: "xfr-testing-badge", text: "FAIL" }),
            doc.createTextNode(" " + failure.name),
          ]),
          el(doc, "p", { class: "xfr-testing-detail", text: failure.detail || "" }),
        );
        if (failure.source !== undefined) {
          const details = el(doc, "details", { class: "xfr-testing-source", open: true });
          details.append(
            el(doc, "summary", { text: "Source data to reproduce" }),
            el(doc, "pre", { text: JSON.stringify(failure.source, null, 2) }),
          );
          item.append(details);
        }
        list.append(item);
      }
      card.append(list);
    }
  }
  const actions = el(doc, "div", { class: "xfr-testing-actions" }, [
    el(doc, "button", {
      type: "button",
      class: "xfr-ghost",
      text: "Re-run",
      "data-xfr-testing-rerun": "true",
      onClick: () => handlers.onRerunTesting?.(),
    }),
    el(doc, "button", {
      type: "button",
      class: "xfr-ghost",
      text: "Copy report",
      "data-xfr-testing-copy": "true",
      onClick: () => handlers.onCopyTestingReport?.(),
    }),
  ]);
  const failuresExist = Boolean(report && report.failureCount);
  if (failuresExist) {
    actions.append(
      el(doc, "button", {
        type: "button",
        class: "xfr-ghost",
        text: "Download report",
        "data-xfr-testing-download": "true",
        onClick: () => handlers.onDownloadTestingReport?.(),
      }),
      el(doc, "span", {
        class: "xfr-testing-privacy",
        "data-xfr-testing-privacy": "true",
        text: PERSONAL_INFO_WARNING,
      }),
    );
  }
  actions.append(
    el(doc, "button", {
      type: "button",
      class: "xfr-button",
      text: "Close",
      "data-xfr-testing-close": "true",
      onClick: () => handlers.onCloseTesting?.(),
    }),
  );
  card.append(actions);
  if (state.testingNote) card.append(el(doc, "p", { class: "xfr-testing-note", role: "status", text: state.testingNote }));
  panel.append(card);
  panel.addEventListener("click", (event) => {
    if (event.target === panel) handlers.onCloseTesting?.();
  });
  return panel;
}

/**
 * Draw the full-width reader into `root`.
 * `imageUrl` defaults to Twitter media hosts; the preview harness can allow data images.
 */
export function renderReader(root, state, handlers, options = {}) {
  const doc = root.ownerDocument;
  const imageUrl = options.imageUrl || safeMediaUrl;
  disposeReaderVideos(root);
  root.replaceChildren();
  if (!root.id) root.id = "xfr-root";
  root.classList.add("xfr-root");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-label", "Unread Reader for X");

  const testingVisible = typeof state.testingVisible === "boolean" ? state.testingVisible : isUnpackedBuild();
  const sidebar = renderSidebar(doc, state, handlers, testingVisible);
  const column = el(doc, "div", { class: "xfr-column" });
  const feedStatus = el(doc, "div", { class: "xfr-feed-status" });
  if (state.errorText) {
    feedStatus.append(el(doc, "p", { class: "xfr-banner is-error", role: "alert", text: state.errorText }));
  } else if (timelineBannerText(state.signature, state.view)) {
    feedStatus.append(
      el(doc, "p", {
        class: "xfr-banner is-warn",
        "data-xfr-timeline-banner": "true",
        text: timelineBannerText(state.signature, state.view),
      }),
    );
  }
  if (state.storageWarning) {
    feedStatus.append(el(doc, "p", { class: "xfr-banner is-warn", text: state.storageWarning }));
  }
  feedStatus.append(el(doc, "p", { class: "xfr-status", "aria-live": "polite", text: statusSummary(state) }));
  column.append(feedStatus);
  if (!state.items?.length) {
    const failure = state.errorText || "";
    const rankedResult = /returned 0 entries|No more unseen|No new posts|Could not load/.test(state.statusText || "");
    column.append(
      el(doc, "div", { class: "xfr-empty" }, [
        el(doc, "h2", {
          text: state.loading ? "Fetching Following" : failure ? "Could not load posts" : "Nothing on screen yet",
        }),
        el(doc, "p", {
          text: failure
            ? failure
            : rankedResult
              ? state.statusText
              : isRankedView(state.view)
                ? filteringOn(state)
                  ? "Load +50 fetches the next ranked page. Posts you have already seen are left out."
                  : "Load +50 fetches the next ranked page, including posts you have already seen."
                : state.watermark
                  ? "Pull unread to fetch posts since you last caught up."
                  : `The first pull loads the last ${state.initialWindowHours} hours, so it does not walk your whole history.`,
        }),
      ]),
    );
  } else {
    for (const item of state.items) column.append(renderItem(doc, item, state, handlers, imageUrl));
  }

  const feed = el(doc, "main", { class: "xfr-feed", tabindex: "-1" }, [column]);
  root.append(sidebar, feed);
  if (testingVisible && state.testingOpen) root.append(renderTestingPanel(doc, state, handlers));
  removeOrphanedSpeedControllers(root);
  if (root.querySelector("video")) watchSpeedControllers(root);
}
