// "Missing something?" requests, the owner's replies to them, plus the owner's inbox (open the site with #inbox).
import * as api from "./api.js";

const $ = (id) => document.getElementById(id);
const ADMIN_KEY = "feedback-admin";
// This device's random token, sent with its requests, so the owner's replies find their way back to it
const ASKER_KEY = "feedback-asker";

function stored(key = ADMIN_KEY) {
  try { return localStorage.getItem(key) || ""; } catch { return ""; }
}
function store(v, key = ADMIN_KEY) {
  try { v ? localStorage.setItem(key, v) : localStorage.removeItem(key); } catch {}
}
// The token, made on the first request (null where storage is unavailable: then no reply can come back)
function asker() {
  if (stored(ASKER_KEY)) return stored(ASKER_KEY);
  const token = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
  store(token, ASKER_KEY);
  return stored(ASKER_KEY) || null;
}

// ---------- Sending ----------

$("feedback-open").addEventListener("click", () => {
  $("feedback-status").textContent = "";
  $("feedback-send").disabled = false;
  $("feedback-dialog").showModal();
  $("feedback-message").focus();
});
$("feedback-close").addEventListener("click", () => $("feedback-dialog").close());

$("feedback-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const message = $("feedback-message").value.trim();
  if (!message || $("feedback-website").value) return; // the website field is a honeypot for bots
  $("feedback-send").disabled = true;
  $("feedback-status").classList.remove("error");
  $("feedback-status").textContent = "Sending…";
  try {
    await api.submitFeedback(message, asker());
    $("feedback-message").value = "";
    $("feedback-status").textContent = "Thanks, got it!";
    setTimeout(() => $("feedback-dialog").close(), 1200);
  } catch (err) {
    $("feedback-status").classList.add("error");
    $("feedback-status").textContent = `Couldn't send: ${err.message}`;
    $("feedback-send").disabled = false;
  }
});

// ---------- Replies ----------
// Every visit, this device's replies it hasn't closed; closing the dialog (✕ or Esc) marks them seen

let shown = [];

async function checkReplies() {
  const token = stored(ASKER_KEY);
  if (!token) return;
  let replies;
  try { replies = await api.myReplies(token); } catch { return; }
  if (!replies?.length) return;
  shown = replies;
  $("reply-list").replaceChildren(...replies.map((r) => {
    const li = document.createElement("li");
    const asked = document.createElement("blockquote");
    asked.textContent = r.message;
    const reply = document.createElement("p");
    reply.textContent = r.reply;
    li.append(asked, reply);
    return li;
  }));
  $("reply-dialog").showModal();
}
$("reply-close").addEventListener("click", () => $("reply-dialog").close());
$("reply-dialog").addEventListener("close", () => {
  const token = stored(ASKER_KEY);
  for (const r of shown) api.dismissReply(token, r.id).catch(() => {});
  shown = [];
});
checkReplies();

// ---------- Inbox ----------

let admin = "";

function row(item) {
  const li = document.createElement("li");
  li.className = "inbox-item" + (item.done ? " done" : "");
  const msg = document.createElement("p");
  msg.textContent = item.message;
  const meta = document.createElement("div");
  meta.className = "inbox-meta muted small";
  const when = new Date(item.created_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
  const label = document.createElement("span");
  label.textContent = item.contact ? `${when} · ${item.contact}` : when;
  const done = document.createElement("button");
  done.type = "button"; done.className = "ghost"; done.textContent = item.done ? "Reopen" : "Done";
  done.addEventListener("click", () => act(() => api.setFeedbackDone(admin, item.id, !item.done)));
  const del = document.createElement("button");
  del.type = "button"; del.className = "ghost"; del.textContent = "Delete";
  del.addEventListener("click", () => act(() => api.deleteFeedback(admin, item.id)));
  // A reply reaches only a request sent from this version on (it carries the asker's token)
  const replyable = !!item.asker_hash;
  const reply = document.createElement("button");
  reply.type = "button"; reply.className = "ghost"; reply.textContent = item.reply ? "Edit reply" : "Reply";
  reply.hidden = !replyable;
  meta.append(label, reply, done, del);
  li.append(msg);
  if (item.reply) {
    const r = document.createElement("p");
    r.className = "inbox-reply";
    r.textContent = item.reply;
    const seen = document.createElement("span");
    seen.className = "muted small";
    seen.textContent = item.reply_seen ? " · seen" : " · not seen yet";
    li.append(r);
    label.append(seen);
  }
  li.append(meta);
  reply.addEventListener("click", () => {
    if (li.querySelector(".inbox-reply-form")) return;
    const form = document.createElement("form");
    form.className = "inbox-reply-form";
    const text = document.createElement("textarea");
    text.rows = 3; text.maxLength = 4000; text.value = item.reply ?? "";
    text.setAttribute("aria-label", "Your reply");
    const row = document.createElement("div");
    row.className = "form-row";
    const cancel = document.createElement("button");
    cancel.type = "button"; cancel.className = "ghost"; cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => form.remove());
    const send = document.createElement("button");
    send.type = "submit"; send.className = "primary"; send.textContent = "Send reply";
    row.append(cancel, send);
    form.append(text, row);
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      act(() => api.replyFeedback(admin, item.id, text.value));
    });
    li.append(form);
    text.focus();
  });
  return li;
}

async function act(fn) {
  try { await fn(); await refresh(); } catch (err) { $("inbox-status").textContent = err.message; }
}

async function refresh() {
  const items = await api.listFeedback(admin);
  $("inbox-login").hidden = true;
  $("inbox-body").hidden = false;
  $("inbox-status").textContent = items.length ? `${items.filter((i) => !i.done).length} open of ${items.length}` : "Nothing yet.";
  $("inbox-list").replaceChildren(...items.map(row));
}

async function openInbox() {
  $("inbox-dialog").showModal();
  $("inbox-status").textContent = "";
  $("inbox-body").hidden = true;
  $("inbox-login").hidden = false;
  if (stored()) {
    admin = stored();
    try {
      await refresh();
      return;
    } catch (err) {
      if (err.message === "wrong passphrase") store("");
      else $("inbox-status").textContent = err.message;
    }
  }
  $("inbox-pass").focus();
}

$("inbox-login").addEventListener("submit", async (e) => {
  e.preventDefault();
  admin = $("inbox-pass").value;
  try {
    await refresh();
    store(admin);
    $("inbox-pass").value = "";
  } catch (err) {
    $("inbox-status").textContent = err.message;
  }
});
$("inbox-close").addEventListener("click", () => $("inbox-dialog").close());
$("inbox-signout").addEventListener("click", () => { store(""); admin = ""; $("inbox-dialog").close(); });
$("inbox-dialog").addEventListener("close", () => {
  if (location.hash === "#inbox") history.replaceState(null, "", location.pathname + location.search);
});

function checkHash() {
  if (location.hash === "#inbox" && !$("inbox-dialog").open) openInbox();
}
addEventListener("hashchange", checkHash);
checkHash();
