import type {
  CommentThread,
  CommentThreadPage,
  CreateCommentRequest,
  CreateCommentResponse,
  PublicComment,
  PublicConfig,
  ReplyPage,
} from "../shared/types.ts";
import { type Api, ApiError, createApi, errorMessage, httpUrl } from "./api.ts";
import { avatarInitial, renderAvatar } from "./avatar.ts";
import {
  button,
  element,
  formatCommentTime,
  formatTime,
  renderContent,
} from "./content.ts";
import { field, textInput } from "./editor.ts";
import { createEmojiResolver } from "./emoji.ts";
import { type IconName, icon } from "./icons.ts";
import { loadIdentity, saveIdentity } from "./identity.ts";
import { labelsFor } from "./labels.ts";
import { syntaxIcon } from "./syntax-icons.ts";
import { arrangeReplies, hasMoreReplies, mergeById } from "./threads.ts";
import { loadTurnstile } from "./turnstile.ts";

const tagName = "cf-comments";
const svgNamespace = "http://www.w3.org/2000/svg";

let previewModule: Promise<typeof import("./preview.ts")> | undefined;

function loadPreview(): Promise<typeof import("./preview.ts")> {
  previewModule ??= import(new URL("./preview.js", import.meta.url).href);
  return previewModule;
}

function reducedMotion(): boolean {
  return matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Plays a short expressive "arrival" spring on newly placed content. */
function arrive(node: Element, from = "translateY(-0.5rem) scale(0.98)") {
  if (reducedMotion() || typeof node.animate !== "function") return;
  node.animate([{ opacity: 0, transform: from }, { opacity: 1 }], {
    duration: 350,
    easing: "cubic-bezier(0.42, 1.67, 0.21, 0.9)",
  });
}

/** A button with a leading icon and an optional visible label. */
function iconButton(
  name: IconName,
  label: string,
  className = "cc-button",
): HTMLButtonElement {
  const control = button("", className);
  control.append(icon(name));
  if (label) control.append(element("span", "cc-button-label", label));
  return control;
}

/** Shows or clears the expressive loading indicator inside a button. */
function setBusy(control: HTMLButtonElement, busy: boolean): void {
  control.disabled = busy;
  control.setAttribute("aria-busy", String(busy));
  control.querySelector(":scope > .cc-loader")?.remove();
  if (busy) {
    const loader = element("span", "cc-loader");
    loader.setAttribute("aria-hidden", "true");
    control.prepend(loader);
  }
}

type Tone = "info" | "success" | "error";

class Widget {
  readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  readonly locale: string;
  readonly text: ReturnType<typeof labelsFor>;
  readonly numbers: Intl.NumberFormat;
  readonly panel = element("section", "cc-widget");
  readonly header = element("header", "cc-heading");
  readonly list = element("ol", "cc-threads");
  readonly status = element("p", "cc-status");
  readonly skeleton = element("div", "cc-skeleton");
  readonly empty = element("div", "cc-empty");
  readonly count = element("span", "cc-comment-count");
  readonly next = button("", "cc-button cc-tonal cc-more");
  readonly form = element("form", "cc-form");
  readonly input = element("textarea", "cc-input");
  readonly target = element("div", "cc-reply-target");
  readonly cancel = button("", "cc-button cc-icon-button cc-reply-cancel");
  readonly notice = element("p", "cc-notice");
  readonly snackbar = element("div", "cc-snackbar");
  readonly threads = new Map<
    string,
    {
      thread: CommentThread;
      loaded: boolean;
      item: HTMLLIElement;
      appendReply: (row: PublicComment) => void;
    }
  >();
  readonly initialReplies: number;
  emoji?: ReturnType<typeof createEmojiResolver>;
  config?: PublicConfig;
  parent: PublicComment | null = null;
  replyAnchor: HTMLElement | null = null;
  captchaToken: string | null = null;
  resetCaptcha?: () => void;
  snackbarTimer?: ReturnType<typeof setTimeout>;
  cursor: string | null = null;
  total = 0;

  constructor(
    readonly host: HTMLElement,
    readonly api: Api,
    readonly path: string,
    readonly shadow: ShadowRoot,
  ) {
    this.locale =
      host.closest("[lang]")?.getAttribute("lang") ||
      document.documentElement.lang ||
      navigator.language;
    this.text = labelsFor(this.locale);
    this.numbers = new Intl.NumberFormat(this.locale);
    const configuredLimit = host.getAttribute("reply-limit");
    this.initialReplies =
      configuredLimit && /^(?:[0-9]|1[0-9]|20)$/.test(configuredLimit)
        ? Number(configuredLimit)
        : 5;
    this.panel.setAttribute("aria-label", this.text.title);
    this.panel.setAttribute("aria-busy", "true");
    this.status.setAttribute("role", "status");
    this.notice.setAttribute("role", "status");
    this.notice.setAttribute("aria-atomic", "true");
    this.snackbar.setAttribute("role", "status");
    this.snackbar.setAttribute("aria-atomic", "true");
    this.snackbar.hidden = true;
    this.count.hidden = true;
    this.next.hidden = true;
    this.next.append(
      icon("expand"),
      element("span", "cc-button-label", this.text.more),
    );
    this.next.addEventListener("click", () => void this.load(this.cursor));
    this.cancel.append(icon("close"));
    this.cancel.title = this.text.cancel;
    this.cancel.setAttribute("aria-label", this.text.cancel);
    this.cancel.addEventListener("click", () => {
      const anchor = this.replyAnchor;
      this.setParent(null);
      const reply = anchor?.querySelector<HTMLElement>(".cc-reply-action");
      (reply ?? this.input).focus();
    });
    const mark = element("span", "cc-heading-mark");
    mark.append(icon("forum"));
    this.header.append(mark, element("h2", "", this.text.title), this.count);
    this.skeleton.setAttribute("aria-hidden", "true");
    for (let index = 0; index < 3; index++) {
      const row = element("div", "cc-skeleton-row");
      const lines = element("div", "cc-skeleton-lines");
      lines.append(element("span"), element("span"), element("span"));
      row.append(element("span", "cc-skeleton-avatar"), lines);
      this.skeleton.append(row);
    }
    const emptyMark = element("span", "cc-empty-mark");
    emptyMark.append(icon("forum"));
    this.empty.append(
      emptyMark,
      element("p", "cc-empty-title", this.text.emptyTitle),
      element("p", "cc-empty-hint", this.text.emptyHint),
    );
    this.empty.hidden = true;
    this.panel.append(
      this.header,
      this.form,
      this.status,
      this.skeleton,
      this.empty,
      this.list,
      this.next,
      this.snackbar,
    );
    this.form.hidden = true;
    const style = element("link");
    style.rel = "stylesheet";
    style.href = new URL("./comments.css", import.meta.url).href;
    shadow.replaceChildren(style, this.panel);
    this.signal.addEventListener(
      "abort",
      () => clearTimeout(this.snackbarTimer),
      { once: true },
    );
  }

  async load(cursor: string | null = null, focus = false): Promise<void> {
    if (this.next.disabled) return;
    if (cursor) setBusy(this.next, true);
    else this.next.disabled = true;
    this.status.textContent = cursor ? "" : this.text.loading;
    this.status.classList.toggle("cc-sr-only", !cursor);
    try {
      const [config, page] = await Promise.all([
        this.config ??
          this.api.json<PublicConfig>("/v1/config", { signal: this.signal }),
        this.api.json<CommentThreadPage>("/v1/comments", {
          signal: this.signal,
          query: { path: this.path, cursor, reply_limit: this.initialReplies },
        }),
      ]);
      if (this.signal.aborted) return;
      if (!this.config) {
        this.config = config;
        this.emoji = createEmojiResolver(
          config.misskey_instance_url,
          this.signal,
        );
        this.buildComposer(config);
      }
      if (!cursor) {
        this.setParent(null);
        this.threads.clear();
        this.list.replaceChildren();
      }
      this.cursor = page.next_cursor;
      this.total = page.total_approved;
      this.updateCount();
      const first = page.items
        .filter((thread) => !this.threads.has(thread.id))
        .map((thread) => this.addThread(thread));
      if (cursor) for (const item of first) arrive(item, "translateY(1rem)");
      if (focus || cursor) first[0]?.focus();
      this.status.textContent = "";
      this.empty.hidden = this.threads.size > 0;
      this.next.hidden = this.cursor === null;
    } catch (error) {
      if (this.signal.aborted) return;
      this.status.classList.remove("cc-sr-only");
      this.status.replaceChildren(
        icon("error"),
        element("span", "", errorMessage(error, this.text.error)),
      );
      const retry = iconButton("refresh", this.text.retry, "cc-button");
      retry.addEventListener("click", () => void this.load(cursor, true), {
        once: true,
      });
      this.status.append(retry);
      this.status.dataset.tone = "error";
    } finally {
      if (!this.signal.aborted) {
        this.skeleton.hidden = true;
        this.panel.setAttribute("aria-busy", "false");
        setBusy(this.next, false);
      }
    }
  }

  updateCount(): void {
    this.count.hidden = false;
    this.count.replaceChildren(
      element("span", "", this.numbers.format(this.total)),
      element("span", "cc-sr-only", ` ${this.text.count}`),
    );
    this.count.title = `${this.total} ${this.text.count}`;
  }

  /** Shows a transient M3 snackbar near the bottom of the viewport. */
  toast(message: string, tone: Tone = "info"): void {
    clearTimeout(this.snackbarTimer);
    const close = button("", "cc-button cc-icon-button");
    close.append(icon("close"));
    close.setAttribute("aria-label", this.text.dismiss);
    close.addEventListener("click", () => {
      this.snackbar.hidden = true;
    });
    this.snackbar.dataset.tone = tone;
    this.snackbar.replaceChildren(
      icon(
        tone === "error" ? "error" : tone === "success" ? "check" : "schedule",
      ),
      element("span", "cc-snackbar-text", message),
      close,
    );
    this.snackbar.hidden = false;
    arrive(this.snackbar, "translateY(1rem) scale(0.96)");
    this.snackbarTimer = setTimeout(() => {
      this.snackbar.hidden = true;
    }, 6000);
  }

  setNotice(message: string, tone: Tone = "info"): void {
    this.notice.dataset.tone = tone;
    if (!message) {
      this.notice.replaceChildren();
      return;
    }
    this.notice.replaceChildren(
      icon(
        tone === "error" ? "error" : tone === "success" ? "check" : "schedule",
      ),
      element("span", "", message),
    );
  }

  showContent(target: HTMLElement, html: string, signal = this.signal): void {
    renderContent(target, html, {
      signal,
      locale: this.locale,
      images: true,
      emoji: this.emoji,
      imageBlocked: this.text.blocked,
      reveal: this.text.reveal,
    });
  }

  addThread(thread: CommentThread, prepend = false): HTMLLIElement {
    const item = element("li", "cc-thread");
    item.tabIndex = -1;
    item.dataset.id = thread.id;
    const replies = element("ol", "cc-replies");
    const more = iconButton("expand", this.text.moreReplies, "cc-button");
    const replyCount = element("span", "cc-muted");
    const tools = element("div", "cc-row cc-reply-tools");
    const replyStatus = element("p", "cc-status");
    replyStatus.setAttribute("role", "status");
    tools.append(more, replyCount);
    item.append(this.comment(thread), replies, tools, replyStatus);
    if (prepend) this.list.prepend(item);
    else this.list.append(item);
    const state = {
      thread,
      item,
      loaded: this.initialReplies !== 0,
      appendReply: (row: PublicComment) => {
        if (!thread.replies.some((reply) => reply.id === row.id)) {
          thread.reply_count++;
          thread.replies = mergeById(thread.replies, [row]);
          repaint();
        }
      },
    };
    this.threads.set(thread.id, state);
    const repaint = () => {
      const existing = new Map(
        Array.from(replies.children, (node) => [
          (node as HTMLElement).dataset.id,
          node as HTMLElement,
        ]),
      );
      const ordered = arrangeReplies(thread.id, thread.replies).map(
        ({ row, depth }) => {
          const child = existing.get(row.id) ?? element("li", "cc-reply");
          if (!child.hasChildNodes()) child.append(this.comment(row));
          child.dataset.id = row.id;
          child.dataset.depth = String(depth);
          return child;
        },
      );
      replies.replaceChildren(...ordered);
      replyCount.textContent = `${this.numbers.format(thread.reply_count)} ${this.text.replies}`;
      tools.hidden = !hasMoreReplies(
        thread.replies_next_cursor,
        state.loaded,
        thread.reply_count,
      );
    };
    repaint();
    more.addEventListener("click", async () => {
      setBusy(more, true);
      replyStatus.textContent = "";
      try {
        const page = await this.api.json<ReplyPage>(
          `/v1/comments/${encodeURIComponent(thread.id)}/replies`,
          {
            signal: this.signal,
            query: { cursor: thread.replies_next_cursor },
          },
        );
        if (this.signal.aborted || !item.isConnected) return;
        const known = new Set(thread.replies.map((reply) => reply.id));
        thread.replies = mergeById(thread.replies, page.items);
        thread.replies_next_cursor = page.next_cursor;
        state.loaded = true;
        repaint();
        for (const child of replies.children)
          if (!known.has((child as HTMLElement).dataset.id ?? ""))
            arrive(child, "translateY(0.5rem)");
        if (tools.hidden) item.focus();
      } catch (error) {
        if (!this.signal.aborted)
          replyStatus.textContent = errorMessage(error, this.text.error);
      } finally {
        if (!this.signal.aborted) setBusy(more, false);
      }
    });
    return item;
  }

  comment(row: PublicComment): HTMLElement {
    const card = element("article", "cc-comment");
    card.dataset.id = row.id;
    if (row.is_placeholder) {
      card.classList.add("cc-placeholder");
      card.append(
        icon(row.placeholder_reason === "deleted" ? "close" : "visibility"),
        element(
          "p",
          "",
          row.placeholder_reason === "deleted"
            ? this.text.deleted
            : this.text.hidden,
        ),
      );
      return card;
    }
    const name = row.author_name || this.text.anonymous;
    const avatar = renderAvatar(name, row, this.signal);
    if (row.is_admin) {
      avatar.classList.add("cc-avatar-owner");
      card.classList.add("cc-comment-owner");
    }
    const author = element("div", "cc-author");
    const website = httpUrl(row.author_url);
    if (website) {
      const link = element("a", "cc-name", name);
      link.href = website.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer ugc nofollow";
      link.title = name;
      author.append(link);
    } else {
      const label = element("strong", "cc-name", name);
      label.title = name;
      author.append(label);
    }
    if (row.is_admin) {
      const badge = element("span", "cc-badge");
      badge.append(icon("verified"), this.text.owner);
      author.append(badge);
    }
    if (row.reply_to_author) {
      const context = element("span", "cc-reply-context");
      const recipient = element("span", "cc-recipient", row.reply_to_author);
      recipient.title = row.reply_to_author;
      context.append(
        icon("arrow"),
        element("span", "cc-sr-only", `${this.text.replyTo} `),
        recipient,
      );
      author.append(context);
    }
    const date = element(
      "time",
      "cc-comment-time",
      formatCommentTime(row.created_at, this.locale) ?? "",
    );
    date.dateTime = row.created_at;
    date.title = formatTime(row.created_at, this.locale) ?? "";
    author.append(date);
    const main = element("div", "cc-main");
    const content = element("div", "cc-md cc-comment-content");
    this.showContent(content, row.content_html ?? "");
    const actions = element("footer", "cc-actions");
    const reply = iconButton(
      "reply",
      this.text.reply,
      "cc-button cc-reply-action",
    );
    reply.setAttribute("aria-label", `${this.text.replyTo} ${name}`);
    reply.addEventListener("click", () => {
      if (this.parent?.id === row.id) {
        this.setParent(null);
        reply.focus();
        return;
      }
      this.setParent(row, card);
      this.input.focus({ preventScroll: true });
      this.form.scrollIntoView({
        block: "nearest",
        behavior: reducedMotion() ? "auto" : "smooth",
      });
    });
    actions.append(reply);
    main.append(author, content, actions);
    card.append(avatar, main);
    return card;
  }

  /**
   * Selects the reply parent. The composer moves inline below the comment
   * being answered (and back to the top when cleared) so readers keep context.
   */
  setParent(row: PublicComment | null, anchor: HTMLElement | null = null) {
    this.parent = row;
    this.target.hidden = !row;
    this.target.replaceChildren();
    if (this.replyAnchor) {
      this.replyAnchor.classList.remove("cc-replying");
      this.replyAnchor
        .querySelector(".cc-reply-action")
        ?.setAttribute("aria-expanded", "false");
    }
    this.replyAnchor = row ? anchor : null;
    if (row) {
      const label = element("span", "cc-reply-target-label");
      label.append(
        icon("reply"),
        element("span", "", this.text.replyTo),
        element("strong", "", row.author_name || this.text.anonymous),
      );
      this.target.append(label, this.cancel);
    }
    if (row && anchor?.isConnected) {
      anchor.classList.add("cc-replying");
      anchor
        .querySelector(".cc-reply-action")
        ?.setAttribute("aria-expanded", "true");
      if (anchor.nextElementSibling !== this.form) {
        anchor.after(this.form);
        arrive(this.form);
      }
      this.form.classList.add("cc-form-inline");
    } else if (this.header.nextElementSibling !== this.form) {
      this.header.after(this.form);
      this.form.classList.remove("cc-form-inline");
      arrive(this.form);
    } else {
      this.form.classList.remove("cc-form-inline");
    }
  }

  addCaptcha(sitekey: string, parent: HTMLElement): void {
    const region = element("div", "cc-captcha");
    const slot = element("slot");
    slot.name = "cf-comments-verification";
    const mount = element("div");
    mount.slot = slot.name;
    this.host.append(mount);
    this.signal.addEventListener("abort", () => mount.remove(), { once: true });
    const retry = button(this.text.retry);
    retry.hidden = true;
    const feedback = element("span", "cc-muted");
    region.append(slot, feedback, retry);
    parent.append(region);
    const start = async () => {
      retry.hidden = true;
      feedback.textContent = "";
      try {
        const turnstile = await loadTurnstile();
        if (this.signal.aborted) return;
        const widget = turnstile.render(mount, {
          sitekey,
          size: "flexible",
          "response-field": false,
          callback: (token) => {
            this.captchaToken = token;
            feedback.textContent = "";
            retry.hidden = true;
          },
          "expired-callback": () => {
            this.captchaToken = null;
          },
          "error-callback": () => {
            this.captchaToken = null;
            feedback.textContent = this.text.verifyError;
            retry.hidden = false;
          },
        });
        this.resetCaptcha = () => {
          this.captchaToken = null;
          turnstile.reset(widget);
        };
        this.signal.addEventListener("abort", () => turnstile.remove(widget), {
          once: true,
        });
      } catch {
        if (this.signal.aborted) return;
        feedback.textContent = this.text.verifyError;
        retry.hidden = false;
      }
    };
    retry.addEventListener("click", () => {
      if (this.resetCaptcha) this.resetCaptcha();
      else void start();
    });
    void start();
  }

  buildComposer(config: PublicConfig): void {
    const remembered = loadIdentity();
    this.input.name = "content";
    this.input.required = true;
    this.input.maxLength = config.max_content_length;
    this.input.rows = 3;
    this.input.placeholder = this.text.placeholder;
    this.input.setAttribute("aria-label", this.text.write);

    // Identity: optional name, email and website with leading icons.
    const fields = element("div", "cc-fields");
    const name = textInput("author_name", "text", 80);
    name.setAttribute("autocomplete", "nickname");
    const mail = textInput("author_email", "email", 254);
    mail.autocomplete = "email";
    const site = textInput("author_url", "url", 512);
    site.setAttribute("autocomplete", "url");
    site.placeholder = "https://";
    name.value = remembered?.name ?? "";
    mail.value = remembered?.email ?? "";
    site.value = remembered?.url ?? "";
    const withIcon = (
      label: string,
      input: HTMLInputElement,
      glyph: IconName,
    ) => {
      const wrapper = field(label, input);
      const box = element("span", "cc-input-box");
      box.append(icon(glyph), input);
      wrapper.append(box);
      return wrapper;
    };
    fields.append(
      withIcon(this.text.name, name, "person"),
      withIcon(this.text.email, mail, "mail"),
      withIcon(this.text.website, site, "link"),
    );
    const trap = textInput("honeypot", "text", 200);
    trap.autocomplete = "off";
    trap.tabIndex = -1;
    const honeypot = field("Leave this field empty", trap);
    honeypot.hidden = true;
    const toggle = (label: string, inputName: string) => {
      const wrapper = element("label", "cc-check");
      const input = element("input", "cc-switch");
      input.type = "checkbox";
      input.name = inputName;
      input.setAttribute("role", "switch");
      wrapper.append(element("span", "cc-check-label", label), input);
      return { wrapper, input };
    };
    const { wrapper: consent, input: notify } = toggle(
      this.text.optIn,
      "notify_on_reply",
    );
    consent.hidden = !config.reply_notify_enabled;
    notify.disabled = !config.reply_notify_enabled;
    const { wrapper: rememberRow, input: remember } = toggle(
      this.text.remember,
      "remember",
    );
    remember.checked = true;
    const options = element("details", "cc-options");
    options.open = !remembered?.name;
    const summary = element("summary");
    const badge = element("span", "cc-identity-avatar");
    badge.setAttribute("aria-hidden", "true");
    const summaryText = element("span", "cc-identity-text");
    const summaryHint = element(
      "span",
      "cc-identity-hint",
      config.reply_notify_enabled ? this.text.notifyOptions : this.text.options,
    );
    const summaryLabel = element("span", "cc-identity-label");
    summaryLabel.append(summaryText, summaryHint);
    summary.append(badge, summaryLabel, icon("expand", "cc-icon cc-expand"));
    const updateIdentity = () => {
      const value = name.value.trim();
      badge.replaceChildren();
      if (value) badge.textContent = avatarInitial(value);
      else badge.append(icon("person"));
      summaryText.textContent = value
        ? this.text.identity.replace("{name}", value)
        : this.text.identityAnonymous;
    };
    name.addEventListener("input", updateIdentity);
    updateIdentity();
    const optionFields = element("div", "cc-option-fields");
    optionFields.append(fields, consent, rememberRow);
    options.append(summary, optionFields);
    options.addEventListener(
      "invalid",
      () => {
        options.open = true;
      },
      true,
    );

    // Syntax: a connected button group of icon toggles.
    let selectedSyntax = config.markdown.default_syntax;
    const syntax = element("div", "cc-syntax-buttons");
    syntax.setAttribute("role", "group");
    syntax.setAttribute("aria-label", this.text.syntax);
    const syntaxButtons = config.markdown.syntax_modes.map((mode) => {
      const control = button("", "cc-button cc-syntax-button");
      control.value = mode;
      control.title = this.text[mode];
      control.setAttribute("aria-label", this.text[mode]);
      control.setAttribute("aria-pressed", String(mode === selectedSyntax));
      control.append(syntaxIcon(mode));
      syntax.append(control);
      return { control, mode };
    });
    syntax.hidden = syntaxButtons.length < 2;
    const preview = button("", "cc-button cc-icon-button cc-preview-toggle");
    preview.append(icon("visibility"));
    preview.title = this.text.preview;
    preview.setAttribute("aria-label", this.text.preview);
    preview.setAttribute("aria-pressed", "false");
    preview.setAttribute("aria-controls", "cc-live-preview");
    const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);
    const shortcut = mac
      ? this.text.shortcut.replace("Ctrl", "⌘")
      : this.text.shortcut;
    const post = iconButton(
      "send",
      this.text.post,
      "cc-button cc-filled cc-post",
    );
    post.type = "submit";
    post.title = shortcut;

    // Remaining characters: a progress ring plus a number near the limit.
    const counter = element("span", "cc-counter");
    const ring = document.createElementNS(svgNamespace, "svg");
    ring.setAttribute("viewBox", "0 0 24 24");
    ring.setAttribute("aria-hidden", "true");
    ring.setAttribute("class", "cc-counter-ring");
    const track = document.createElementNS(svgNamespace, "circle");
    const meter = document.createElementNS(svgNamespace, "circle");
    for (const circle of [track, meter]) {
      circle.setAttribute("cx", "12");
      circle.setAttribute("cy", "12");
      circle.setAttribute("r", "9");
      circle.setAttribute("pathLength", "100");
    }
    track.setAttribute("class", "cc-counter-track");
    meter.setAttribute("class", "cc-counter-meter");
    ring.append(track, meter);
    const remaining = element("span", "cc-remaining");
    counter.append(ring, remaining);
    const updateRemaining = () => {
      const length = this.input.value.length;
      const count = config.max_content_length - length;
      remaining.textContent = length
        ? this.text.remaining.replace("{count}", this.numbers.format(count))
        : "";
      const level = count <= 50 ? "error" : count <= 300 ? "warning" : "normal";
      counter.dataset.level = level;
      counter.hidden = !length;
      meter.style.strokeDasharray = `${Math.min(100, (length / config.max_content_length) * 100)} 100`;
    };
    const autosize = () => {
      if (CSS.supports("field-sizing", "content")) return;
      this.input.style.blockSize = "auto";
      this.input.style.blockSize = `${this.input.scrollHeight + 2}px`;
    };

    const toolbar = element("div", "cc-toolbar");
    const tools = element("div", "cc-row cc-editor-tools");
    tools.append(syntax, preview);
    const actions = element("div", "cc-row cc-composer-actions");
    actions.append(counter, post);
    toolbar.append(tools, actions);
    const editor = element("div", "cc-editor");
    editor.append(this.input, toolbar);

    const previewBox = element("div", "cc-md cc-preview");
    previewBox.id = "cc-live-preview";
    previewBox.hidden = true;
    previewBox.setAttribute("role", "region");
    previewBox.setAttribute("aria-label", this.text.preview);
    let previewTimer: ReturnType<typeof setTimeout> | undefined;
    let previewRender: AbortController | undefined;
    const cancelPreview = () => {
      clearTimeout(previewTimer);
      previewRender?.abort();
      previewRender = undefined;
    };
    this.signal.addEventListener("abort", cancelPreview, { once: true });
    const renderPreview = async (signal: AbortSignal) => {
      try {
        const { renderCommentContent } = await loadPreview();
        if (signal.aborted) return;
        const value = this.input.value;
        if (!value.trim()) {
          previewBox.textContent = this.text.previewEmpty;
          return;
        }
        const html = renderCommentContent(value, selectedSyntax, {
          misskeyInstanceUrl: config.misskey_instance_url,
        });
        this.showContent(previewBox, html, signal);
      } catch {
        if (!signal.aborted) previewBox.textContent = this.text.previewError;
      }
    };
    const schedulePreview = (delay = 100) => {
      cancelPreview();
      if (previewBox.hidden) return;
      previewRender = new AbortController();
      const { signal } = previewRender;
      if (delay === 0) void renderPreview(signal);
      else previewTimer = setTimeout(() => void renderPreview(signal), delay);
    };
    preview.addEventListener("click", () => {
      const open = previewBox.hidden;
      previewBox.hidden = !open;
      preview.setAttribute("aria-pressed", String(open));
      previewBox.textContent = open ? this.text.previewLoading : "";
      if (open) arrive(previewBox);
      schedulePreview(0);
    });
    this.input.addEventListener("input", () => {
      updateRemaining();
      autosize();
      schedulePreview();
    });
    this.input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        this.form.requestSubmit(post);
      } else if (event.key === "Escape" && this.parent) {
        event.preventDefault();
        this.cancel.click();
      }
    });
    for (const { control, mode } of syntaxButtons) {
      control.addEventListener("click", () => {
        if (selectedSyntax === mode) return;
        selectedSyntax = mode;
        for (const item of syntaxButtons)
          item.control.setAttribute("aria-pressed", String(item.mode === mode));
        schedulePreview();
      });
    }
    this.form.append(this.target, editor, previewBox, options, honeypot);
    if (config.turnstile_site_key)
      this.addCaptcha(config.turnstile_site_key, this.form);
    this.form.append(this.notice);
    this.setParent(null);
    updateRemaining();
    this.form.hidden = false;
    this.form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (post.disabled) return;
      if (!this.input.value.trim()) {
        this.setNotice(this.text.write, "error");
        this.input.focus();
        return;
      }
      if (notify.checked && !mail.value.trim()) {
        this.setNotice(this.text.emailNeeded, "error");
        options.open = true;
        mail.focus();
        return;
      }
      if (config.turnstile_site_key && !this.captchaToken) {
        this.setNotice(this.text.verify, "error");
        return;
      }
      const body: CreateCommentRequest = {
        path: this.path,
        parent_id: this.parent?.id ?? null,
        content: this.input.value,
        syntax: selectedSyntax,
        author_name: name.value.trim() || null,
        author_email: mail.value.trim() || null,
        author_url: site.value.trim() || null,
        notify_on_reply: config.reply_notify_enabled && notify.checked,
        honeypot: trap.value,
        turnstile_token: this.captchaToken,
      };
      setBusy(post, true);
      this.input.readOnly = true;
      this.setNotice(this.text.posting);
      try {
        const result = await this.api.json<CreateCommentResponse>(
          "/v1/comments",
          { method: "POST", signal: this.signal, body },
        );
        if (this.signal.aborted) return;
        saveIdentity(
          remember.checked
            ? { name: name.value, email: mail.value, url: site.value }
            : null,
        );
        this.input.value = "";
        this.input.style.blockSize = "";
        updateRemaining();
        this.setParent(null);
        schedulePreview(0);
        this.setNotice("");
        this.toast(
          [
            result.status === "pending" ? this.text.pending : this.text.posted,
            result.verification_queued ? this.text.queued : "",
          ]
            .filter(Boolean)
            .join(" "),
          result.status === "pending" ? "info" : "success",
        );
        if (result.comment) {
          let added: Element | null | undefined;
          if (result.root_id) {
            const state = this.threads.get(result.root_id);
            state?.appendReply(result.comment);
            added = state?.item.querySelector(
              `.cc-reply[data-id="${CSS.escape(result.comment.id)}"]`,
            );
          } else if (!this.threads.has(result.id)) {
            added = this.addThread(
              {
                ...result.comment,
                replies: [],
                reply_count: 0,
                replies_next_cursor: null,
              },
              true,
            );
          }
          this.total++;
          this.updateCount();
          this.status.textContent = "";
          this.empty.hidden = true;
          if (added) {
            added.classList.add("cc-new");
            arrive(added, "translateY(0.75rem) scale(0.97)");
            added.scrollIntoView({
              block: "nearest",
              behavior: reducedMotion() ? "auto" : "smooth",
            });
          }
        }
      } catch (error) {
        if (!this.signal.aborted)
          this.setNotice(
            error instanceof ApiError && error.code === "PARENT_NOT_FOUND"
              ? this.text.staleParent
              : errorMessage(error, this.text.postError),
            "error",
          );
      } finally {
        if (!this.signal.aborted) {
          this.resetCaptcha?.();
          this.input.readOnly = false;
          setBusy(post, false);
        }
      }
    });
  }
}

class CommentsElement extends HTMLElement {
  static observedAttributes = ["api-base", "path", "reply-limit"];
  private widget?: Widget;

  connectedCallback(): void {
    const shadow = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    const base = httpUrl(
      this.getAttribute("api-base") || new URL(import.meta.url).origin,
    );
    const path = this.getAttribute("path") || location.pathname;
    if (!base || !path.startsWith("/")) {
      shadow.textContent = "Comments: invalid API base or page path.";
      return;
    }
    this.widget = new Widget(this, createApi(base), path, shadow);
    void this.widget.load();
  }

  disconnectedCallback(): void {
    this.widget?.controller.abort();
    this.widget = undefined;
    this.shadowRoot?.replaceChildren();
  }

  attributeChangedCallback(
    _name: string,
    previous: string | null,
    next: string | null,
  ): void {
    if (previous !== next && this.isConnected && this.shadowRoot) {
      this.disconnectedCallback();
      this.connectedCallback();
    }
  }
}

if (!customElements.get(tagName))
  customElements.define(tagName, CommentsElement);
