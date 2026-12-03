// Thin client for the Postgres functions in supabase/schema.sql.
import { SUPABASE_URL, SUPABASE_KEY } from "./config.js";

// A request that hangs fails like any other after this long, rather than leaving "Sharing…" up for good
const TIMEOUT_MS = 15000;

async function rpc(fn, args = {}) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.message || `Request failed (${res.status})`);
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } catch (err) {
    throw err.name === "TimeoutError" ? new Error("the server took too long to answer") : err;
  }
}

export const submitSummary = (key, summary) => rpc("submit_summary", { p_key: key, p_summary: summary });
export const deleteSummary = (key) => rpc("delete_summary", { p_key: key });
export const isShared = (key) => rpc("is_shared", { p_key: key });
export const communityStats = () => rpc("community_stats");
export const artistRanks = (artists) =>
  rpc("artist_ranks", { p_artists: artists.map((a) => a.name), p_hours: artists.map((a) => a.hours) });

export const submitFeedback = (message, asker) => rpc("submit_feedback", { p_message: message, p_asker: asker });
export const myReplies = (asker) => rpc("my_replies", { p_asker: asker });
export const dismissReply = (asker, id) => rpc("dismiss_reply", { p_asker: asker, p_id: id });
// The inbox's calls answer a refused passphrase with { error } rather than failing (schema.sql _admin_denied)
async function inbox(fn, args) {
  const r = await rpc(fn, args);
  if (r?.error) throw new Error(r.error);
  return r;
}
export const listFeedback = (admin) => inbox("list_feedback", { p_admin: admin });
export const setFeedbackDone = (admin, id, done) => inbox("set_feedback_done", { p_admin: admin, p_id: id, p_done: done });
export const deleteFeedback = (admin, id) => inbox("delete_feedback", { p_admin: admin, p_id: id });
export const replyFeedback = (admin, id, reply) => inbox("reply_feedback", { p_admin: admin, p_id: id, p_reply: reply });
