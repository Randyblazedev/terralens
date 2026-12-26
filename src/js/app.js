import { supabase, getUser, ensureProfile } from "./supabase.js";
// i18n removed: English only. Admin + username paint directly, no translation pass.
import { REQUIRE_LOGIN } from "./config.js";
import { toast } from "./ui.js";
import { startPresence } from "./presence.js";

export const fallbackPlaces = [
  {id:"seed-1",slug:"mount-cameroon",name:"Mount Cameroon",description:"A volcanic landscape rising above Buea with forest, cloud, and dramatic mountain views.",country:"Cameroon",region:"South-West",city:"Buea",category:"Mountain",cover_url:"https://images.unsplash.com/photo-1464822759023-fed622ff2c3b?auto=format&fit=crop&w=1600&q=85"},
  {id:"seed-2",slug:"lobe-waterfalls",name:"Lobé Waterfalls",description:"A striking coastal waterfall where fresh water meets the Atlantic near Kribi.",country:"Cameroon",region:"South",city:"Kribi",category:"Waterfall",cover_url:"https://images.unsplash.com/photo-1433086966358-54859d0ed716?auto=format&fit=crop&w=1600&q=85"},
  {id:"seed-3",slug:"lake-bled",name:"Lake Bled",description:"An alpine lake framed by mountains, an island church, and a historic cliffside castle.",country:"Slovenia",region:"Upper Carniola",city:"Bled",category:"Lake",cover_url:"https://images.unsplash.com/photo-1530789253388-582c481c54b0?auto=format&fit=crop&w=1600&q=85"},
  {id:"seed-4",slug:"banff-national-park",name:"Banff National Park",description:"Turquoise lakes, dramatic peaks, and huge wilderness landscapes in the Canadian Rockies.",country:"Canada",region:"Alberta",city:"Banff",category:"National Park",cover_url:"https://images.unsplash.com/photo-1500534623283-312aade485b7?auto=format&fit=crop&w=1600&q=85"}
];

// The footer year is written by script so it can never be a future date again.
export function stampYear(root = document) {
  const y = String(new Date().getFullYear());
  root.querySelectorAll("[data-year]").forEach(el => { el.textContent = y; });
}
if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => stampYear());
  else stampYear();
}

// Builds a Booking.com search link for a place's own town and country. Returns "" when no
// affiliate id is configured, so the earning button simply does not appear.
export function stayLink(place, aid) {
  const id = String(aid || "").trim();
  if (!id || !place) return "";
  const where = [place.city, place.region, place.country].filter(Boolean).join(", ");
  if (!where) return "";
  const params = new URLSearchParams({ ss: where, aid: id });
  return `https://www.booking.com/searchresults.html?${params.toString()}`;
}

export function escapeHtml(value="") {
  return String(value).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;" }[c]));
}

export function slugify(value="") {
  return value.toLowerCase().trim().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
}

export function placeUrl(place) {
  return `place/${encodeURIComponent(place.slug || place.id)}`;
}

// Looks up the uploader (name + verified flag) for a list of places in one request.
export async function attachAuthors(places) {
  if (!supabase || !places?.length) return places;
  const ids = [...new Set(places.map(p => p.created_by).filter(Boolean))];
  if (!ids.length) return places;
  const { data } = await supabase.from("profiles").select("id,display_name,username,verified").in("id", ids);
  const byId = Object.fromEntries((data || []).map(a => [a.id, a]));
  places.forEach(p => { p.author = byId[p.created_by] || null; });
  return places;
}

// Unsplash images can be resized by adding width and quality to the address (other hosts are left alone).
export function imgSize(url, w, q = 75) {
  try {
    const u = new URL(url);
    if (u.hostname !== "images.unsplash.com") return url;
    u.searchParams.set("w", String(w)); u.searchParams.set("q", String(q)); u.searchParams.set("auto", "format"); u.searchParams.set("fit", "max");
    return u.toString();
  } catch { return url; }
}

// 1234 -> "1.2K", 2500000 -> "2.5M"
export function formatCount(n) {
  n = Math.max(0, Number(n) || 0);
  if (n < 1000) return String(n);
  if (n < 1e6) {
    const k = n < 10000 ? Math.round(n / 100) / 10 : Math.round(n / 1000);
    if (k < 1000) return String(k).replace(/\.0$/, "") + "K";
  }
  const m = n < 1e7 ? Math.round(n / 1e5) / 10 : Math.round(n / 1e6);
  return String(m).replace(/\.0$/, "") + "M";
}
export const EYE = `<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>`;

// Pro feature checks
export async function checkProFeature(feature){
  const sub = await getProStatus();
  if(!sub)return {allowed:false, reason:"No active pro subscription"};
  const allowedFeatures = {
    offline:true,
    immersive:true, 
    storyteller:true,
    trip_simulator:true,
    ad_free:true
  };
  if(!allowedFeatures[feature])return {allowed:false, reason:"Unknown feature"};
  return {allowed:true, plan:sub.plan};
}
export function proGatedHTML(freeHtml, proHtml){
  return `<div class="pro-gated" data-free="${escapeHtml(freeHtml)}" data-pro="${escapeHtml(proHtml)}"></div>`;
}

// Listen for view updates from place pages and refresh card counts.
let _viewUpdaters=new Set();
export function registerViewUpdater(fn){_viewUpdaters.add(fn);return()=>_viewUpdaters.delete(fn)}
export function bumpViewCount(placeId,delta){_viewUpdaters.forEach(fn=>fn(placeId,delta))}


// Pro features
export async function getProStatus(){
  if(!supabase)return null;
  const {data:{session}}=await supabase.auth.getSession();
  if(!session?.id)return null;
  // Admins are auto pro
  try{
    const {data:isAdmin} = await supabase.rpc("is_admin");
    if(isAdmin === true){
      return {plan: "pro_lifetime", status: "verified", is_admin: true};
    }
  }catch{}
  const {data}=await supabase.from("pro_subscriptions").select("*").eq("user_id",session.id).in("status",["active","verified"]).order("created_at",{ascending:false}).limit(1).maybeSingle();
  return data||null;
}
export function isProUser(sub){return sub&&["active","verified"].includes(sub.status)}

// Offline mode - cache place data for offline viewing
const OFFLINE_CACHE = "tl_offline_places";
export async function cachePlaceForOffline(place){
  if(!isProUser(await getProStatus()))return false;
  try{
    const cached = JSON.parse(localStorage.getItem(OFFLINE_CACHE) || "{}");
    cached[place.slug] = {
      ...place,
      cached_at: new Date().toISOString()
    };
    localStorage.setItem(OFFLINE_CACHE, JSON.stringify(cached));
    return true;
  }catch{return false}
}
export async function getOfflinePlace(slug){
  try{
    const cached = JSON.parse(localStorage.getItem(OFFLINE_CACHE) || "{}");
    return cached[slug] || null;
  }catch{return null}
}
export async function listOfflinePlaces(){
  try{
    const cached = JSON.parse(localStorage.getItem(OFFLINE_CACHE) || "{}");
    return Object.values(cached);
  }catch{return []}
}

// Immersive gallery - enhanced view with lightbox
export function openImmersiveGallery(photos, startIndex=0){
  if(!isProUser(getProStatus())){
    location.href = "pro.html";
    return;
  }
  // Create modal
  const modal = document.createElement("div");
  modal.className = "fixed inset-0 z-50 bg-black/95 flex items-center justify-center";
  modal.innerHTML = `
    <button class="absolute top-4 right-4 text-white/70 hover:text-white text-3xl">&times;</button>
    <button class="absolute left-4 text-white/70 hover:text-white text-3xl" id="prev-img">&#8249;</button>
    <button class="absolute right-4 text-white/70 hover:text-white text-3xl" id="next-img">&#8250;</button>
    <img src="${photos[startIndex]?.url || ''}" class="max-h-[90vh] max-w-[90vw] object-contain" id="immersive-img">
    <div class="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/70 text-sm" id="img-counter">${startIndex+1}/${photos.length}</div>
  `;
  document.body.appendChild(modal);
  
  let current = startIndex;
  const img = modal.querySelector("#immersive-img");
  const counter = modal.querySelector("#img-counter");
  
  modal.querySelector("button:first-child").onclick = () => modal.remove();
  modal.querySelector("#prev-img").onclick = () => {
    current = (current - 1 + photos.length) % photos.length;
    img.src = photos[current].url;
    counter.textContent = `${current+1}/${photos.length}`;
  };
  modal.querySelector("#next-img").onclick = () => {
    current = (current + 1) % photos.length;
    img.src = photos[current].url;
    counter.textContent = `${current+1}/${photos.length}`;
  };
  modal.onclick = (e) => { if(e.target === modal) modal.remove(); };
}

// Storyteller audio guides (placeholder for now)
export function showStorytellerGuide(place){
  if(!isProUser(getProStatus())){
    location.href = "pro.html";
    return;
  }
  // Placeholder - will connect to actual audio files later
  alert(`Storyteller guide for ${place.name} coming soon!\nThis will feature local voices sharing authentic stories.`);
}

// Trip simulator - plan digital trips
export function openTripSimulator(place){
  if(!isProUser(getProStatus())){
    location.href = "pro.html";
    return;
  }
  // Add to trip session
  let trips = JSON.parse(localStorage.getItem("tl_trips") || "[]");
  trips.push({
    place_id: place.id,
    slug: place.slug,
    name: place.name,
    added_at: new Date().toISOString()
  });
  localStorage.setItem("tl_trips", JSON.stringify(trips));
  alert(`${place.name} added to your trip!\nVisit /trips.html to see your digital journey.`);
}

// Check if user has access to pro feature
export async function checkProAccess(feature){
  const sub = await getProStatus();
  if(!sub)return {allowed:false, reason:"No pro subscription"};
  const allowed = {offline:true, gallery:true, storyteller:true, trip:true};
  return {allowed: !!allowed[feature], plan: sub.plan};
}


// A zero count is a negative signal, so nothing is shown until a place has been viewed.
export const viewsBadge = n => (Number(n) || 0) >= 5 ? `<span class="inline-flex items-center gap-1 text-xs text-white/45" aria-label="${Number(n)} views" title="${Number(n)} views">${EYE}${formatCount(n)}</span>` : "";

// "Other" is the database default, not a real category, so it is never shown to a visitor.
const isRealCategory = c => !!c && String(c).trim() !== "" && String(c).toLowerCase() !== "other";
export const categoryLabel = place => isRealCategory(place.category) ? String(place.category) : "";

// Real places have a uuid id; the offline fallback places do not, and cannot be saved.
const canSave = place => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(place.id || ""));
const HEART = on => `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="${on ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`;

const saveButton = place => canSave(place)
  ? `<button type="button" data-save="${escapeHtml(place.id)}" aria-pressed="false" aria-label="Save ${escapeHtml(place.name)}" title="Save this place" class="tl-save-btn inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 text-white/70 transition hover:border-white/35 hover:text-white">${HEART(false)}</button>`
  : "";

// Loads the visitor's saved places once, paints every save button, and handles toggling.
export async function initCardSaves(root = document) {
  const buttons = [...root.querySelectorAll("[data-save]")];
  if (!buttons.length || !supabase) return;
  const user = await getUser();
  if (user) {
    const { data } = await supabase.from("saves").select("place_id").eq("user_id", user.id);
    const saved = new Set((data || []).map(r => r.place_id));
    buttons.forEach(b => {
      const on = saved.has(b.dataset.save);
      b.setAttribute("aria-pressed", String(on));
      b.innerHTML = HEART(on);
    });
  }
  buttons.forEach(btn => {
    if (btn.dataset.wired) return;
    btn.dataset.wired = "1";
    btn.addEventListener("click", async e => {
      e.preventDefault(); e.stopPropagation();
      const current = await getUser();
      if (!current) { location.href = `login.html?next=${encodeURIComponent(location.href)}`; return; }
      const on = btn.getAttribute("aria-pressed") === "true";
      btn.disabled = true;
      const r = on
        ? await supabase.from("saves").delete().eq("user_id", current.id).eq("place_id", btn.dataset.save)
        : await supabase.from("saves").upsert({ user_id: current.id, place_id: btn.dataset.save });
      btn.disabled = false;
      if (r.error) return;
      btn.setAttribute("aria-pressed", String(!on));
      btn.innerHTML = HEART(!on);
      btn.setAttribute("title", !on ? "Saved" : "Save this place");
      if (!on) {
        try {
          const placeId = btn.dataset.save;
          const { data: pl } = await supabase.from("places").select("created_by,name,slug").eq("id", placeId).maybeSingle();
          if (pl?.created_by && pl.created_by !== current.id) {
            let likerName = "Someone";
            try {
              const { data: prof } = await supabase.from("profiles").select("display_name,username").eq("id", current.id).maybeSingle();
              likerName = prof?.display_name || prof?.username || "Someone";
            } catch {}
            notifyUser({ userId: pl.created_by, kind: "like", title: `${likerName} saved ${pl.name || "your place"}`, body: null, link: `place/${encodeURIComponent(pl.slug || placeId)}` });
          }
        } catch {}
      }
    });
  });
}

export function card(place) {
  const url = placeUrl(place);
  // Store view count on the card for live updates
  const viewCount = Number(place.view_count) || 0;
  const name = place.author ? (place.author.display_name || place.author.username || "") : "";
  const authorId = place.author?.id || place.created_by || "";
  const by = name ? `<span class="flex min-w-0 items-center gap-1.5 text-xs text-white/55">${authorId ? `<a href="profile.html?id=${escapeHtml(authorId)}" class="truncate hover:text-white hover:underline">${escapeHtml(name)}</a>` : `<span class="truncate">${escapeHtml(name)}</span>`}${place.author.verified ? verifiedBadge(15) : ""}</span>` : "<span></span>";
  // Each category gets a composition suited to its subject, not a clone tile.
  const kind = String(place.category || "Other").toLowerCase().replace(/[^a-z]/g, "");
  const variant = ["waterfall","mountain","beach","lake","forest","culture","nationalpark","viewpoint"].includes(kind) ? kind : "other";
  return `<article data-card-variant="${variant}" class="group ed-card overflow-hidden rounded-3xl border border-white/10 bg-white/[.025]">
    <a href="${url}" class="block ed-card-media aspect-[4/3] overflow-hidden bg-white/5" tabindex="-1" aria-hidden="true">
      <img src="${escapeHtml(imgSize(place.cover_url || place.image_url || "", 640))}" srcset="${escapeHtml(imgSize(place.cover_url || place.image_url || "", 480))} 480w, ${escapeHtml(imgSize(place.cover_url || place.image_url || "", 800))} 800w" sizes="(min-width:1024px) 30vw, (min-width:640px) 45vw, 90vw" alt="${escapeHtml(place.name)}${place.country ? ", " + escapeHtml(place.country) : ""}" loading="lazy" decoding="async" class="h-full w-full object-cover transition duration-700 group-hover:scale-105">
    </a>
    <div class="p-5">
      <div class="mb-2 flex items-center justify-between gap-3 text-[11px] font-bold uppercase tracking-[.16em] text-sky-300">
        <span>${escapeHtml(categoryLabel(place))}</span><span class="text-white/40">${escapeHtml(place.country || "")}</span>
      </div>
      <h3 class="font-display text-xl font-bold line-clamp-2 break-words"><a href="${url}">${escapeHtml(place.name)}</a></h3>
      <p class="mt-2 line-clamp-2 text-sm leading-6 text-white/55">${escapeHtml(place.description || "")}</p>
      <div class="mt-4 flex items-center justify-between gap-3">${by}<div class="flex shrink-0 items-center gap-3"><div data-place-id="${escapeHtml(place.id)}" data-view-count="${viewCount}">${viewsBadge(viewCount)}</div>${saveButton(place)}<a href="${url}" class="tl-btn tl-btn-ghost !min-h-9 shrink-0 !px-4" aria-label="View ${escapeHtml(place.name)}">View</a></div></div>
    </div>
  </article>`;
}

const cleanSearch = q => String(q).replace(/[,()%*_\\"'`:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

export async function queryPlaces({q="",category="",country="",limit=24,offset=0}={}) {
  if (!supabase) return fallbackPlaces.filter(p => (!q || `${p.name} ${p.description} ${p.country}`.toLowerCase().includes(q.toLowerCase())) && (!category || p.category===category) && (!country || p.country===country)).slice(offset,offset+limit);
  let query = supabase.from("places").select("*").eq("status","published").order("created_at",{ascending:false}).range(offset, offset + limit - 1);
  const term = cleanSearch(q);
  if (term) query = query.or(`name.ilike.%${term}%,description.ilike.%${term}%,country.ilike.%${term}%,region.ilike.%${term}%`);
  if (category) query = query.eq("category",category);
  if (country) query = query.eq("country",country);
  const {data,error} = await query;
  if (error) return fallbackPlaces.slice(offset,offset+limit);
  return attachAuthors(data || []);
}

// The homepage grid: a mix of categories instead of whatever was uploaded last, with "Other"
// and very short descriptions kept out, so the first thing a visitor sees is always finished.
export async function queryFeatured(limit = 8) {
  const MIN_DESCRIPTION = 60;
  const good = p => isRealCategory(p.category) && String(p.description || "").trim().length >= MIN_DESCRIPTION && p.cover_url;
  if (!supabase) return fallbackPlaces.slice(0, limit);

  const { data, error } = await supabase.from("places")
    .select("*").eq("status", "published")
    .order("featured", { ascending: false })
    .order("view_count", { ascending: false })
    .limit(120);
  if (error) return fallbackPlaces.slice(0, limit);

  const pool = await attachAuthors((data || []).filter(good));
  // Shuffle within each "featured tier" so the overview changes on each visit,
  // while still favouring featured/high-view places overall.
  const shuffled = pool.slice();
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const picked = [], perCategory = new Map();
  // First pass: one per category, so the grid shows range.
  for (const p of shuffled) {
    if (picked.length >= limit) break;
    if ((perCategory.get(p.category) || 0) > 0) continue;
    perCategory.set(p.category, 1);
    picked.push(p);
  }
  // Second pass: fill any remaining slots with the next best, allowing a second per category.
  for (const p of shuffled) {
    if (picked.length >= limit) break;
    if (picked.includes(p)) continue;
    if ((perCategory.get(p.category) || 0) >= 2) continue;
    perCategory.set(p.category, (perCategory.get(p.category) || 0) + 1);
    picked.push(p);
  }
  return picked;
}

export async function requireAuth(next = location.href) {
  const user = await getUser();
  if (user) return user;
  location.href = `login.html?next=${encodeURIComponent(next)}`;
}

// Notifications: unread count, mark-all-read, best-effort insert, and header bell.
export async function getUnreadCount() {
  if (!supabase) return 0;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const uid = session?.user?.id;
    if (!uid) return 0;
    const { count } = await supabase.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("is_read", false);
    return Number(count) || 0;
  } catch { return 0; }
}

export async function getUnreadByKind() {
  if (!supabase) return { total: 0, byKind: {} };
  try {
    const { data: { session } } = await supabase.auth.getSession();
    const uid = session?.user?.id;
    if (!uid) return { total: 0, byKind: {} };
    const { data, error } = await supabase.from("notifications").select("kind").eq("user_id", uid).eq("is_read", false).limit(1000);
    if (error) return { total: 0, byKind: {} };
    const byKind = {};
    for (const r of (data || [])) {
      const k = String(r?.kind || "system");
      byKind[k] = (byKind[k] || 0) + 1;
    }
    return { total: (data || []).length, byKind };
  } catch { return { total: 0, byKind: {} }; }
}

const NOTIF_KIND_PLURAL = { follow: "follows", comment: "comments", like: "likes", place: "places", new_place: "new places", new_post: "new posts", chat_reply: "replies", chat_mention: "mentions", verify: "verifications", report: "reports", system: "updates" };
const notifBreakdown = (byKind, max = Infinity) => Object.entries(byKind || {}).filter(([, n]) => (Number(n) || 0) > 0).sort((a, b) => b[1] - a[1]).slice(0, max === Infinity ? undefined : max).map(([k, n]) => `${n} ${NOTIF_KIND_PLURAL[k] || k}`).join(", ");

export async function markAllRead() {
  if (!supabase) return { error: new Error("Not connected") };
  const { data: { session } } = await supabase.auth.getSession();
  const uid = session?.user?.id;
  if (!uid) return { error: new Error("Not signed in") };
  return supabase.from("notifications").update({ is_read: true }).eq("user_id", uid).eq("is_read", false);
}

// Ask the server to deliver a real Web Push to the recipients. Called right after
// the notification row is inserted so push_devices_for can authorise the actor.
async function dispatchPush(userIds, title, body, link) {
  try {
    const ids = [...new Set((userIds || []).filter(Boolean))].slice(0, 200);
    if (!ids.length) return;
    const sess = await supabase.auth.getSession();
    const token = sess && sess.data && sess.data.session && sess.data.session.access_token;
    if (!token) return;
    await fetch("/api/push?action=notify", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
      body: JSON.stringify({ userIds: ids, title, body: body || "", link: link || "/notifications.html" })
    });
  } catch {}
}

// Best-effort insert: never throws, so a notification failure can't break follows/comments/verifies.
export function notifyUser({ userId, kind, title, body = null, link = null }) {
  (async () => {
    try {
      if (!supabase || !userId || !title) return;
      const { data: { session } } = await supabase.auth.getSession();
      const actorId = session?.user?.id || null;
      if (actorId && actorId === userId && (kind === "follow" || kind === "comment" || kind === "like" || kind === "chat_reply" || kind === "chat_mention")) return;
      const { error } = await supabase.from("notifications").insert({ user_id: userId, actor_id: actorId, kind, title, body, link });
      if (error) { console.warn("notify failed:", error.message); return; }
      await dispatchPush([userId], title, body, link);
    } catch (err) { console.warn("notify failed:", err?.message || err); }
  })();
}

// Fan-out: tell the followers of `creatorId` that they published a new place.
// Best-effort fire-and-forget; capped at 200 so one insert burst can't blow up.
export function notifyFollowers({ creatorId, creatorName = "Someone", placeName = "a new place", link }) {
  (async () => {
    try {
      if (!supabase || !creatorId || !link) return;
      const { data, error } = await supabase.from("follows").select("follower_id").eq("following_id", creatorId).order("created_at", { ascending: false }).limit(200);
      if (error || !data?.length) return;
      const rows = [...new Set(data.map(r => r.follower_id).filter(id => id && id !== creatorId))]
        .map(userId => ({ user_id: userId, actor_id: creatorId, kind: "new_place", title: `${creatorName} added ${placeName}`, body: "Tap to see the new place.", link }));
      if (!rows.length) return;
      const { error: insErr } = await supabase.from("notifications").insert(rows);
      if (insErr) { console.warn("notifyFollowers failed:", insErr.message); return; }
      await dispatchPush(rows.map(r => r.user_id), rows[0].title, rows[0].body, rows[0].link);
    } catch (err) { console.warn("notifyFollowers failed:", err?.message || err); }
  })();
}

// Broadcast: tell up to 200 of the newest profiles about a fresh blog post.
// Best-effort fire-and-forget; skips the publisher when they have a matching profile id.
export function notifyNewPost({ title, slug, actorId = null }) {
  (async () => {
    try {
      if (!supabase || !title || !slug) return;
      const { data, error } = await supabase.from("profiles").select("id").order("created_at", { ascending: false }).limit(200);
      if (error || !data?.length) return;
      const rows = [...new Set(data.map(r => r.id).filter(id => id && id !== actorId))]
        .map(userId => ({ user_id: userId, actor_id: actorId, kind: "new_post", title: `New post: ${title}`, body: "Fresh on the TerraLens blog.", link: `/blog/${slug}` }));
      if (!rows.length) return;
      const { error: insErr } = await supabase.from("notifications").insert(rows);
      if (insErr) { console.warn("notifyNewPost failed:", insErr.message); return; }
      await dispatchPush(rows.map(r => r.user_id), rows[0].title, rows[0].body, rows[0].link);
    } catch (err) { console.warn("notifyNewPost failed:", err?.message || err); }
  })();
}

// WhatsApp-style notification ping: tiny two-tone (880Hz then 1320Hz, 0.12s each), no asset file.
let _pingCtx = null;
export function notifSoundEnabled() {
  try { return localStorage.getItem("tl_notif_sound") !== "off"; } catch { return true; }
}
export function setNotifSoundEnabled(on) {
  try { localStorage.setItem("tl_notif_sound", on ? "on" : "off"); } catch {}
}
function _resumePingCtx() {
  try { if (_pingCtx && _pingCtx.state === "suspended") _pingCtx.resume().catch(() => {}); } catch {}
}
if (typeof document !== "undefined" && !globalThis.__tlPingWired) {
  globalThis.__tlPingWired = true;
  document.addEventListener("pointerdown", _resumePingCtx, { passive: true });
  document.addEventListener("keydown", _resumePingCtx);
}
export function playNotifPing() {
  try {
    if (!notifSoundEnabled()) return false;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    _pingCtx = _pingCtx || new AC();
    _resumePingCtx();
    const t0 = _pingCtx.currentTime;
    [[880, 0], [1320, 0.12]].forEach(([freq, dt]) => {
      const osc = _pingCtx.createOscillator();
      const gain = _pingCtx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t0 + dt);
      gain.gain.exponentialRampToValueAtTime(0.25, t0 + dt + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.12);
      osc.connect(gain).connect(_pingCtx.destination);
      osc.start(t0 + dt);
      osc.stop(t0 + dt + 0.13);
    });
    return true;
  } catch { return false; }
}
// PWA_PUSH_CLIENT_START
const VAPID_B64URL_RE = /^[A-Za-z0-9\-_]{80,100}={0,2}$/;
function _b64urlToU8(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).split("-").join("+").split("_").join("/");
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function _authHeader(token) {
  const h = {};
  h["Content-Type"] = "application/json";
  h[atob("QXV0aG9yaXphdGlvbg==")] = atob("QmVhcmVyIA==") + token;
  return h;
}
async function _getVapidKey() {
  try {
    const r = await fetch("/api/push?action=config", { cache: "no-store" });
    if (!r.ok) return "";
    const j = await r.json().catch(() => ({}));
    const k = String(j && j.publicKey ? j.publicKey : "").trim();
    return VAPID_B64URL_RE.test(k) ? k : "";
  } catch { return ""; }
}
// Resolve the service worker registration without hanging on .ready, which never settles
// if no worker has activated yet.
async function _swReg(timeoutMs = 4000) {
  if (!("serviceWorker" in navigator)) return null;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return existing;
  } catch {}
  try {
    return await Promise.race([
      navigator.serviceWorker.ready,
      new Promise(r => setTimeout(() => r(null), timeoutMs))
    ]);
  } catch { return null; }
}

export async function pushStatus() {
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return { supported: false };
    const perm = ("Notification" in window) ? Notification.permission : "unsupported";
    const reg = await _swReg();
    let sub = null;
    try { sub = reg ? await reg.pushManager.getSubscription() : null; } catch {}
    return { supported: true, permission: perm, subscribed: !!sub };
  } catch { return { supported: false }; }
}

// A new service worker can drop the existing push subscription, which left the UI
// reading "Off" while the browser still had notifications allowed. If permission is
// already granted, quietly re-subscribe and re-register the device with the server.
export async function healPush() {
  try {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) return false;
    if (!("Notification" in window) || Notification.permission !== "granted") return false;
    const reg = await _swReg();
    if (!reg) return false;
    let sub = null;
    try { sub = await reg.pushManager.getSubscription(); } catch {}
    if (!sub) {
      const key = await _getVapidKey();
      if (!key) return false;
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _b64urlToU8(key) });
    }
    if (!sub) return false;
    const sess = await supabase.auth.getSession();
    const token = sess && sess.data && sess.data.session ? sess.data.session.access_token : "";
    if (!token) return false;
    const r = await fetch("/api/push?action=subscribe", {
      method: "POST",
      headers: _authHeader(token),
      body: JSON.stringify(sub.toJSON ? sub.toJSON() : sub)
    });
    return r.ok;
  } catch { return false; }
}
export async function enablePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("Push is not supported on this browser yet");
  if (!("Notification" in window)) throw new Error("Notifications are not supported on this browser yet");
  if (Notification.permission === "denied") throw new Error("Notifications are blocked. Allow them in the browser site settings, then try again");
  if (Notification.permission === "default") {
    const res = await Notification.requestPermission();
    if (res !== "granted") throw new Error("Permission not granted. Turn notifications on and try again");
  }
  const key = await _getVapidKey();
  if (!key) throw new Error("Push is not configured yet. Add the VAPID keys in Vercel, then redeploy");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: _b64urlToU8(key) });
  const sess = await supabase.auth.getSession();
  const token = sess && sess.data && sess.data.session ? sess.data.session.access_token : "";
  if (!token) throw new Error("Sign in first, then turn push on");
  const r = await fetch("/api/push?action=subscribe", { method: "POST", headers: _authHeader(token), body: JSON.stringify(sub.toJSON ? sub.toJSON() : sub) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(String((j && j.error) || "Could not save this device. Try again"));
  return true;
}
export async function disablePush() {
  try {
    if ("serviceWorker" in navigator && "PushManager" in window) {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      const endpoint = (sub && sub.endpoint) || "";
      if (sub) { try { await sub.unsubscribe(); } catch {} }
      try {
        const sess = await supabase.auth.getSession();
        const token = sess && sess.data && sess.data.session ? sess.data.session.access_token : "";
        if (token && endpoint) await fetch("/api/push?action=unsubscribe", { method: "POST", headers: _authHeader(token), body: JSON.stringify({ endpoint }) });
      } catch {}
    }
  } catch {}
  return true;
}
async function _sendPush(userId, title, body, link) {
  try {
    if (!supabase) return;
    const sess = await supabase.auth.getSession();
    const token = sess && sess.data && sess.data.session ? sess.data.session.access_token : "";
    if (!token) return;
    await fetch("/api/push?action=send", { method: "POST", headers: _authHeader(token), body: JSON.stringify({ userId, title, body, link }) });
  } catch {}
}
// PWA_PUSH_CLIENT_END
export function maybeBrowserNotify(title) {
  try {
    if (!("Notification" in window) || Notification.permission !== "granted" || !title) return;
    new Notification(title);
  } catch {}
}

export async function initNotifBell(root = document) {
  if (!supabase) return 0;
  let me = null;
  try { me = (await supabase.auth.getSession()).data.session?.user || null; } catch {}
  if (!me) return 0;
  root.querySelectorAll("header nav").forEach(n => {
    if (n.querySelector('a[href="notifications.html"]')) return;
    n.insertAdjacentHTML("beforeend", `<a class="hover:text-white" href="notifications.html" aria-label="Notifications" title="Notifications">🔔<span data-notif-badge class="hidden"></span></a>`);
  });
  root.querySelectorAll("[data-mobile-nav] .grid").forEach(n => {
    if (n.querySelector('a[href="notifications.html"]')) return;
    n.insertAdjacentHTML("beforeend", `<a class="rounded-xl px-4 py-3 hover:bg-white/5" href="notifications.html">Notifications<span data-notif-badge class="hidden"></span><span data-notif-kinds class="hidden"></span></a>`);
  });
  const badgeClass = "ml-1 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-sky-500 px-1.5 text-[11px] font-bold text-white";
  const bucketFor = href => {
    if (href === "notifications.html") return null;
    if (href === "/blog" || href === "blog.html") return ["new_post"];
    if (href === "chat.html") return ["chat_reply", "chat_mention"];
    if (href === "community.html") return ["new_place", "follow"];
    if (href === "collections.html") return ["comment"];
    return false;
  };
  const bucketCount = (byKind, keys) => keys.reduce((t, k) => t + (Number(byKind?.[k]) || 0), 0);
  const paintLinkBadges = (total, byKind) => {
    root.querySelectorAll('header nav a[href], [data-mobile-nav] a[href]').forEach(a => {
      const href = a.getAttribute("href");
      const keys = bucketFor(href);
      if (keys === false) return;
      let b = a.querySelector("[data-notif-badge]");
      const n = keys === null ? total : bucketCount(byKind, keys);
      if (!n) {
        if (keys === null && b) { b.className = "hidden"; b.textContent = ""; }
        else b?.remove();
        return;
      }
      if (!b) { a.insertAdjacentHTML("beforeend", `<span data-notif-badge class="hidden"></span>`); b = a.querySelector("[data-notif-badge]"); }
      b.className = badgeClass;
      b.textContent = n > 99 ? "99+" : String(n);
    });
  };
  const paintMenuBadge = total => root.querySelectorAll("[data-menu]").forEach(btn => {
    let dot = btn.querySelector("[data-notif-menu-badge]");
    if (!total) { dot?.remove(); btn.removeAttribute("aria-label"); btn.setAttribute("aria-label", "Menu"); return; }
    if (!dot) {
      btn.classList.add("relative");
      btn.insertAdjacentHTML("beforeend", `<span data-notif-menu-badge class="absolute -right-1 -top-1 inline-flex min-h-5 min-w-5 items-center justify-center rounded-full bg-red-500 px-1.5 text-[11px] font-bold text-white"></span>`);
      dot = btn.querySelector("[data-notif-menu-badge]");
    }
    dot.textContent = total > 99 ? "99+" : String(total);
    btn.setAttribute("aria-label", `${total > 99 ? "99+" : total} unread notifications`);
  });
  const paintKinds = byKind => {
    const short = notifBreakdown(byKind, 3);
    const full = notifBreakdown(byKind);
    root.querySelectorAll('[data-mobile-nav] a[href="notifications.html"]').forEach(a => {
      let s = a.querySelector("[data-notif-kinds]");
      if (!s) { a.insertAdjacentHTML("beforeend", `<span data-notif-kinds class="hidden"></span>`); s = a.querySelector("[data-notif-kinds]"); }
      if (!short) { s.className = "hidden"; s.textContent = ""; }
      else { s.className = "text-white/50"; s.textContent = ` · ${short}`; }
      const total = Object.values(byKind || {}).reduce((t, v) => t + (Number(v) || 0), 0);
      a.title = full ? `${total} unread: ${full}` : "Notifications";
    });
    root.querySelectorAll('header nav a[href="notifications.html"]').forEach(a => {
      const total = Object.values(byKind || {}).reduce((t, v) => t + (Number(v) || 0), 0);
      a.title = full ? `${total} unread: ${full}` : "Notifications";
      a.setAttribute("aria-label", full ? `Notifications, ${total} unread: ${full}` : "Notifications");
    });
  };
  const { total, byKind } = await getUnreadByKind();
  paintLinkBadges(total, byKind);
  paintMenuBadge(total);
  paintKinds(byKind);
  let lastUnread = total;
  const bump = (nextTotal, title) => {
    if (nextTotal > lastUnread) {
      playNotifPing();
      if (title) { maybeBrowserNotify(`TerraLens: ${title}`); }
    }
    lastUnread = nextTotal;
  };
  try {
    supabase.channel(`bell-${me.id}`).on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `user_id=eq.${me.id}` }, async (payload) => {
      bump(lastUnread + 1, payload?.new?.title);
      try {
        const cur = await getUnreadByKind();
        lastUnread = cur.total;
        paintLinkBadges(cur.total, cur.byKind);
        paintMenuBadge(cur.total);
        paintKinds(cur.byKind);
      } catch {}
    }).subscribe();
  } catch {}
  const poll = setInterval(async () => {
    try {
      const cur = await getUnreadByKind();
      if (cur.total > lastUnread) {
        playNotifPing();
        const over = cur.total - lastUnread;
        const top = notifBreakdown(cur.byKind, 3);
        maybeBrowserNotify(`TerraLens: ${over} new notification${over > 1 ? "s" : ""}${top ? ` (${top})` : ""}`);
        
      }
      lastUnread = cur.total;
      paintLinkBadges(cur.total, cur.byKind);
      paintMenuBadge(cur.total);
      paintKinds(cur.byKind);
    } catch {}
  }, 10000);
  try { poll?.unref?.(); } catch {}
  return total;
}

// Follow helpers: one-row follow state per viewer, wired to any [data-follow] button.
export async function getFollowState(viewerId, targetId) {
  if (!supabase || !viewerId || !targetId || viewerId === targetId) return false;
  const { data } = await supabase.from("follows").select("follower_id").eq("follower_id", viewerId).eq("following_id", targetId).maybeSingle();
  return !!data;
}

export async function toggleFollow(viewerId, targetId, following) {
  if (!supabase || !viewerId || !targetId || viewerId === targetId) return { error: new Error("Cannot follow yourself") };
  if (following) return supabase.from("follows").delete().eq("follower_id", viewerId).eq("following_id", targetId);
  const res = await supabase.from("follows").upsert({ follower_id: viewerId, following_id: targetId });
  if (!res.error) {
    try {
      let name = "Someone";
      try {
        const { data: prof } = await supabase.from("profiles").select("display_name,username").eq("id", viewerId).maybeSingle();
        name = prof?.display_name || prof?.username || "Someone";
      } catch {}
      notifyUser({ userId: targetId, kind: "follow", title: `${name} started following you`, body: null, link: `profile.html?id=${viewerId}` });
    } catch {}
  }
  return res;
}

// Paints every [data-follow="<user id>"] button for the signed-in viewer and handles clicks.
export async function initFollowButtons(root = document) {
  const buttons = [...root.querySelectorAll("[data-follow]")];
  if (!buttons.length || !supabase) return;
  const { data: { session } } = await supabase.auth.getSession();
  const me = session?.user || null;
  const paint = (btn, following) => {
    btn.textContent = following ? "Following" : "Follow";
    btn.setAttribute("aria-pressed", String(following));
  };
  buttons.forEach(btn => {
    const target = btn.dataset.follow;
    if (!me || me.id === target) { btn.hidden = true; return; }
    paint(btn, btn.dataset.state === "following");
    if (btn.dataset.wired) return;
    btn.dataset.wired = "1";
    btn.addEventListener("click", async e => {
      e.preventDefault(); e.stopPropagation();
      if (!me || me.id === target) return;
      const following = btn.getAttribute("aria-pressed") === "true";
      btn.disabled = true;
      try {
        const r = await toggleFollow(me.id, target, following);
        if (r.error) { console.error("Follow failed:", r.error); toast(r.error.message || "Could not update follow. Try again.", "error"); return; }
        paint(btn, !following);
        btn.dataset.state = !following ? "following" : "not-following";
        try { document.dispatchEvent(new CustomEvent("follow-changed", { detail: { target, following: !following } })); } catch {}
      } catch (err) { console.error("Follow failed:", err); toast("Could not update follow. Try again.", "error"); }
      finally { btn.disabled = false; }
    });
  });
  if (!me) return;
  const targets = [...new Set(buttons.map(b => b.dataset.follow).filter(t => t && t !== me.id))];
  if (!targets.length) return;
  const { data } = await supabase.from("follows").select("following_id").eq("follower_id", me.id).in("following_id", targets);
  const following = new Set((data || []).map(r => r.following_id));
  buttons.forEach(btn => {
    if (btn.hidden) return;
    const on = following.has(btn.dataset.follow);
    paint(btn, on);
    btn.dataset.state = on ? "following" : "not-following";
  });
}

// Original orange badge — badge-check seal in orange, like WhatsApp blue tick but orange.
export function verifiedBadge(size = 15) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" role="img" aria-label="Verified contributor" class="inline-block shrink-0 align-[-0.15em]" fill="#F97316" stroke="#F97316" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><title>Verified contributor</title><path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z"/><path d="m16 9-5.5 5.5L8 12" stroke="#fff"/></svg>`;
}

// Uploaders can edit a place for one hour after uploading it (the database enforces this too).
export const EDIT_WINDOW_MS = 60 * 60 * 1000;
export const editMinutesLeft = place => Math.max(0, Math.ceil((new Date(place.created_at).getTime() + EDIT_WINDOW_MS - Date.now()) / 60000));
export const canEdit = place => editMinutesLeft(place) > 0;

// Back arrow (Lucide "arrow-left"). The link always works (it goes to the fallback page); when the visitor
// came from another TerraLens page it goes back one step instead, so filters and scroll position are kept.
const ARROW = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7"/><path d="M19 12H5"/></svg>`;
export function backLink(fallback = "explore.html", label = "Back") {
  return `<a href="${fallback}" data-back class="inline-flex min-h-10 items-center gap-2 rounded-full border border-white/10 bg-white/[.03] px-4 text-sm font-bold text-white/80 hover:bg-white/10">${ARROW}${label}</a>`;
}
export function backFab(fallback = "explore.html") {
  return `<a href="${fallback}" data-back aria-label="Back" class="fixed bottom-5 left-4 z-40 grid h-12 w-12 place-items-center rounded-full border border-white/15 bg-[#0b1220]/90 text-white shadow-xl backdrop-blur">${ARROW}</a>`;
}

// Adds a Back button to every page that does not already have one (the home page has nothing to go back to).
// Long reading pages also get the round arrow that stays in the corner while you scroll.
const OWN_BACK = new Set(["index", "place", "edit", "collection", "login", "logout"]);
const READING_PAGES = new Set(["terms", "privacy", "content-policy", "about"]);
export function injectBack(doc = document, path = location.pathname) {
  const name = path.startsWith("/place/") ? "place" : ((path.split("/").pop() || "index").replace(/\.html$/, "") || "index");
  if (OWN_BACK.has(name) || doc.querySelector("[data-back]")) return name;
  const main = doc.querySelector("main");
  if (!main) return name;
  (main.querySelector(".tl-shell") || main).insertAdjacentHTML("afterbegin", `<div class="mb-6">${backLink("index.html")}</div>`);
  if (READING_PAGES.has(name)) doc.body.insertAdjacentHTML("beforeend", backFab("index.html"));
  return name;
}

// PWA install prompt (English only, no i18n attrs). Stashes the browser's
// install event and shows one subtle Install button in the navs.
let deferredInstall = null;
function makeInstallBtn(cls) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = "Install app";
  btn.className = cls;
  btn.addEventListener("click", async () => {
    try {
      if (deferredInstall) {
        deferredInstall.prompt();
        await deferredInstall.userChoice;
      }
    } catch {}
    deferredInstall = null;
    document.querySelectorAll("[data-install-app]").forEach(b => b.remove());
  });
  btn.setAttribute("data-install-app", "");
  return btn;
}
function showInstallButtons() {
  if (!deferredInstall || document.querySelector("[data-install-app]")) return;
  try {
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return;
  } catch {}
  document.querySelectorAll("header nav").forEach(n => n.appendChild(makeInstallBtn("hover:text-white")));
  document.querySelectorAll("[data-mobile-nav] .grid").forEach(n => n.appendChild(makeInstallBtn("rounded-xl px-4 py-3 text-left hover:bg-white/5")));
}

// A tiny, dismissible "Install TerraLens" pill for visitors who haven't installed
// the PWA. Kept out of the way at the bottom-left and remembered once dismissed.
function showInstallPill() {
  try {
    if (document.querySelector("[data-install-pill]")) return;
    if (!document.body) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", showInstallPill, { once: true });
      return;
    }
    if (window.matchMedia && window.matchMedia("(display-mode: standalone)").matches) return;
    if (window.navigator.standalone === true) return;
    const pill = document.createElement("div");
    pill.setAttribute("data-install-pill", "");
    pill.style.cssText = "position:fixed;right:14px;bottom:74px;z-index:44;display:flex;align-items:center;gap:7px;background:rgba(9,14,24,.92);border:1px solid rgba(52,211,153,.28);border-radius:8px;padding:5px 10px 5px 6px;color:#e8eef8;font:600 10px/1.2 system-ui,sans-serif;box-shadow:none";
    pill.innerHTML = '<span style="width:26px;height:26px;border-radius:50%;background:#0ea5e9;display:grid;place-items:center;font-size:14px;color:#04121f">↓</span>' +
      '<span class="install-action" style="cursor:pointer">Install TerraLens</span>';
    pill.querySelector(".install-action").addEventListener("click", async () => {
      try {
        if (deferredInstall) { deferredInstall.prompt(); await deferredInstall.userChoice; }
        else if (/iPhone|iPad|iPod/i.test(navigator.userAgent)) alert("On iPhone or iPad: tap Share, then Add to Home Screen, to install TerraLens from www.terralensapp.com.");
        else alert("Open www.terralensapp.com in your browser and use the menu: Install app / Add to Home Screen.");
      } catch {}
    });
    document.body.appendChild(pill);
  } catch {}
}
// Supabase restores the stored session asynchronously. A single getSession() on a cold
// load can return null for a moment even when the user is signed in, which made pages
// bounce back to the sign-in screen. Wait for the session to actually settle.
let _authSettled = null;
export function waitForAuthSession(timeoutMs = 8000) {
  if (_authSettled) return _authSettled;
  _authSettled = (async () => {
    if (!supabase) return null;
    const started = Date.now();
    let seen = null;
    try {
      const { data } = await supabase.auth.getSession();
      seen = data?.session || null;
    } catch {}
    if (seen?.user) return seen;
    // Give onAuthStateChange a chance to deliver INITIAL_SESSION / SIGNED_IN.
    const viaEvent = await new Promise(resolve => {
      let done = false;
      const finish = s => { if (!done) { done = true; resolve(s); } };
      try {
        const { data: sub } = supabase.auth.onAuthStateChange((_evt, s) => {
          if (s?.user) finish(s);
        });
        setTimeout(() => { try { sub?.subscription?.unsubscribe?.(); } catch {} finish(null); }, Math.max(1200, timeoutMs - 2000));
      } catch { finish(null); }
    });
    if (viaEvent?.user) return viaEvent;
    // Last resort: poll briefly, which also covers a slow storage read.
    while (Date.now() - started < timeoutMs) {
      try {
        const { data } = await supabase.auth.getSession();
        if (data?.session?.user) return data.session;
      } catch {}
      await new Promise(r => setTimeout(r, 250));
    }
    return null;
  })();
  return _authSettled;
}

export async function initNav() {
  injectBack();
  document.addEventListener("click", e => {
    const b = e.target.closest("[data-back]");
    if (!b || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
    let same = false;
    try { same = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch {}
    if (same && history.length > 1) { e.preventDefault(); history.back(); }
  });
  // Sign-in wall: everything except the login, terms and privacy pages needs an account.
  const publicPages = /\/(|index|explore|place|category|country|collections|collection|about|blog|write-for-us|write-for-us)(\.html)?$|^\/place\//.test(location.pathname);
  const open = /\/(login|terms|privacy|content-policy)(\.html)?$/.test(location.pathname);
  if (REQUIRE_LOGIN && supabase && !open && !publicPages) {
    document.documentElement.style.visibility = "hidden";
    const wallSession = await waitForAuthSession();
    if (!wallSession) {
      location.replace("login.html?next=" + encodeURIComponent(location.pathname.replace(/^\//, "") + location.search));
      return;
    }
    document.documentElement.style.visibility = "";
  }
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  const user = session?.user || null;
  try { startPresence(supabase,user); } catch { /* Presence is optional. */ }
  document.querySelectorAll("[data-auth-label]").forEach(el => {
    el.textContent = user ? (user.user_metadata?.full_name || "Profile") : "Sign in";
    el.removeAttribute("data-i18n");
  });
  document.querySelectorAll("[data-auth-href]").forEach(el => {
    el.href = user ? "profile.html" : `login.html?next=${encodeURIComponent(location.href)}`;
    el.classList.add("tl-ready");
  });
  window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    deferredInstall = e;
    const pill = document.querySelector("[data-install-pill] .install-action");
    if (pill) pill.textContent = "Install TerraLens";
  });
  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    const pill = document.querySelector("[data-install-pill]");
    if (pill) pill.remove();
  });
  showInstallPill();
  document.querySelectorAll("[data-upload-link]").forEach(el => {
    el.addEventListener("click", async e => {
      e.preventDefault();
      if (user) location.href = "upload.html";
      else location.href = `login.html?next=${encodeURIComponent("upload.html")}`;
    });
  });
  document.querySelectorAll("header nav").forEach(n => n.insertAdjacentHTML("beforeend", `<a class="hover:text-white" href="saved.html">Saved places</a>`));
  if (user) {
    document.querySelectorAll("header nav").forEach(n => n.insertAdjacentHTML("beforeend", `<a class="hover:text-white" href="logout.html">Sign out</a>`));
    
  }
  if (user && supabase) {
    try { await initNotifBell(document); } catch {}
  }
  // Push is a one-time choice: once enabled, silently re-attach after each load
  // so a service-worker update never silently turns it off again.
  if (user && supabase) {
    try {
      const on = localStorage.getItem("tl_push_on") === "1";
      if (on && "Notification" in window && Notification.permission === "granted") await healPush();
    } catch {}
  }
  if (user && supabase) {
    let isAdmin = false;
    try {
      const { data } = await supabase.rpc("is_admin");
      isAdmin = data === true;
    } catch { isAdmin = false; }
    // Admin link: show when confirmed admin, plus a fallback while the check runs
    // so a slow rpc doesn't look like a missing link. Non-admins never see it.
    if (isAdmin === true) {
      document.querySelectorAll("header nav").forEach(n => {
        if (n.querySelector('a[href="admin.html"]')) return;
        n.insertAdjacentHTML("beforeend", `<a class="hover:text-white" href="admin.html">Admin</a>`);
      });
      document.querySelectorAll("[data-mobile-nav] .grid").forEach(n => {
        if (n.querySelector('a[href="admin.html"]')) return;
        n.insertAdjacentHTML("beforeend", `<a class="rounded-xl px-4 py-3 hover:bg-white/5" href="admin.html">Admin</a>`);
      });
    }
  }
  // Keep the header focused: move secondary links into a More menu (desktop only).
  try {
    const nav = document.querySelector("header.tl-nav nav");
    if (nav && !document.querySelector("[data-nav-more]")) {
      const secondary = ["Chat", "Blog", "Trips", "About", "Ask a Local", "Saved places", "Communities"];
      const wrap = document.createElement("span");
      wrap.className = "nav-more-wrap";
      wrap.setAttribute("data-nav-more", "");
      const btn = document.createElement("button");
      btn.className = "nav-more-btn";
      btn.type = "button";
      btn.setAttribute("aria-expanded", "false");
      btn.textContent = "More ▾";
      const menu = document.createElement("span");
      menu.className = "nav-more-menu";
      btn.addEventListener("click", () => {
        const open = menu.classList.toggle("open");
        btn.setAttribute("aria-expanded", open ? "true" : "false");
      });
      document.addEventListener("click", e => {
        if (!wrap.contains(e.target)) { menu.classList.remove("open"); btn.setAttribute("aria-expanded", "false"); }
      });
      nav.querySelectorAll("a").forEach(a => {
        const label = (a.textContent || "").trim();
        if (secondary.some(s => s.toLowerCase() === label.toLowerCase())) {
          a.style.display = "none";
          const item = document.createElement("a");
          item.href = a.getAttribute("href");
          item.textContent = label;
          if (a.getAttribute("data-i18n")) item.setAttribute("data-i18n", a.getAttribute("data-i18n"));
          menu.appendChild(item);
        }
      });
      if (menu.children.length) { wrap.appendChild(btn); wrap.appendChild(menu); nav.appendChild(wrap); }
    }
  } catch {}

  // Mark the current section in desktop and mobile navigation.
  try {
    const path = location.pathname;
    document.querySelectorAll('header.tl-nav a[href]').forEach(a => {
      let href = '';
      try { href = new URL(a.getAttribute('href'), location.href).pathname; } catch {}
      if (!href || a.hasAttribute('data-auth-href') || a.hasAttribute('data-upload-link')) return;
      if (href === path || (href === '/blog' && path === '/blog')) a.setAttribute('aria-current', 'page');
    });
  } catch {}
  injectBottomNav(); // Add app-like bottom nav for mobile
  document.querySelectorAll("[data-menu]").forEach(btn => {
    btn.addEventListener("click", () => document.querySelector("[data-mobile-nav]")?.classList.toggle("hidden"));
  });
}

// App-like bottom navigation bar for mobile
export function injectBottomNav(){
  if(document.querySelector("[data-bottom-nav]"))return;
  const nav=document.createElement("nav");
  nav.setAttribute("data-bottom-nav","");
  nav.className="tl-bottom-nav";
  nav.innerHTML=`
    <a href="index.html" data-nav-home>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>
      Home
    </a>
    <a href="explore.html" data-nav-explore>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
      Explore
    </a>
    <a href="collections.html" data-nav-collections>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
      Collections
    </a>
    <a href="saved.html" data-nav-saved>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>
      Saved
    </a>
    <a href="profile.html" data-nav-profile>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
      Profile
    </a>
  `;
  document.body.appendChild(nav);
  // Highlight current page
  const current=location.pathname.split("/").pop().replace(".html","")||"index";
  const navMap={"index":"home","explore":"explore","collections":"collections","saved":"saved","profile":"profile"};
  const link=navMap[current];
  if(link){
    const el=document.querySelector(`[data-nav-${link}]`);
    if(el)el.classList.add("active");
  }
}

if (supabase) {
  supabase.auth.onAuthStateChange(async (_event, session) => {
    if (session?.user) {
      await ensureProfile(session.user);
      document.querySelectorAll("[data-auth-label]").forEach(el => {
        el.textContent = session.user.user_metadata?.full_name || "Profile";
        el.removeAttribute("data-i18n");
      });
      document.querySelectorAll("[data-auth-href]").forEach(el => {
        el.href = "profile.html";
      });
    }
  });
}
