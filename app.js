// Web Chat - Supabase client configuration
// Publishable key is intended for browser use. Never put service_role/secret keys here.
const SUPABASE_URL = "https://olklbwxkyezepfxvpusx.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_l_lwHqnIvcNRLpnC4bZV1A_HMsz6Qll";

const { createClient } = window.supabase;
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);

const $ = (id) => document.getElementById(id);
const screens = {
  loading: $("loading-screen"),
  setup: $("setup-screen"),
  chat: $("chat-screen")
};

let currentUser = null;
let currentProfile = null;
let activeConversationId = null;
let activeChannel = null;
let searchTimer = null;
let toastTimer = null;

function showScreen(name) {
  Object.entries(screens).forEach(([key, el]) => el.classList.toggle("hidden", key !== name));
}
function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2800);
}
function readableError(error) {
  const msg = error?.message || "Terjadi kesalahan.";
  if (msg.toLowerCase().includes("duplicate") || msg.toLowerCase().includes("unique")) {
    return "Username sudah digunakan. Coba username lain.";
  }
  return msg;
}
function escapeText(value) {
  return String(value ?? "");
}
function formatTime(value) {
  return new Date(value).toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
}

async function initialize() {
  try {
    let { data: { session }, error } = await db.auth.getSession();
    if (error) throw error;

    if (!session) {
      const result = await db.auth.signInAnonymously();
      if (result.error) throw result.error;
      session = result.data.session;
    }

    currentUser = session.user;
    const { data: profile, error: profileError } = await db
      .from("profiles").select("id, username").eq("id", currentUser.id).maybeSingle();

    if (profileError) throw profileError;
    if (!profile) {
      showScreen("setup");
      $("username-input").focus();
      return;
    }

    currentProfile = profile;
    await enterChat();
  } catch (error) {
    showScreen("setup");
    $("setup-error").textContent =
      "Gagal menghubungkan akun. Periksa Anonymous Sign-Ins dan konfigurasi Supabase. " + readableError(error);
  }
}

$("username-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const username = $("username-input").value.trim();
  const errorEl = $("setup-error");
  const button = event.submitter;
  errorEl.textContent = "";

  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    errorEl.textContent = "Username harus 3–20 karakter (huruf, angka, atau _).";
    return;
  }

  button.disabled = true;
  try {
    const { data, error } = await db.from("profiles")
      .insert({ id: currentUser.id, username })
      .select("id, username").single();
    if (error) throw error;
    currentProfile = data;
    await enterChat();
  } catch (error) {
    errorEl.textContent = readableError(error);
  } finally {
    button.disabled = false;
  }
});

async function enterChat() {
  $("my-username").textContent = "@" + currentProfile.username;
  showScreen("chat");
  await loadConversations();
}

async function searchUsers(term) {
  const container = $("search-results");
  container.replaceChildren();
  if (term.length < 2) return;

  const { data, error } = await db.from("profiles")
    .select("id, username")
    .ilike("username", `${term}%`)
    .neq("id", currentUser.id)
    .order("username")
    .limit(12);

  if (error) {
    container.textContent = "Pencarian gagal.";
    return;
  }
  if (!data.length) {
    const empty = document.createElement("div");
    empty.className = "empty-hint muted";
    empty.textContent = "Username tidak ditemukan.";
    container.append(empty);
    return;
  }

  data.forEach((profile) => {
    const button = document.createElement("button");
    button.className = "search-result";
    const name = document.createElement("span");
    name.textContent = "@" + profile.username;
    const action = document.createElement("span");
    action.className = "start-label";
    action.textContent = "Chat";
    button.append(name, action);
    button.addEventListener("click", () => openOrCreateConversation(profile));
    container.append(button);
  });
}

$("search-input").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  const term = event.target.value.trim();
  searchTimer = setTimeout(() => searchUsers(term), 250);
});

async function openOrCreateConversation(profile) {
  try {
    const { data: conversationId, error } = await db.rpc("create_direct_conversation", {
      target_user: profile.id
    });
    if (error) throw error;
    $("search-input").value = "";
    $("search-results").replaceChildren();
    await loadConversations();
    await openConversation(conversationId, profile);
  } catch (error) {
    toast("Tidak dapat membuka chat: " + readableError(error));
  }
}

async function loadConversations() {
  const list = $("conversation-list");
  list.replaceChildren();

  const { data: memberships, error } = await db.from("conversation_members")
    .select("conversation_id").eq("user_id", currentUser.id);
  if (error) {
    list.textContent = "Gagal memuat percakapan.";
    return;
  }
  if (!memberships.length) {
    const empty = document.createElement("p");
    empty.className = "muted empty-hint";
    empty.textContent = "Belum ada percakapan. Cari username untuk memulai.";
    list.append(empty);
    return;
  }

  const ids = memberships.map(item => item.conversation_id);
  const { data: allMembers, error: membersError } = await db.from("conversation_members")
    .select("conversation_id, user_id").in("conversation_id", ids);
  if (membersError) {
    list.textContent = "Gagal memuat anggota percakapan.";
    return;
  }

  const otherIds = [...new Set(allMembers.filter(m => m.user_id !== currentUser.id).map(m => m.user_id))];
  const { data: profiles, error: profilesError } = await db.from("profiles")
    .select("id, username").in("id", otherIds);
  if (profilesError) {
    list.textContent = "Gagal memuat profil percakapan.";
    return;
  }

  const profileMap = new Map(profiles.map(p => [p.id, p]));
  const conversationMap = new Map();
  allMembers.forEach(member => {
    if (member.user_id !== currentUser.id) {
      const profile = profileMap.get(member.user_id);
      if (profile) conversationMap.set(member.conversation_id, profile);
    }
  });

  for (const id of ids) {
    const profile = conversationMap.get(id);
    if (!profile) continue;
    const button = document.createElement("button");
    button.className = "conversation-item" + (id === activeConversationId ? " selected" : "");
    const avatar = document.createElement("span");
    avatar.className = "avatar";
    avatar.textContent = profile.username.slice(0, 1).toUpperCase();
    const meta = document.createElement("span");
    meta.className = "conversation-meta";
    const name = document.createElement("span");
    name.className = "conversation-name";
    name.textContent = "@" + profile.username;
    meta.append(name);
    button.append(avatar, meta);
    button.addEventListener("click", () => openConversation(id, profile));
    list.append(button);
  }
}

async function openConversation(conversationId, profile) {
  activeConversationId = conversationId;
  $("active-username").textContent = "@" + profile.username;
  $("chat-placeholder").classList.add("hidden");
  $("active-chat").classList.remove("hidden");
  $("chat-screen").classList.add("mobile-chat");
  await loadMessages();

  if (activeChannel) await db.removeChannel(activeChannel);
  activeChannel = db.channel("messages-" + conversationId)
    .on("postgres_changes", {
      event: "INSERT",
      schema: "public",
      table: "messages",
      filter: `conversation_id=eq.${conversationId}`
    }, (payload) => {
      appendMessage(payload.new);
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR") toast("Koneksi realtime bermasalah.");
    });

  await loadConversations();
}

async function loadMessages() {
  const box = $("messages");
  box.replaceChildren();
  const { data, error } = await db.from("messages")
    .select("id, sender_id, content, created_at")
    .eq("conversation_id", activeConversationId)
    .order("created_at", { ascending: true })
    .limit(300);
  if (error) {
    toast("Gagal memuat pesan: " + readableError(error));
    return;
  }
  data.forEach(appendMessage);
  box.scrollTop = box.scrollHeight;
}

function appendMessage(message) {
  if (message.conversation_id && message.conversation_id !== activeConversationId) return;
  const box = $("messages");
  if (box.querySelector(`[data-message-id="${CSS.escape(message.id)}"]`)) return;

  const bubble = document.createElement("div");
  bubble.className = "message" + (message.sender_id === currentUser.id ? " mine" : "");
  bubble.dataset.messageId = message.id;
  const content = document.createElement("div");
  content.textContent = escapeText(message.content);
  const time = document.createElement("span");
  time.className = "message-time";
  time.textContent = formatTime(message.created_at);
  bubble.append(content, time);
  box.append(bubble);
  box.scrollTop = box.scrollHeight;
}

$("message-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("message-input");
  const content = input.value.trim();
  if (!content || !activeConversationId) return;

  const button = event.submitter;
  button.disabled = true;
  const { error } = await db.from("messages").insert({
    conversation_id: activeConversationId,
    sender_id: currentUser.id,
    content
  });
  button.disabled = false;
  if (error) {
    toast("Pesan gagal dikirim: " + readableError(error));
    return;
  }
  input.value = "";
  input.focus();
});

$("back-button").addEventListener("click", () => {
  $("chat-screen").classList.remove("mobile-chat");
});
$("logout-button").addEventListener("click", async () => {
  const confirmed = window.confirm("Keluar dari akun ini? Akun anonim ini tidak memiliki password untuk dipulihkan.");
  if (!confirmed) return;
  if (activeChannel) await db.removeChannel(activeChannel);
  await db.auth.signOut();
  window.location.reload();
});

db.auth.onAuthStateChange((event, session) => {
  if (event === "SIGNED_OUT") {
    currentUser = null;
    currentProfile = null;
  }
});

initialize();
